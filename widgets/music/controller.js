import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {warn} from '../../logger.js';
import {
	PLAYER_IFACE,
	PLAYER_PATH,
	DBUS_IFACE,
	isBrowserName,
	isRemoteBridge,
	monotonicUs,
	variantValue,
	parseMetadata,
	boundedPosition,
	validPlayerPosition,
	resolvePolledPosition,
} from './helpers.js';
import {MprisTransport} from './transport.js';
import {MusicControls} from './controls.js';
import {LyricsProvider, lyricIndexAt, lyricsKey, parseEmbeddedLyrics} from './lyricsProvider.js';

const LYRICS_TICK_MS = 70;
const PLAYBACK_TICK_MS = 250;
const IDLE_TICK_MS = 4000;
const IDLE_PLAYER_SCAN_US = 12000000;
const LOOP_CYCLE = ['None', 'Playlist', 'Track'];

export class Controller {
	constructor(card, bus, settings, editMode = false) {
		this._card = card;
		this._bus = bus;
		this._settings = settings;
		this._editMode = Boolean(editMode);
		if (this._card?.lyricsView) {
			this._card.lyricsView._editMode = this._editMode;
		};
		this._name = null;
		this._subIds = [];
		this._ownerWatchId = 0;
		this._watchId = 0;
		this._timerId = 0;
		this._timerInterval = 0;
		this._retryTimer = 0;
		this._remoteSyncId = 0;
		this._seekVerifyId = 0;
		this._positionBeforeSeek = 0;
		this._seekTarget = null;
		this._seekPollGuardUntil = 0;
		this._trustZeroUntil = 0;
		this._lastPosSync = 0;
		this._positionRequestId = 0;
		this._lastPlayerScan = 0;
		this._scanPending = false;
		this._generation = 0;
		this._resetFields();
		this._cancellable = new Gio.Cancellable();
		this._transport = new MprisTransport(bus, this._cancellable);
		this._lastPlayingAt = {};
		this._lyrics = null;
		this._lyricsKey = null;
		this._lyricsToken = 0;
		this._lyricsProvider = new LyricsProvider();
		this._controls = new MusicControls(card, {
			isEditMode: () => this._editMode,
			hasPlayer: () => Boolean(this._name),
			getLength: () => this._length,
			getLivePosition: () => this._livePosition(),
			onLoop: () => this._cycleLoop(),
			onPrev: () => this._callMethod('Previous', true),
			onPlayPause: () => this._togglePlayPause(),
			onNext: () => this._callMethod('Next', true),
			onOpenLyrics: () => this._toggleLyricsMode(true),
			onCloseLyrics: () => this._toggleLyricsMode(false),
			onLyricClicked: index => this._onLyricClicked(index),
			onSeekCommit: target => this._seekToPosition(target),
		});
		this._bindBackgroundSetting();
	};

	_bindBackgroundSetting() {
		this._card.setBlurredBackground(this._settings.get_boolean('music-blurred-background'));
		this._settings.connectObject('changed::music-blurred-background', () => {
			this._card.setBlurredBackground(this._settings.get_boolean('music-blurred-background'));
		}, this);
	};

	_desiredTickMs() {
		if (!this._playing) return IDLE_TICK_MS;
		if (this._card?.isLyricsMode() && this._lyrics?.synced) return LYRICS_TICK_MS;
		return PLAYBACK_TICK_MS;
	};

	_livePosition(nowUs = monotonicUs()) {
		let pos = this._position;
		if (this._playing && !this._controls?.seeking && this._posAt > 0) {
			const rate = Math.max(0.1, Number(this._rate) || 1);
			pos = this._position + rate * Math.max(0, nowUs - this._posAt);
		};
		return boundedPosition(pos, this._length);
	};

