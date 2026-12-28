import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {surfaceStyle} from '../../utils/widget.js';
import {SUPPORTED_RATIOS, cornerSafePadding, widgetTypography} from '../../utils/widgetSize.js';
import {HORIZONTAL, VERTICAL, boxOrientation} from '../../compatibility.js';

import {warn} from '../../logger.js';

export const type = 'battery';
export const label = 'Battery';
export const stylesheet = 'widgets/battery/stylesheet.css';
export const defaultSize = '20:9';
export const supportedSizes = SUPPORTED_RATIOS;

const SLOT_COUNT = 4;

const DEVICE_TYPE = {
	BATTERY: 2,
	UPS: 3,
	MOUSE: 5,
	KEYBOARD: 6,
	PDA: 7,
	PHONE: 8,
	MEDIA_PLAYER: 9,
	TABLET: 10,
	COMPUTER: 11,
	GAMING_INPUT: 12,
	PEN: 13,
	TOUCHPAD: 14,
	HEADSET: 17,
	SPEAKERS: 18,
	HEADPHONES: 19,
	OTHER_AUDIO: 21,
};

function clamp(value, min, max) {
	return Math.max(min, Math.min(max, value));
};

function variantValue(props, name, fallback = null) {
	return props[name] ? props[name].deep_unpack() : fallback;
};

function batteryColor(percentage) {
	if (!Number.isFinite(percentage)) return [0.55, 0.55, 0.58];
	if (percentage <= 20) return [0.93, 0.21, 0.25];
	if (percentage <= 40) return [0.95, 0.68, 0.19];

	return [0.34, 0.89, 0.54];
};

function normalizeName(name) {
	return String(name || '').trim().toLowerCase();
};

function bluezIconName(iconName) {
	if (!iconName) return 'bluetooth-symbolic';

	return iconName.endsWith('-symbolic') ? iconName : `${iconName}-symbolic`;
};

function iconForDevice(device) {
	if (!device) return 'battery-missing-symbolic';

	if (device.source === 'bluez' && device.iconName) return device.iconName;

	switch (device.kind) {
		case DEVICE_TYPE.BATTERY:
		case DEVICE_TYPE.COMPUTER:
			return device.powerSupply ? 'computer-symbolic' : 'battery-symbolic';
		case DEVICE_TYPE.MOUSE:
		case DEVICE_TYPE.GAMING_INPUT:
			return 'input-mouse-symbolic';
		case DEVICE_TYPE.KEYBOARD:
			return 'input-keyboard-symbolic';
		case DEVICE_TYPE.PHONE:
		case DEVICE_TYPE.PDA:
			return 'phone-symbolic';
		case DEVICE_TYPE.TABLET:
		case DEVICE_TYPE.PEN:
		case DEVICE_TYPE.TOUCHPAD:
			return 'input-tablet-symbolic';
		case DEVICE_TYPE.HEADSET:
			return 'audio-headset-symbolic';
		case DEVICE_TYPE.HEADPHONES:
		case DEVICE_TYPE.OTHER_AUDIO:
			return 'audio-headphones-symbolic';
		case DEVICE_TYPE.SPEAKERS:
			return 'audio-speakers-symbolic';
		case DEVICE_TYPE.UPS:
			return 'battery-symbolic';
		default:
			return device.iconName || 'battery-symbolic';
	};
};

function deviceName(props, kind) {
	const model = String(variantValue(props, 'Model', '')).trim();
	const vendor = String(variantValue(props, 'Vendor', '')).trim();

	if (model) return model;
	if (vendor) return vendor;
	if (kind === DEVICE_TYPE.BATTERY) return 'Computer';
	if (kind === DEVICE_TYPE.MOUSE) return 'Mouse';
	if (kind === DEVICE_TYPE.KEYBOARD) return 'Keyboard';

	return 'Device';
};

