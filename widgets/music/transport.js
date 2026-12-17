import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {
	PLAYER_IFACE,
	PLAYER_PATH,
	DBUS_IFACE,
	isBrowserName,
	isRemoteBridge,
	variantValue,
	parseMetadata,
	safeTrackObjectPath,
} from './helpers.js';
import {warn} from '../../logger.js';

let cachedBus = null;

export function sessionBus() {
	if (cachedBus === null) {
		try {
			cachedBus = Gio.DBus.session;
		} catch (error) {
			warn('music-session-bus', `Could not connect to the session bus: ${error.message}`);
			cachedBus = undefined;
		};
	};

	return cachedBus;
};

export function resetSessionBus() {
	cachedBus = null;
};

export class MprisTransport {
	constructor(bus, cancellable) {
		this._bus = bus;
		this._cancellable = cancellable;
		this._sawUnready = false;
		this._lastCandidateCount = 0;
	};

	get sawUnready() {
		return this._sawUnready;
	};

	get lastCandidateCount() {
		return this._lastCandidateCount;
	};

	_report(error, iface, method, quiet) {
		if (this._cancellable.is_cancelled() ||
			(error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))) return;

		const remote = error instanceof GLib.Error ? Gio.DBusError.get_remote_error(error) : null;
		const lower = String(remote ?? '').toLowerCase();
		const msgLower = String(error?.message ?? '').toLowerCase();
		if (lower.includes('namehasnoowner') || lower.includes('serviceunknown')) return;
		if (lower.includes('unknownobject') || msgLower.includes('object does not exist')) {
			this._sawUnready = true;
			return;
		};
		if (quiet && (
			lower.includes('unknownmethod') ||
			lower.includes('unknownproperty') ||
			lower.includes('notsupported')
		)) return;

