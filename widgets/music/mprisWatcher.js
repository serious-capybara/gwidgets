import Gio from 'gi://Gio';
import {PLAYER_IFACE, PLAYER_PATH, DBUS_IFACE, shouldReconsiderOnSignal} from './helpers.js';

export class MprisWatcher {
	constructor(bus, isCancelled) {
		this._bus = bus;
		this._isCancelled = isCancelled;
		this._subIds = [];
		this._ownerWatchIds = [];
		this._watchId = 0;
	};

	watchOwner(getCurrentName, onOtherPlayerAppeared, {getCurrentSender = null, isPlaying = null} = {}) {
		if (this._ownerWatchIds.length > 0 || !this._bus || typeof this._bus.signal_subscribe !== 'function') return;
		const nsFlag = Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE ?? Gio.DBusSignalFlags.NONE;
		try {
			this._ownerWatchIds.push(this._bus.signal_subscribe(
				'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus',
				'org.mpris.MediaPlayer2',
				nsFlag,
				(_conn, _sender, _path, _iface, _signal, params) => {
					if (this._isCancelled()) return;
					const [ownerName, _oldOwner, newOwner] = params.deep_unpack();
					if (typeof ownerName !== 'string' || !ownerName.startsWith('org.mpris.MediaPlayer2.')) return;
					if (newOwner && ownerName !== getCurrentName()) {
						onOtherPlayerAppeared(true);
					};
				}
			));
		} catch {
			this._ownerWatchIds = [];
		};

		try {
			this._ownerWatchIds.push(this._bus.signal_subscribe(
				null,
				DBUS_IFACE,
				'PropertiesChanged',
				PLAYER_PATH,
				PLAYER_IFACE,
				Gio.DBusSignalFlags.NONE,
				(_conn, sender, _path, _iface, _signal, params) => {
					if (this._isCancelled()) return;
					const currentName = getCurrentName();
					const currentSender = getCurrentSender ? getCurrentSender() : null;
					if (currentName && currentSender && sender && sender === currentSender) return;

					let changed = null;
					if (typeof params?.get_child_value === 'function' && params.n_children?.() >= 2) {
						const ifaceName = params.get_child_value(0).get_string?.()[0];
						if (ifaceName && ifaceName !== PLAYER_IFACE) return;
						const dict = params.get_child_value(1);
						const statusVariant = dict.lookup_value('PlaybackStatus', null);
						const hasMetadata = dict.lookup_value('Metadata', null) !== null;
						if (!statusVariant && !hasMetadata) return;
						changed = {
							PlaybackStatus: statusVariant ?? undefined,
							Metadata: hasMetadata ? true : undefined,
						};
					} else {
						const [changedInterface, unpacked] = params.deep_unpack();
						if (changedInterface !== PLAYER_IFACE) return;
						changed = unpacked;
					};

					const reconsider = shouldReconsiderOnSignal({
						changed,
						sender,
						currentName,
						currentSender,
						isPlaying: isPlaying ? isPlaying() : false,
					});
					if (reconsider) {
						onOtherPlayerAppeared(false);
					};
				}
			));
		} catch {
			// Fallback to NameOwnerChanged only if wildcard subscription is unsupported.
		};
	};

	clearPlayerWatch() {
		for (const id of this._subIds) {
			this._bus?.signal_unsubscribe(id);
		};
		this._subIds = [];
		if (this._watchId) {
			this._bus?.unwatch_name(this._watchId);
			this._watchId = 0;
		};
	};

	watchPlayer(name, {isActive, onPropertiesChanged, onSeeked, onVanished}) {
		if (this._isCancelled() || !this._bus || typeof name !== 'string' || !name) return;
		this.clearPlayerWatch();

		this._subIds.push(this._bus.signal_subscribe(name, DBUS_IFACE, 'PropertiesChanged', PLAYER_PATH, PLAYER_IFACE,
			Gio.DBusSignalFlags.NONE,
			(_connection, _sender, _objectPath, _iface, _signal, parameters) => {
				if (this._isCancelled() || !isActive()) return;
				const [changedInterface, changed] = parameters.deep_unpack();
				if (changedInterface !== PLAYER_IFACE) return;
				onPropertiesChanged(changed);
			}));

		this._subIds.push(this._bus.signal_subscribe(name, PLAYER_IFACE, 'Seeked', PLAYER_PATH, null,
			Gio.DBusSignalFlags.NONE,
			(_connection, _sender, _objectPath, _iface, _signal, parameters) => {
				if (this._isCancelled() || !isActive()) return;
				const [position] = parameters.deep_unpack();
				if (typeof position === 'number' && position >= 0) {
					onSeeked(position);
				};
			}));

		this._watchId = this._bus.watch_name(name, Gio.BusNameWatcherFlags.NONE, () => {}, () => {
			if (this._isCancelled() || !isActive()) return;
			onVanished();
		});
	};

	destroy() {
		this.clearPlayerWatch();
		for (const id of this._ownerWatchIds) {
			this._bus?.signal_unsubscribe(id);
		};
		this._ownerWatchIds = [];
		this._bus = null;
	};
};