function isBatteryLike(props) {
	const kind = variantValue(props, 'Type', 0);
	const percentage = Number(variantValue(props, 'Percentage', Number.NaN));
	const rechargeable = variantValue(props, 'IsRechargeable', false);
	const present = variantValue(props, 'IsPresent', true);

	if (!present || !Number.isFinite(percentage)) return false;

	return rechargeable || [
		DEVICE_TYPE.BATTERY,
		DEVICE_TYPE.UPS,
		DEVICE_TYPE.MOUSE,
		DEVICE_TYPE.KEYBOARD,
		DEVICE_TYPE.PDA,
		DEVICE_TYPE.PHONE,
		DEVICE_TYPE.MEDIA_PLAYER,
		DEVICE_TYPE.TABLET,
		DEVICE_TYPE.COMPUTER,
		DEVICE_TYPE.GAMING_INPUT,
		DEVICE_TYPE.PEN,
		DEVICE_TYPE.TOUCHPAD,
		DEVICE_TYPE.HEADSET,
		DEVICE_TYPE.SPEAKERS,
		DEVICE_TYPE.HEADPHONES,
		DEVICE_TYPE.OTHER_AUDIO,
	].includes(kind);
};

function busCall(busName, path, iface, method, params, cancellable) {
	return new Promise((resolve, reject) => {
		Gio.DBus.system.call(busName, path, iface, method, params, null,
			Gio.DBusCallFlags.NONE, 1000, cancellable, (connection, result) => {
				try {
					resolve(connection.call_finish(result));
				} catch (error) {
					reject(error);
				};
			});
	});
};

async function readUPowerDevices(cancellable) {
	try {
		const reply = await busCall('org.freedesktop.UPower', '/org/freedesktop/UPower',
			'org.freedesktop.UPower', 'EnumerateDevices', null, cancellable);
		const [paths] = reply.deep_unpack();
		const settled = await Promise.allSettled(paths.map(path => busCall('org.freedesktop.UPower', path,
			'org.freedesktop.DBus.Properties', 'GetAll',
			new GLib.Variant('(s)', ['org.freedesktop.UPower.Device']), cancellable)));
		const devices = [];

		for (const result of settled) {
			if (result.status !== 'fulfilled') continue;
			const [props] = result.value.deep_unpack();

			if (!isBatteryLike(props)) {
				continue;
			};

			const kind = variantValue(props, 'Type', 0);
			const percentage = Math.round(Math.max(0, Math.min(100, Number(variantValue(props, 'Percentage', 0)))));

			devices.push({
				source: 'upower',
				name: deviceName(props, kind),
				kind,
				percentage,
				powerSupply: variantValue(props, 'PowerSupply', false),
				iconName: variantValue(props, 'IconName', null),
				nativePath: variantValue(props, 'NativePath', null),
			});
		};

		return devices;
	} catch (error) {
		if (!cancellable.is_cancelled()) {
			warn('upower-read', `Could not read UPower batteries: ${error.message}`);
		};
		return [];
	};
};

async function readBlueZDevices(cancellable) {
	try {
		const reply = await busCall('org.bluez', '/', 'org.freedesktop.DBus.ObjectManager',
			'GetManagedObjects', null, cancellable);
		const [objects] = reply.deep_unpack();
		const devices = [];

		for (const [path, interfaces] of Object.entries(objects)) {
			const deviceProps = interfaces['org.bluez.Device1'];
			const batteryProps = interfaces['org.bluez.Battery1'];

			if (!deviceProps || !batteryProps || !variantValue(deviceProps, 'Connected', false)) {
				continue;
			};

			const percentage = Number(variantValue(batteryProps, 'Percentage', Number.NaN));

			if (!Number.isFinite(percentage)) {
				continue;
			};

			const iconName = bluezIconName(variantValue(deviceProps, 'Icon', null));

			devices.push({
				source: 'bluez',
				name: String(variantValue(deviceProps, 'Alias', '') || variantValue(deviceProps, 'Name', '') || 'Bluetooth'),
				percentage: Math.round(Math.max(0, Math.min(100, percentage))),
				powerSupply: false,
				iconName,
				nativePath: path,
			});
		};

		return devices;
	} catch (error) {
		if (!cancellable.is_cancelled()) {
			warn('bluez-read', `Could not read Bluetooth batteries: ${error.message}`);
		};
		return [];
	};
};