		warn(`music-dbus-${iface}-${method}`, `MPRIS ${iface}.${method} failed: ${error.message}`);
	};

	call(busName, path, iface, method, params, type, quiet = false) {
		if (this._cancellable.is_cancelled() || !this._bus || !busName) {
			return Promise.resolve(null);
		};

		return new Promise(resolve => {
			try {
				this._bus.call(busName, path, iface, method, params, type,
					Gio.DBusCallFlags.NONE, -1, this._cancellable,
					(connection, result) => {
						try {
							const reply = connection.call_finish(result);
							resolve(this._cancellable.is_cancelled() ? null : reply);
						} catch (error) {
							this._report(error, iface, method, quiet);
							resolve(null);
						};
					});
			} catch (error) {
				this._report(error, iface, method, quiet);
				resolve(null);
			};
		});
	};

	async listCandidates() {
		const result = await this.call('org.freedesktop.DBus', '/org/freedesktop/DBus',
			'org.freedesktop.DBus', 'ListNames', null, GLib.VariantType.new('(as)'));
		const names = result ? result.deep_unpack()[0] : [];

		return names.filter(name => name.startsWith('org.mpris.MediaPlayer2.'));
	};

	async getNameOwner(busName) {
		const reply = await this.call('org.freedesktop.DBus', '/org/freedesktop/DBus',
			'org.freedesktop.DBus', 'GetNameOwner', GLib.Variant.new('(s)', [busName]),
			GLib.VariantType.new('(s)'), true);
		return reply ? reply.deep_unpack()[0] : null;
	};

	async pickActive(ignoreBrowsers, lastPlayingAt) {
		this._sawUnready = false;
		const candidates = await this.listCandidates();
		this._lastCandidateCount = candidates.length;
		const rows = [];

		for (const candidate of candidates) {
			if (this._cancellable.is_cancelled()) return null;
			const props = await this._readProps(candidate);
			if (this._cancellable.is_cancelled()) return null;
			if (!props) continue;

			const status = variantValue(props.PlaybackStatus);
			const meta = parseMetadata(variantValue(props.Metadata));
			const hasTitle = Boolean(meta.title && meta.title.length);
			const isBrowser = isBrowserName(candidate);

			if (ignoreBrowsers && isBrowser) continue;

			const isProxy = candidate.toLowerCase().includes('playerctld');
			const isRemote = isRemoteBridge(candidate);
			let value = 0;

			if (status === 'Playing') {
				value = hasTitle ? 500 : 250;
				if (!isBrowser) {
					lastPlayingAt[candidate] = Date.now();
				};
			} else if ((status === 'Paused' || (isRemote && status === 'Stopped')) && hasTitle) {
				value = 100;
			} else if (hasTitle) {
				value = 50;
			};

			rows.push({
				name: candidate,
				props,
				status,
				title: meta.title ?? null,
				hasTitle,
				value,
				recency: lastPlayingAt[candidate] ?? 0,
				isBrowser,
				isProxy,
				isRemote,
			});
		};

		let bestNonBrowser = null;
		let bestBrowser = null;

		for (const row of rows) {
			if (row.value <= 0) continue;

			const current = row.isBrowser ? bestBrowser : bestNonBrowser;
			if (!current || row.value > current.value ||
				(row.value === current.value && row.recency > current.recency)) {
				if (row.isBrowser) {
					bestBrowser = row;
				} else {
					bestNonBrowser = row;
				};
			};
		};

		if (bestNonBrowser && !(bestNonBrowser.isProxy && bestBrowser && bestNonBrowser.value <= bestBrowser.value)) {
			return bestNonBrowser;
		};

		return bestBrowser;
	};

	async _readProps(name) {
		const result = await this.call(name, PLAYER_PATH, DBUS_IFACE, 'GetAll',
			GLib.Variant.new('(s)', [PLAYER_IFACE]), GLib.VariantType.new('(a{sv})'));
		const props = result ? result.deep_unpack()[0] : null;

		return props && typeof props === 'object' ? props : null;
	};

	async readIdentity(player) {
		const reply = await this.call(player, PLAYER_PATH, DBUS_IFACE, 'Get',
			GLib.Variant.new('(ss)', ['org.mpris.MediaPlayer2', 'Identity']), null, true);
		const identity = reply ? variantValue(reply.deep_unpack()[0]) : null;
		return typeof identity === 'string' && identity.trim().length > 0 ? identity.trim() : null;
	};

	async readMetadata(player) {
		const reply = await this.call(player, PLAYER_PATH, DBUS_IFACE, 'Get',
			GLib.Variant.new('(ss)', [PLAYER_IFACE, 'Metadata']), null, true);
		return parseMetadata(reply ? reply.deep_unpack()[0] : null);
	};

	async readPosition(player) {
		const reply = await this.call(player, PLAYER_PATH, DBUS_IFACE, 'Get',
			GLib.Variant.new('(ss)', [PLAYER_IFACE, 'Position']), null, true);
		if (!reply) return null;
		return Number(variantValue(reply.deep_unpack()[0]));
	};

	async readPlaybackStatus(player) {
		const reply = await this.call(player, PLAYER_PATH, DBUS_IFACE, 'Get',
			GLib.Variant.new('(ss)', [PLAYER_IFACE, 'PlaybackStatus']), null, true);
		return reply ? variantValue(reply.deep_unpack()[0]) : null;
	};

	async setPosition(player, trackId, targetUs) {
		const path = safeTrackObjectPath(trackId);
		const pos = Math.max(0, Math.round(targetUs));
		return this.call(player, PLAYER_PATH, PLAYER_IFACE, 'SetPosition',
			GLib.Variant.new('(ox)', [path, pos]), null, true);
	};

	async seek(player, offsetUs) {
		return this.call(player, PLAYER_PATH, PLAYER_IFACE, 'Seek',
			GLib.Variant.new('(x)', [Math.round(offsetUs)]), null, true);
	};

	async setLoopStatus(player, next) {
		return this.call(player, PLAYER_PATH, DBUS_IFACE, 'Set',
			GLib.Variant.new('(ssv)', [PLAYER_IFACE, 'LoopStatus', new GLib.Variant('s', next)]), null, true);
	};

	async callPlayer(player, method, quiet = false) {
		return this.call(player, PLAYER_PATH, PLAYER_IFACE, method, null, null, quiet);
	};

	async togglePlayback(player, {wasPlaying, canPlay, canPause, remote}) {
		const fallback = wasPlaying ? 'Pause' : 'Play';
		const preferred = remote
			? 'PlayPause'
			: (wasPlaying ? (canPause ? 'Pause' : 'PlayPause') : (canPlay ? 'Play' : 'PlayPause'));
		const reply = await this.callPlayer(player, preferred, true);
		if (reply !== null || this._cancellable.is_cancelled()) return reply;
		return this.callPlayer(player, preferred === 'PlayPause' ? fallback : 'PlayPause', true);
	};

	async seekTo(player, {trackId, targetUs, offsetUs, remote}) {
		const preferSeek = !remote && !trackId;
		const primary = preferSeek
			? await this.seek(player, offsetUs)
			: await this.setPosition(player, trackId, targetUs);
		if (primary !== null || this._cancellable.is_cancelled()) return primary;
		return preferSeek
			? this.setPosition(player, trackId, targetUs)
			: this.seek(player, offsetUs);
	};

	destroy() {
		this._cancellable.cancel();
		this._bus = null;
	};
};
