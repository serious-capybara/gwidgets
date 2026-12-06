import Gio from 'gi://Gio';
import {PLAYER_IFACE, PLAYER_PATH, DBUS_IFACE} from './helpers.js';

export class MprisWatcher {
	constructor(bus, isCancelled) {
		this._bus = bus;
		this._isCancelled = isCancelled;
		this._subIds = [];
		this._ownerWatchId = 0;
		this._watchId = 0;
	};

	watchOwner(getCurrentName, onOtherPlayerAppeared) {
		if (this._ownerWatchId || !this._bus || typeof this._bus.signal_subscribe !== 'function') return;
		try {
			this._ownerWatchId = this._bus.signal_subscribe(
				'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus', null,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, _path, _iface, _signal, params) => {
					if (this._isCancelled()) return;
					const [ownerName, _oldOwner, newOwner] = params.deep_unpack();
					if (typeof ownerName !== 'string' || !ownerName.startsWith('org.mpris.MediaPlayer2.')) return;
					if (newOwner && ownerName !== getCurrentName()) {
						onOtherPlayerAppeared();
					};
				}
			);
		} catch {
			this._ownerWatchId = 0;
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

		this._subIds.push(this._bus.signal_subscribe(name, DBUS_IFACE, 'PropertiesChanged', PLAYER_PATH, null,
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
		if (this._ownerWatchId) {
			this._bus?.signal_unsubscribe(this._ownerWatchId);
			this._ownerWatchId = 0;
		};
		this._bus = null;
	};
};