function deviceKey(device) {
	const path = String(device.nativePath || '');

	if (path.startsWith('/org/bluez/')) return path;

	return normalizeName(device.name);
};

function mergeDevices(devices) {
	const merged = new Map();

	for (const device of devices) {
		const key = deviceKey(device);
		const existing = merged.get(key);

		if (!existing || (existing.source !== 'upower' && device.source === 'upower')) {
			merged.set(key, device);
		};
	};

	return [...merged.values()].sort((a, b) => Number(b.powerSupply) - Number(a.powerSupply) || a.name.localeCompare(b.name));
};

async function readDevices(cancellable) {
	const [upower, bluez] = await Promise.all([
		readUPowerDevices(cancellable), readBlueZDevices(cancellable),
	]);
	return mergeDevices([...upower, ...bluez]);
};

function devicesSignature(devices) {
	return devices
		.map(d => `${d.source ?? ''}:${d.kind}:${d.powerSupply ? 1 : 0}:${d.percentage}:${d.iconName ?? ''}:${d.name ?? ''}`)
		.join('|');
};

export const batteryService = {
	listeners: new Set(),
	devices: [],
	lastSignature: null,
	signalIds: [],
	timerId: 0,
	_debounceId: 0,
	_stopTimerId: 0,
	cancellable: null,
	updating: false,
	refreshAgain: false,

	subscribe(callback) {
		if (this._stopTimerId) {
			GLib.Source.remove(this._stopTimerId);
			this._stopTimerId = 0;
		};
		const starting = this.listeners.size === 0 && !this.cancellable;
		if (starting) {
			this.start();
		};
		this.listeners.add(callback);
		if (!starting || this.lastSignature !== null) {
			callback(this.devices);
		};
		return () => {
			this.listeners.delete(callback);
			if (this.listeners.size === 0 && !this._stopTimerId) {
				this._stopTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
					this._stopTimerId = 0;
					if (this.listeners.size === 0) {
						this.stop();
					};
					return GLib.SOURCE_REMOVE;
				});
			};
		};
	},

	_scheduleRefresh() {
		if (!this.cancellable || this._debounceId) return;
		this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
			this._debounceId = 0;
			this.refresh();
			return GLib.SOURCE_REMOVE;
		});
	},

	start() {
		this.cancellable = new Gio.Cancellable();
		const scheduleRefresh = () => this._scheduleRefresh();
		const bus = Gio.DBus.system;
		const subscribe = (name, iface, signal, path, arg, callback) =>
			bus.signal_subscribe(name, iface, signal, path, arg, Gio.DBusSignalFlags.NONE, callback);
		this.signalIds = [
			subscribe('org.freedesktop.UPower', 'org.freedesktop.UPower', 'DeviceAdded', '/org/freedesktop/UPower', null, scheduleRefresh),
			subscribe('org.freedesktop.UPower', 'org.freedesktop.UPower', 'DeviceRemoved', '/org/freedesktop/UPower', null, scheduleRefresh),
			subscribe('org.freedesktop.UPower', 'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, 'org.freedesktop.UPower.Device', scheduleRefresh),
			subscribe('org.bluez', 'org.freedesktop.DBus.ObjectManager', 'InterfacesAdded', '/', null, scheduleRefresh),
			subscribe('org.bluez', 'org.freedesktop.DBus.ObjectManager', 'InterfacesRemoved', '/', null, scheduleRefresh),
			subscribe('org.bluez', 'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, 'org.bluez.Battery1', scheduleRefresh),
			subscribe('org.bluez', 'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, 'org.bluez.Device1', scheduleRefresh),
		];

		if (this.timerId) {
			GLib.Source.remove(this.timerId);
			this.timerId = 0;
		};

		this.timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 120, () => {
			this.refresh();
			return GLib.SOURCE_CONTINUE;
		});
		this.refresh();
	},

	async refresh() {
		if (!this.cancellable) return;
		if (this.updating) {
			this.refreshAgain = true;
			return;
		};
		const cancellable = this.cancellable;
		this.updating = true;
		try {
			const devices = await readDevices(cancellable);
			if (cancellable.is_cancelled()) return;
			const nextSignature = devicesSignature(devices);
			if (nextSignature === this.lastSignature) return;
			this.lastSignature = nextSignature;
			this.devices = devices;
			for (const callback of [...this.listeners]) {
				if (this.listeners.has(callback)) {
					callback(devices);
				};
			};
		} catch (error) {
			if (!cancellable.is_cancelled()) {
				warn('battery-refresh', error.message);
			};
		} finally {
			if (cancellable === this.cancellable) {
				this.updating = false;
				if (this.refreshAgain) {
					this.refreshAgain = false;
					this.refresh();
				};
			};
		};
	},

	stop() {
		if (this._stopTimerId) {
			GLib.Source.remove(this._stopTimerId);
			this._stopTimerId = 0;
		};
		if (this._debounceId) {
			GLib.Source.remove(this._debounceId);
			this._debounceId = 0;
		};
		this.cancellable?.cancel();
		this.cancellable = null;
		if (this.timerId) {
			GLib.Source.remove(this.timerId);
		};
		this.timerId = 0;
		for (const id of this.signalIds) Gio.DBus.system.signal_unsubscribe(id);
		this.signalIds = [];
		this.updating = false;
		this.refreshAgain = false;
		this.lastSignature = null;
	},
};

export function cleanup() {
	batteryService.stop();
	batteryService.listeners.clear();
	batteryService.devices = [];
	batteryService.lastSignature = null;
};

const BatteryRing = GObject.registerClass(
	class BatteryRing extends St.DrawingArea {
		_init(device, theme) {
			super._init({style_class: 'widget-battery-ring'});
			this._percentage = device?.percentage ?? null;
			this._ringColor = batteryColor(this._percentage);
			this._trackColor = theme?.dark ? [1, 1, 1, 0.16] : [0, 0, 0, 0.11];
		};

		vfunc_repaint() {
			const cr = this.get_context();
			const [width, height] = this.get_surface_size();

			if (width <= 0 || height <= 0) {
				cr.$dispose();
				return;
			};

			const minSide = Math.min(width, height);
			const lineWidth = Math.max(2.5, Math.min(10, minSide / 9.5));
			const radius = Math.max(4, minSide / 2 - lineWidth / 2 - 1.5);
			const centerX = width / 2;
			const centerY = height / 2;

			cr.setLineCap(1);
			cr.setLineWidth(lineWidth);
			cr.arc(centerX, centerY, radius, 0, Math.PI * 2);
			cr.setSourceRGBA(...this._trackColor);
			cr.stroke();

			if (Number.isFinite(this._percentage)) {
				cr.arc(centerX, centerY, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (this._percentage / 100));
				cr.setSourceRGBA(...this._ringColor, 1);
				cr.stroke();
			};

			cr.$dispose();
		};
	});

export function style(theme) {
	return surfaceStyle(theme);
};

function configureSingleLineLabel(labelWidget, align = Clutter.ActorAlign.CENTER) {
	labelWidget.x_expand = false;
	labelWidget.x_align = align;
	labelWidget.clutter_text.line_wrap = false;
	labelWidget.clutter_text.single_line_mode = true;
	labelWidget.clutter_text.ellipsize = Pango.EllipsizeMode.END;
};

export function computeBatteryLayout(width, height, deviceCount, theme = null) {
	const singlePad = Number.isFinite(theme?.padding)
		? theme.padding
		: cornerSafePadding(width, height, theme?.radius ?? 26, theme?.stroke !== false);
	const padTotal = singlePad * 2 + (theme?.stroke !== false ? 2 : 0);
	const availW = Math.max(44, width - padTotal);
	const availH = Math.max(44, height - padTotal);
	const aspect = availW / availH;
	const typo = widgetTypography(width, height, theme);
	const count = Math.max(0, Math.min(SLOT_COUNT, Math.trunc(Number(deviceCount) || 0)));

	if (count === 0) {
		const showEmptyText = availH >= 85 && availW >= 70;
		const nameFont = clamp(typo.body, 8, 22);
		const slotGap = showEmptyText ? clamp(Math.round(availH * 0.05), 4, 10) : 0;
		const textReserve = showEmptyText ? slotGap + Math.ceil(nameFont * 1.3) : 0;
		const gaugeSize = clamp(Math.floor(Math.min(availW * 0.72, availH - textReserve)), 28, 170);
		const iconSize = clamp(Math.round(gaugeSize * 0.40), 12, 64);
		return {
			mode: 'empty',
			cols: 1,
			rows: 1,
			maxSlots: 1,
			availW,
			availH,
			gap: 0,
			slotGap,
			gaugeSize,
			iconSize,
			percentFont: clamp(typo.title, 10, 28),
			nameFont,
			showName: showEmptyText,
			textMaxWidth: availW,
			cellWidth: availW,
			cellHeight: availH,
		};
	};

	if (count === 1) {
		if (aspect >= 1.35 && availW >= 160) {
			const gap = clamp(Math.round(availH * 0.09), 8, 24);
			const gaugeSize = clamp(Math.floor(Math.min(availH * 0.86, availW * 0.40)), 36, 196);
			const iconSize = clamp(Math.round(gaugeSize * 0.40), 14, 72);
			const infoWidth = Math.max(52, availW - gaugeSize - gap);
			const showName = availH >= 68 && infoWidth >= 56;
			const nameFont = clamp(typo.subheading, 9, Math.max(12, Math.round(availH * 0.16)));
			const maxPercentByH = showName ? Math.floor((availH - Math.ceil(nameFont * 1.35) - 6) * 0.62) : Math.floor(availH * 0.55);
			const percentFont = clamp(
				Math.round(Math.max(typo.title * 1.4, Math.min(availH * 0.34, infoWidth * 0.30))),
				14,
				Math.max(14, Math.min(54, maxPercentByH))
			);
			return {
				mode: 'hero-horizontal',
				cols: 1,
				rows: 1,
				maxSlots: 1,
				availW,
				availH,
				gap,
				slotGap: clamp(Math.round(availH * 0.025), 2, 6),
				gaugeSize,
				iconSize,
				percentFont,
				nameFont,
				showName,
				textMaxWidth: infoWidth,
				cellWidth: availW,
				cellHeight: availH,
			};
		};

		const gap = clamp(Math.round(availH * 0.045), 3, 12);
		const showName = availH >= 112 && availW >= 92;
		const nameFont = clamp(typo.body, 8, Math.max(10, Math.round(availH * 0.09)));
		const percentFont = clamp(
			Math.round(Math.max(typo.title * 1.15, Math.min(availH * 0.19, availW * 0.24))),
			10,
			42
		);
		const percentH = Math.ceil(percentFont * 1.25);
		const nameH = showName ? Math.ceil(nameFont * 1.25) + 2 : 0;
		const labelReserve = gap + percentH + nameH;
		const gaugeSize = clamp(Math.floor(Math.min(availW * 0.78, availH - labelReserve)), 28, 196);
		const iconSize = clamp(Math.round(gaugeSize * 0.40), 12, 72);
		return {
			mode: 'hero-vertical',
			cols: 1,
			rows: 1,
			maxSlots: 1,
			availW,
			availH,
			gap,
			slotGap: gap,
			gaugeSize,
			iconSize,
			percentFont,
			nameFont,
			showName,
			textMaxWidth: availW,
			cellWidth: availW,
			cellHeight: availH,
		};
	};

	const narrowMini = availW < 88;
	let cols = 2;
	let rows = 2;
	let maxSlots = count;

	if (narrowMini) {
		cols = 1;
		rows = 2;
		maxSlots = 2;
	} else if (count === 2) {
		if (aspect < 0.85) {
			cols = 1;
			rows = 2;
		} else {
			cols = 2;
			rows = 1;
		};
	} else if (count === 3) {
		if (aspect >= 1.50 && availW >= 165) {
			cols = 3;
			rows = 1;
		} else {
			cols = 2;
			rows = 2;
		};
	} else {
		if (aspect >= 1.50 && availW >= 195) {
			cols = 4;
			rows = 1;
		} else {
			cols = 2;
			rows = 2;
		};
	};

	const gap = clamp(Math.round(Math.min(availW / (cols * 8), availH / (rows * 8))), 4, 14);
	const cellWidth = Math.floor((availW - gap * (cols - 1)) / cols);
	const cellHeight = Math.floor((availH - gap * (rows - 1)) / rows);
	const slotGap = clamp(Math.round(cellHeight * 0.045), 2, 6);
	const percentFont = clamp(typo.body, 8, Math.max(9, Math.round(cellHeight * 0.23)));
	const showName = cellHeight >= 102 && cellWidth >= 78;
	const nameFont = clamp(typo.caption, 8, Math.max(9, Math.round(percentFont * 0.78)));
	const labelReserve = slotGap + Math.ceil(percentFont * 1.25) + (showName ? Math.ceil(nameFont * 1.25) + 2 : 0);
	const gaugeSize = clamp(Math.floor(Math.min(cellWidth * 0.88, cellHeight - labelReserve)), 22, 176);
	const iconSize = clamp(Math.round(gaugeSize * 0.38), 10, 62);

	return {
		mode: 'grid',
		cols,
		rows,
		maxSlots,
		availW,
		availH,
		gap,
		slotGap,
		gaugeSize,
		iconSize,
		percentFont,
		nameFont,
		showName,
		textMaxWidth: Math.max(24, cellWidth - 2),
		cellWidth,
		cellHeight,
	};
};

function createGaugeActor(device, theme, gaugeSize, iconSize) {
	const gauge = new St.Widget({
		style_class: 'widget-battery-gauge',
		width: gaugeSize,
		height: gaugeSize,
		x_expand: false,
		y_expand: false,
	});
	const ring = new BatteryRing(device, theme);
	const icon = new St.Icon({
		icon_name: iconForDevice(device),
		style_class: 'widget-battery-icon',
		icon_size: iconSize,
		style: `color: ${device ? theme.text : theme.muted};`,
	});

	ring.set_size(gaugeSize, gaugeSize);
	icon.set_size(iconSize, iconSize);
	icon.set_position(Math.round((gaugeSize - iconSize) / 2), Math.round((gaugeSize - iconSize) / 2));
	gauge.add_child(ring);
	gauge.add_child(icon);
	return gauge;
};

function createSlot(device, theme, createLabel, metrics) {
	const slot = new St.BoxLayout({
		...VERTICAL,
		style_class: 'widget-battery-slot',
		width: metrics.cellWidth,
		x_expand: false,
		y_expand: false,
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
		style: `spacing: ${metrics.slotGap}px;`,
	});

	const gauge = createGaugeActor(device, theme, metrics.gaugeSize, metrics.iconSize);
	gauge.x_align = Clutter.ActorAlign.CENTER;
	slot.add_child(gauge);

	const percentLabel = createLabel(
		`${device.percentage}%`,
		'widget-battery-percent',
		`color: ${theme.text}; font-size: ${metrics.percentFont}px;`
	);
	configureSingleLineLabel(percentLabel, Clutter.ActorAlign.CENTER);
	percentLabel.set_style(`${percentLabel.style} max-width: ${metrics.textMaxWidth}px;`);
	slot.add_child(percentLabel);

	if (metrics.showName) {
		const nameLabel = createLabel(
			device.name || _('Battery'),
			'widget-battery-name',
			`color: ${theme.muted}; font-size: ${metrics.nameFont}px;`
		);
		configureSingleLineLabel(nameLabel, Clutter.ActorAlign.CENTER);
		nameLabel.set_style(`${nameLabel.style} max-width: ${metrics.textMaxWidth}px;`);
		slot.add_child(nameLabel);
	};

	return slot;
};

export function render({body, widget, createLabel, theme, sizeForWidget, isPreview = false}) {
	const [width, height] = sizeForWidget ? sizeForWidget(widget) : [480, 216];
	const tray = new St.BoxLayout({
		...VERTICAL,
		style_class: 'widget-battery-tray',
		x_expand: true,
		y_expand: true,
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
	});

	const populate = allDevices => {
		const normalized = Array.isArray(allDevices) ? allDevices : [];
		const metrics = computeBatteryLayout(width, height, normalized.length, theme);
		tray.destroy_all_children();
		Object.assign(tray, boxOrientation(metrics.mode !== 'hero-horizontal'));
		tray.style = `spacing: ${metrics.gap}px;`;

		if (metrics.mode === 'empty') {
			tray.add_child(createGaugeActor(null, theme, metrics.gaugeSize, metrics.iconSize));
			if (metrics.showName) {
				const emptyLabel = createLabel(
					_('No batteries'),
					'widget-battery-empty-label',
					`color: ${theme.muted}; font-size: ${metrics.nameFont}px;`
				);
				configureSingleLineLabel(emptyLabel, Clutter.ActorAlign.CENTER);
				emptyLabel.set_style(`${emptyLabel.style} max-width: ${metrics.textMaxWidth}px;`);
				tray.add_child(emptyLabel);
			};
			return;
		};

		if (metrics.mode === 'hero-horizontal') {
			const device = normalized[0];
			const gauge = createGaugeActor(device, theme, metrics.gaugeSize, metrics.iconSize);
			gauge.y_align = Clutter.ActorAlign.CENTER;
			tray.add_child(gauge);

			const infoBox = new St.BoxLayout({
				...VERTICAL,
				x_expand: false,
				y_expand: false,
				x_align: Clutter.ActorAlign.START,
				y_align: Clutter.ActorAlign.CENTER,
				style: `spacing: ${metrics.slotGap}px; max-width: ${metrics.textMaxWidth}px;`,
			});
			if (metrics.showName) {
				const nameLabel = createLabel(
					device.name || _('Battery'),
					'widget-battery-name',
					`color: ${theme.muted}; font-size: ${metrics.nameFont}px;`
				);
				configureSingleLineLabel(nameLabel, Clutter.ActorAlign.START);
				nameLabel.set_style(`${nameLabel.style} max-width: ${metrics.textMaxWidth}px;`);
				infoBox.add_child(nameLabel);
			};
			const percentLabel = createLabel(
				`${device.percentage}%`,
				'widget-battery-percent',
				`color: ${theme.text}; font-size: ${metrics.percentFont}px;`
			);
			configureSingleLineLabel(percentLabel, Clutter.ActorAlign.START);
			infoBox.add_child(percentLabel);
			tray.add_child(infoBox);
			return;
		};

		if (metrics.mode === 'hero-vertical') {
			tray.add_child(createSlot(normalized[0], theme, createLabel, metrics));
			return;
		};

		const devices = normalized.slice(0, metrics.maxSlots);
		for (let rowIndex = 0; rowIndex < metrics.rows; rowIndex++) {
			const rowDevices = devices.slice(rowIndex * metrics.cols, (rowIndex + 1) * metrics.cols);
			if (rowDevices.length === 0) break;
			const row = new St.BoxLayout({
				...HORIZONTAL,
				style_class: 'widget-battery-row',
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
				style: `spacing: ${metrics.gap}px;`,
			});
			for (const device of rowDevices) {
				row.add_child(createSlot(device, theme, createLabel, metrics));
			};
			tray.add_child(row);
		};
	};
	body.add_child(tray);
	if (isPreview) {
		const devices = batteryService.devices.length > 0
			? batteryService.devices
			: [{kind: DEVICE_TYPE.COMPUTER, powerSupply: true, percentage: 85, name: _('Computer')}];
		populate(devices);
		return;
	};
	const unsubscribe = batteryService.subscribe(populate);
	tray.connectObject('destroy', unsubscribe, tray);
};