	async start() {
		if (this._cancellable.is_cancelled() || !this._card) return;
		if (!this._bus) {
			this._renderEmpty();
			return;
		};

		const generation = ++this._generation;
		this._installNameOwnerWatch();
		const bestRow = await this._pickActive();
		if (this._cancellable.is_cancelled() || generation !== this._generation) return;

		if (bestRow && typeof bestRow.name === 'string' && bestRow.name) {
			this._name = bestRow.name;
			this._wire(bestRow.name);
			this._applyProps(bestRow.props);
			this._ensureTimer();
			return;
		};

		this._renderEmpty();
		this._ensureTimer();
		this._scheduleRelisten(5000);
	};

	_installNameOwnerWatch() {
		if (this._ownerWatchId || !this._bus || typeof this._bus.signal_subscribe !== 'function') return;
		try {
			this._ownerWatchId = this._bus.signal_subscribe(
				'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus', null,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, _path, _iface, _signal, params) => {
					if (this._cancellable.is_cancelled() || !this._card) return;
					const [ownerName, _oldOwner, newOwner] = params.deep_unpack();
					if (typeof ownerName !== 'string' || !ownerName.startsWith('org.mpris.MediaPlayer2.')) return;
					if (newOwner && ownerName !== this._name) {
						this._lastPlayerScan = monotonicUs();
						this._reconsider();
					};
				}
			);
		} catch {
			this._ownerWatchId = 0;
		};
	};

	_renderEmpty() {
		this._card?.update({
			title: null, artist: null, artUrl: null, playing: false, position: 0, length: 0,
			canControl: false, canPrev: false, canNext: false, canPlay: false, canPause: false, canSeek: false,
		});
		this._syncLyrics(0);
	};

	_pickActive() {
		return this._transport.pickActive(this._settings.get_boolean('music-ignore-browsers'), this._lastPlayingAt);
	};

	_wire(name) {
		if (this._cancellable.is_cancelled() || typeof name !== 'string' || !name) return;

		this._generation++;
		this._clearTimer('_remoteSyncId');
		this._clearTimer('_seekVerifyId');
		for (const id of this._subIds) this._bus.signal_unsubscribe(id);
		this._subIds = [];

		this._browser = isBrowserName(name);
		this._remote = isRemoteBridge(name);
		this._lockedTrackId = null;
		this._acceptUntil = 0;
		this._optimisticUntil = 0;
		this._lastRawPos = null;
		this._stalePosCount = 0;
		this._seekPollGuardUntil = 0;
		this._seekTarget = null;
		this._loopSupport = null;

		this._subIds.push(this._bus.signal_subscribe(name, DBUS_IFACE, 'PropertiesChanged', PLAYER_PATH, null,
			Gio.DBusSignalFlags.NONE,
			(_connection, _sender, _objectPath, _iface, _signal, parameters) => {
				if (this._cancellable.is_cancelled() || !this._card || name !== this._name) return;
				const [changedInterface, changed] = parameters.deep_unpack();
				if (changedInterface !== PLAYER_IFACE) return;

				const wasPlaying = this._playing;
				if (changed.Metadata !== undefined) {
					this._handleMetaChange(parseMetadata(changed.Metadata));
				};

				if (changed.PlaybackStatus !== undefined) {
					this._applyStatus(variantValue(changed.PlaybackStatus));
					if (this._playing) {
						this._syncPosition(true);
						if (!wasPlaying && !this._remote) this._schedulePostSeekSync(450);
					};
				};

				if (changed.Rate !== undefined) {
					const nowUs = monotonicUs();
					if (this._playing && !this._controls?.seeking && this._posAt > 0) {
						this._position = this._livePosition(nowUs);
						this._posAt = nowUs;
					};
					this._rate = Number(variantValue(changed.Rate)) || 1;
				};

				if (changed.Position !== undefined) {
					const value = Number(variantValue(changed.Position));
					const nowUs = monotonicUs();
					const ignoreBounce = nowUs < this._seekPollGuardUntil && this._seekTarget !== null &&
						Math.abs(this._seekTarget - this._positionBeforeSeek) >= 1000000 &&
						Math.abs(value - this._positionBeforeSeek) < 600000 &&
						Math.abs(value - this._seekTarget) > 800000;
					if (!ignoreBounce) {
						const trustZero = nowUs < this._trustZeroUntil;
						this._lastRawPos = value;
						this._stalePosCount = 0;
						if (validPlayerPosition(value, this._livePosition(nowUs), this._length, this._status, trustZero)) {
							this._positionRequestId++;
							this._position = boundedPosition(value, this._length);
							this._posAt = nowUs;
							this._lastPosSync = nowUs;
							this._seekPollGuardUntil = 0;
							this._clearTimer('_seekVerifyId');
						};
					};
				};

				if (changed.CanControl !== undefined) this._canControl = Boolean(variantValue(changed.CanControl));
				if (changed.CanGoPrevious !== undefined) this._canPrev = Boolean(variantValue(changed.CanGoPrevious));
				if (changed.CanGoNext !== undefined) this._canNext = Boolean(variantValue(changed.CanGoNext));
				if (changed.CanPlay !== undefined) this._canPlay = Boolean(variantValue(changed.CanPlay));
				if (changed.CanPause !== undefined) this._canPause = Boolean(variantValue(changed.CanPause));
				if (this._remote && (changed.CanPlay !== undefined || changed.CanPause !== undefined) && changed.CanControl === undefined) {
					this._canControl = this._canControl || this._canPlay || this._canPause;
				};
				if (changed.CanSeek !== undefined) this._canSeek = Boolean(variantValue(changed.CanSeek));
				if (changed.LoopStatus !== undefined) {
					this._loop = variantValue(changed.LoopStatus);
					if (this._loopSupport === false) this._loopSupport = null;
				};

				this._ensureTimer();
				this._render();
			}));

		this._subIds.push(this._bus.signal_subscribe(name, PLAYER_IFACE, 'Seeked', PLAYER_PATH, null,
			Gio.DBusSignalFlags.NONE,
			(_connection, _sender, _objectPath, _iface, _signal, parameters) => {
				if (this._cancellable.is_cancelled() || !this._card || name !== this._name) return;
				const [position] = parameters.deep_unpack();
				if (typeof position === 'number' && position >= 0) {
					const nowUs = monotonicUs();
					this._positionRequestId++;
					this._lastRawPos = position;
					this._stalePosCount = 0;
					this._position = boundedPosition(position, this._length);
					this._posAt = nowUs;
					this._lastPosSync = nowUs;
					this._seekPollGuardUntil = 0;
					this._seekTarget = null;
					this._clearTimer('_seekVerifyId');
					this._trustZeroUntil = nowUs + 1500000;
					if (this._browser && this._playing && position < 500000) {
						this._acceptUntil = nowUs + 1500000;
					};
					this._render();
				};
			}));

		if (this._ownerWatchId) {
			this._bus?.signal_unsubscribe(this._ownerWatchId);
			this._ownerWatchId = 0;
		};
		if (this._watchId) {
			this._bus?.unwatch_name(this._watchId);
			this._watchId = 0;
		};

		this._watchId = this._bus.watch_name(name, Gio.BusNameWatcherFlags.NONE, () => {}, () => {
			if (this._cancellable.is_cancelled() || !this._card || name !== this._name) return;
			const wasRemote = this._remote;
			this._resetPlayerState();
			this._renderEmpty();
			this._ensureTimer();
			this._scheduleRelisten(wasRemote ? 350 : 2000);
		});
	};

	_resetFields() {
		this._name = null;
		this._position = 0;
		this._posAt = 0;
		this._length = 0;
		this._lastRawPos = null;
		this._stalePosCount = 0;
		this._seekPollGuardUntil = 0;
		this._seekTarget = null;
		this._meta = {title: null, artist: null, artUrl: null, asText: null};
		this._playing = false;
		this._status = 'Stopped';
		this._canControl = false;
		this._canPrev = false;
		this._canNext = false;
		this._canPlay = false;
		this._canPause = false;
		this._canSeek = false;
		this._loop = 'None';
		this._rate = 1;
		this._trackId = null;
		this._lockedTrackId = null;
		this._acceptUntil = 0;
		this._loopSupport = null;
		this._optimisticUntil = 0;
		this._browser = false;
		this._remote = false;
	};

	_resetPlayerState() {
		this._generation++;
		this._clearTimer('_remoteSyncId');
		this._clearTimer('_seekVerifyId');
		this._resetFields();
	};

	_applyStatus(status) {
		const nowUs = monotonicUs();
		const incomingPlaying = status === 'Playing';

		if (nowUs < this._optimisticUntil) {
			if (incomingPlaying === this._playing) {
				this._optimisticUntil = 0;
			} else {
				this._status = status;
				return;
			};
		};

		if (this._playing && !this._controls?.seeking && this._posAt > 0) {
			this._position = this._livePosition(nowUs);
		};
		this._posAt = nowUs;
		this._status = status;
		this._playing = incomingPlaying;

		if (incomingPlaying) {
			this._acceptUntil = nowUs + 1500000;
			if (!this._browser) this._lastPlayingAt[this._name] = Date.now();
			if (this._browser) this._refreshMeta();
		};
	};

	async _refreshMeta() {
		if (!this._name || this._cancellable.is_cancelled()) return;
		const player = this._name;
		const generation = this._generation;
		const meta = await this._transport.readMetadata(player);
		if (this._cancellable.is_cancelled() || !this._card || !meta || player !== this._name ||
			generation !== this._generation) return;
		this._handleMetaChange(meta);
		this._render();
	};

	_handleMetaChange(meta) {
		if (!meta.title && this._status === 'Stopped' && !this._remote) {
			this._meta = {title: null, artist: null, artUrl: null, asText: null};
			this._length = 0;
			this._position = 0;
			this._lockedTrackId = null;
			return;
		};

		if (!meta.title) return;

		const nowUs = monotonicUs();
		const displayed = this._meta;
		const sameTrack = meta.title === displayed.title && meta.artist === displayed.artist &&
			(!meta.trackId || !this._trackId || meta.trackId === this._trackId);

		if (this._browser) {
			const pinned = Boolean(this._lockedTrackId) && meta.trackId === this._lockedTrackId;
			const acceptNew = nowUs < this._acceptUntil;
			if (!(pinned && sameTrack) && !acceptNew) return;
			if (!(pinned && sameTrack) && acceptNew) this._acceptUntil = 0;
		};

		if (sameTrack) {
			const hadZeroLength = this._length === 0;
			if (meta.artUrl !== displayed.artUrl) displayed.artUrl = meta.artUrl;
			if (meta.asText && !displayed.asText) displayed.asText = meta.asText;
			if (meta.length > 0) this._length = meta.length;
			if (meta.trackId && !this._trackId) this._trackId = meta.trackId;
			if (this._browser && !this._lockedTrackId && meta.trackId) this._lockedTrackId = meta.trackId;
			if (hadZeroLength && meta.length > 0 && displayed.title && !this._lyrics?.synced) {
				this._loadLyrics(lyricsKey(displayed.artist, displayed.title), displayed.title, displayed.artist, displayed.asText);
			};
			return;
		};

		this._meta = {title: meta.title, artist: meta.artist, artUrl: meta.artUrl, asText: meta.asText};
		this._positionRequestId++;
		this._length = meta.length;
		if (this._browser) this._lockedTrackId = meta.trackId ?? null;

		if (!sameTrack || meta.trackId !== this._trackId) {
			this._trackId = meta.trackId;
			this._lastRawPos = null;
			this._stalePosCount = 0;
			this._seekPollGuardUntil = 0;
			this._seekTarget = null;
			this._clearTimer('_seekVerifyId');
			this._position = 0;
			this._posAt = nowUs;
			this._trustZeroUntil = nowUs + 4000000;
			this._syncPosition(true);
		};
	};

	_applyProps(props) {
		const status = variantValue(props.PlaybackStatus) ?? 'Stopped';
		const meta = parseMetadata(variantValue(props.Metadata));
		const position = Number(variantValue(props.Position) ?? 0);
		const trackChanged = meta.trackId && meta.trackId !== this._trackId;
		const nowUs = monotonicUs();

		this._applyStatus(status);

		if (this._status === 'Stopped' && !meta.title) {
			this._meta = {title: null, artist: null, artUrl: null, asText: null};
			this._length = 0;
			this._lockedTrackId = null;
		} else {
			this._meta = {title: meta.title, artist: meta.artist, artUrl: meta.artUrl, asText: meta.asText};
			this._lockedTrackId = meta.trackId ?? null;
			if (trackChanged || meta.length > 0) this._length = meta.length;
		};

		this._canControl = Boolean(variantValue(props.CanControl) ?? false);
		this._canPrev = Boolean(variantValue(props.CanGoPrevious) ?? false);
		this._canNext = Boolean(variantValue(props.CanGoNext) ?? false);
		this._canPlay = Boolean(variantValue(props.CanPlay) ?? false);
		this._canPause = Boolean(variantValue(props.CanPause) ?? false);
		if (this._remote) this._canControl = this._canControl || this._canPlay || this._canPause;
		this._canSeek = Boolean(variantValue(props.CanSeek) ?? false);
		this._loop = variantValue(props.LoopStatus) ?? 'None';
		this._loopSupport = this._remote ? false : (props.LoopStatus !== undefined ? null : false);
		this._rate = Number(variantValue(props.Rate) ?? 1) || 1;

		if (trackChanged) {
			this._positionRequestId++;
			this._trackId = meta.trackId;
			this._position = boundedPosition(position, this._length);
			this._trustZeroUntil = nowUs + 2000000;
		} else if (meta.title) {
			if (meta.trackId && !this._trackId) this._trackId = meta.trackId;
			if (position > 0) this._position = boundedPosition(position, this._length);
		};

		this._posAt = nowUs;
		this._lastPosSync = nowUs;
		this._lastRawPos = null;
		this._stalePosCount = 0;
		this._seekPollGuardUntil = 0;
		this._seekTarget = null;
		this._clearTimer('_seekVerifyId');
		this._render();

		if (trackChanged || this._playing) {
			this._syncPosition(true);
		};
	};

	_ensureTimer() {
		const desired = this._desiredTickMs();
		if (this._timerId && this._timerInterval === desired) return;

		this._clearTimer('_timerId');
		this._timerInterval = desired;

		this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, desired, () => {
			if (this._cancellable.is_cancelled() || !this._card) {
				this._timerId = 0;
				return GLib.SOURCE_REMOVE;
			};

			const nowUs = monotonicUs();
			const syncIntervalUs = this._card.isLyricsMode() && this._lyrics?.synced ? 1000000 : 1600000;

			if (this._playing) {
				if (nowUs - this._lastPosSync > syncIntervalUs) {
					this._lastPosSync = nowUs;
					this._syncPosition();
				};
			};

			let optimisticCleared = false;
			if (this._optimisticUntil > 0 && nowUs >= this._optimisticUntil) {
				this._optimisticUntil = 0;
				optimisticCleared = true;
				this._syncStatus();
			};

			if (nowUs - this._lastPlayerScan > IDLE_PLAYER_SCAN_US) {
				this._lastPlayerScan = nowUs;
				this._reconsider();
			};

			if (this._playing || optimisticCleared) {
				this._render();
			};
			return GLib.SOURCE_CONTINUE;
		});
	};

	async _reconsider() {
		if (this._cancellable.is_cancelled() || !this._bus || this._scanPending) return;
		this._scanPending = true;
		const generation = this._generation;

		try {
			const best = await this._pickActive();
			if (this._cancellable.is_cancelled() || generation !== this._generation || !best ||
				typeof best.name !== 'string' || !best.name || best.name === this._name) return;

			this._name = best.name;
			this._wire(best.name);
			this._applyProps(best.props);
			this._ensureTimer();
		} catch (error) {
			if (!this._cancellable.is_cancelled()) warn('music: failed to scan MPRIS players', error);
		} finally {
			this._scanPending = false;
		};
	};

	_render() {
		if (!this._card) return;
		const position = this._livePosition();
		const hasTrack = Boolean((this._meta.title && this._meta.title.length > 0) || (this._remote && this._playing));
		const fallbackControl = hasTrack && (this._canControl || this._canPlay || this._canPause || this._browser || this._remote);

		this._card.update({
			title: this._meta.title,
			artist: this._meta.artist,
			artUrl: this._meta.artUrl,
			playing: this._playing,
			position,
			length: this._length,
			canControl: this._canControl || this._remote,
			canPrev: this._canPrev,
			canNext: this._canNext,
			canPlay: this._canPlay,
			canPause: this._canPause,
			loop: this._loop,
			canSeek: this._canSeek,
			lyricSeekable: !(this._remote && !this._canSeek),
			seekPreview: Boolean(this._controls?.seeking),
			loopSupported: this._remote ? false : this._loopSupport,
			forcePrev: fallbackControl,
			forceNext: fallbackControl,
			remoteActive: Boolean(this._remote && this._playing),
		});

		this._syncLyrics(position);
	};

	_syncLyrics(position) {
		if (!this._card) return;
		const title = this._meta.title;
		const key = title ? lyricsKey(this._meta.artist, title) : null;

		if (key !== this._lyricsKey) {
			this._loadLyrics(key, title, this._meta.artist, this._meta.asText);
		};

		if (!this._lyrics?.synced) return;

		const positionMs = position / 1000;
		const activeIdx = lyricIndexAt(this._lyrics.lines, positionMs);
		this._card.setActiveLyric(activeIdx, positionMs);
	};

	_loadLyrics(key, title, artist, embeddedText) {
		this._lyricsKey = key;
		this._lyrics = null;
		this._lyricsProvider.cancel();

		if (!key) {
			this._card.setLyricsMessage('idle');
			this._ensureTimer();
			return;
		};

		const cached = this._lyricsProvider.cached(artist, title);
		if (cached) {
			this._applyLyrics(cached, embeddedText);
			return;
		};

		const token = ++this._lyricsToken;
		this._card.setLyricsMessage('loading');
		this._lyricsProvider.fetch(artist, title, Math.round(this._length / 1000000)).then(entry => {
			if (entry && token === this._lyricsToken) {
				this._applyLyrics(entry, embeddedText);
			};
		});
	};

	_applyLyrics(entry, embeddedText = null) {
		if (!this._card) return;
		let resolved = entry;

		if (embeddedText && (!resolved || !resolved.synced || resolved.lines.length === 0)) {
			const embedded = parseEmbeddedLyrics(embeddedText, Math.round(this._length / 1000));
			if (embedded.synced || !resolved || resolved.lines.length === 0) {
				resolved = embedded;
			};
		};

		this._lyrics = resolved;
		if (!resolved || resolved.lines.length === 0) {
			this._card.setLyricsMessage('none');
			this._ensureTimer();
			return;
		};

		this._card.setLyrics(resolved.lines, resolved.synced);
		this._ensureTimer();
		this._syncLyrics(this._livePosition());
	};

	_toggleLyricsMode(enabled) {
		if (!this._card) return;
		this._card.setLyricsMode(enabled);
		this._ensureTimer();
		if (enabled) {
			this._syncPosition(false);
			this._render();
		};
	};

	async _onLyricClicked(index) {
		if (!this._lyrics || !this._lyrics.synced) return;
		const line = this._lyrics.lines[index];
		if (!line || typeof line.timeMs !== 'number') return;

		if (this._remote && !this._canSeek) {
			if (this._canPlay || this._canPause || this._canControl || this._remote) {
				await this._togglePlayPause();
			};
			return;
		};

		const targetUs = Math.max(0, Math.round(line.timeMs * 1000));
		await this._seekToPosition(targetUs);

		if (!this._playing && (this._canPlay || this._canControl)) {
			await this._togglePlayPause();
		};
	};

	async _seekToPosition(targetUs) {
		if (!this._name || this._cancellable.is_cancelled()) return;

		const player = this._name;
		const generation = this._generation;
		const previousTrack = this._trackId;
		const nowUs = monotonicUs();
		const target = this._length > 0
			? Math.max(0, Math.min(this._length, Math.floor(targetUs)))
			: Math.max(0, Math.floor(targetUs));

		this._positionBeforeSeek = this._livePosition(nowUs);
		this._lastRawPos = null;
		this._stalePosCount = 0;
		this._seekTarget = target;
		this._position = target;
		this._positionRequestId++;
		this._posAt = nowUs;
		this._lastPosSync = nowUs;
		this._seekPollGuardUntil = nowUs + 800000;
		this._trustZeroUntil = nowUs + 3500000;
		this._clearTimer('_seekVerifyId');
		this._render();

		const freshMeta = await this._transport.readMetadata(player);
		if (this._cancellable.is_cancelled() || !this._card || player !== this._name || generation !== this._generation) return;

		const trackId = freshMeta?.trackId || previousTrack;
		const reply = await this._transport.seekTo(player, {
			trackId,
			targetUs: target,
			offsetUs: target - this._positionBeforeSeek,
			remote: this._remote,
		});
		if (this._cancellable.is_cancelled() || !this._card || player !== this._name ||
			generation !== this._generation || previousTrack !== this._trackId) return;
		if (reply === null) {
			warn('music-seek-failed', 'SetPosition and Seek both failed');
		} else if (!this._remote && this._seekPollGuardUntil > 0) {
			this._schedulePostSeekSync(350);
		};
	};

	async _syncPosition(force = false) {
		if (!this._name || this._cancellable.is_cancelled()) return;
		const player = this._name;
		const generation = this._generation;
		const trackId = this._trackId;
		const requestId = ++this._positionRequestId;
		const reqUs = monotonicUs();
		const value = await this._transport.readPosition(player);

		if (this._cancellable.is_cancelled() || !this._card || value === null || player !== this._name ||
			generation !== this._generation || trackId !== this._trackId || requestId !== this._positionRequestId) return;

		const recvUs = monotonicUs();
		const rttUs = Math.max(0, recvUs - reqUs);
		const sampleUs = (!this._remote && rttUs < 250000) ? reqUs + Math.round(rttUs / 2) : recvUs;
		const live = this._livePosition(sampleUs);
		const res = resolvePolledPosition({
			value,
			current: live,
			length: this._length,
			status: this._status,
			lastRawPos: this._lastRawPos,
			staleCount: this._stalePosCount,
			predicted: live,
			nowUs: recvUs,
			trustZeroUntil: this._trustZeroUntil,
			seekGuardUntil: this._seekPollGuardUntil,
			seekTarget: this._seekTarget,
			beforeSeek: this._positionBeforeSeek,
			remote: this._remote,
			playing: this._playing,
			rate: this._rate,
			force,
		});
		this._lastRawPos = res.nextRawPos;
		this._stalePosCount = res.nextStaleCount ?? 0;
		if (!res.accepted) return;

		this._seekPollGuardUntil = 0;
		this._seekTarget = null;
		this._position = res.position;
		this._posAt = sampleUs;
		this._render();
	};

	async _syncStatus() {
		if (!this._name || this._cancellable.is_cancelled()) return;
		const player = this._name;
		const generation = this._generation;
		const status = await this._transport.readPlaybackStatus(player);
		if (this._cancellable.is_cancelled() || !this._card || !status || player !== this._name ||
			generation !== this._generation) return;
		this._applyStatus(status);
		this._ensureTimer();
		this._render();
	};

	_cycleLoop() {
		if (this._loopSupport === false) return;
		const next = LOOP_CYCLE[(LOOP_CYCLE.indexOf(this._loop) + 1) % LOOP_CYCLE.length];
		this._setLoop(next);
	};

	async _setLoop(next) {
		if (this._remote || !this._name || this._loopSupport === false || this._cancellable.is_cancelled()) return;
		const player = this._name;
		const generation = this._generation;
		const reply = await this._transport.setLoopStatus(player, next);
		if (this._cancellable.is_cancelled() || !this._card || player !== this._name || generation !== this._generation) return;
		if (reply !== null) {
			this._loop = next;
			this._loopSupport = true;
		} else if (this._loopSupport !== false) {
			this._loopSupport = false;
		};
		this._render();
	};

	async _togglePlayPause() {
		if (!this._name || this._cancellable.is_cancelled()) return;
		const nowUs = monotonicUs();
		const wasPlaying = this._playing;
		if (wasPlaying && !this._controls?.seeking && this._posAt > 0) {
			this._position = this._livePosition(nowUs);
		};
		this._playing = !wasPlaying;
		this._status = this._playing ? 'Playing' : (this._remote ? 'Stopped' : 'Paused');
		this._posAt = nowUs;
		this._optimisticUntil = nowUs + 1500000;
		this._ensureTimer();
		this._render();

		const player = this._name;
		const generation = this._generation;
		await this._transport.togglePlayback(player, {
			wasPlaying,
			canPlay: this._canPlay,
			canPause: this._canPause,
			remote: this._remote,
		});
		if (this._cancellable.is_cancelled() || !this._card || player !== this._name || generation !== this._generation) return;
		if (this._remote) {
			this._scheduleRemoteSync(450);
		} else if (this._playing) {
			this._schedulePostSeekSync(450);
		};
	};

	async _callMethod(method, quiet = false) {
		if (!this._name || this._cancellable.is_cancelled()) return;
		if (method === 'PlayPause') return this._togglePlayPause();
		if (method === 'Next' || method === 'Previous') {
			this._lastRawPos = null;
			this._trustZeroUntil = monotonicUs() + 2500000;
		};
		const player = this._name;
		const generation = this._generation;
		await this._transport.callPlayer(player, method, quiet);
		if (this._remote && (method === 'Next' || method === 'Previous') &&
			!this._cancellable.is_cancelled() && player === this._name && generation === this._generation) {
			this._scheduleRemoteSync(450);
		};
	};

	_clearTimer(field) {
		if (this[field]) {
			GLib.Source.remove(this[field]);
			this[field] = 0;
		};
	};

	_schedulePostSeekSync(delayMs = 350) {
		this._clearTimer('_seekVerifyId');
		if (this._cancellable.is_cancelled() || !this._name) return;
		const player = this._name;
		const generation = this._generation;
		this._seekVerifyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
			this._seekVerifyId = 0;
			if (!this._cancellable.is_cancelled() && this._card && player === this._name && generation === this._generation) {
				this._seekPollGuardUntil = 0;
				this._syncPosition(true);
			};
			return GLib.SOURCE_REMOVE;
		});
	};

	_scheduleRemoteSync(delayMs = 450) {
		this._clearTimer('_remoteSyncId');
		if (this._cancellable.is_cancelled() || !this._name) return;
		const player = this._name;
		const generation = this._generation;
		this._remoteSyncId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
			this._remoteSyncId = 0;
			if (!this._cancellable.is_cancelled() && this._card && player === this._name && generation === this._generation) {
				this._syncStatus();
				this._syncPosition(true);
				this._refreshMeta();
			};
			return GLib.SOURCE_REMOVE;
		});
	};

	_scheduleRelisten(delayMs = 2000) {
		if (this._cancellable.is_cancelled() || this._retryTimer) return;
		this._retryTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
			this._retryTimer = 0;
			if (!this._cancellable.is_cancelled()) {
				this._name = null;
				this.start();
			};
			return GLib.SOURCE_REMOVE;
		});
	};

	destroy() {
		this._generation++;
		this._clearTimer('_remoteSyncId');
		this._clearTimer('_seekVerifyId');
		this._clearTimer('_timerId');
		this._clearTimer('_retryTimer');
		this._controls?.destroy();
		this._controls = null;
		for (const id of this._subIds) this._bus.signal_unsubscribe(id);
		this._subIds = [];
		if (this._ownerWatchId) {
			this._bus?.signal_unsubscribe(this._ownerWatchId);
			this._ownerWatchId = 0;
		};
		if (this._watchId) {
			this._bus?.unwatch_name(this._watchId);
			this._watchId = 0;
		};
		this._settings?.disconnectObject(this);
		this._lyricsToken++;
		this._lyricsProvider.destroy();
		this._lyrics = null;
		this._transport.destroy();
		this._card?.destroy?.();
		this._name = null;
		this._card = null;
		this._bus = null;
	};
};
