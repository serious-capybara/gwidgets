import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {DEFAULT_ZOOM, normalizeFonts, normalizeRatio, normalizeZoom} from '../utils/widgetSize.js';

const LAYOUT_KEY = 'layout-json';
const DEFAULT_PLACED_WIDGETS = [
	{id: 'clock-default', type: 'clock', size: '1:1', zoom: DEFAULT_ZOOM, x: 1440, y: 276, data: {}},
	{id: 'calendar-default', type: 'calendar', size: '1:1', zoom: DEFAULT_ZOOM, x: 1380, y: 40, data: {}},
	{id: 'weather-default', type: 'weather', size: '1:1', zoom: DEFAULT_ZOOM, x: 1140, y: 40, data: {}},
	{id: 'photos-default', type: 'photos', size: '4:3', zoom: DEFAULT_ZOOM, x: 1620, y: 40, data: {}},
	{id: 'battery-default', type: 'battery', size: '20:9', zoom: DEFAULT_ZOOM, x: 1420, y: 276, data: {}},
];

const MODIFIER_KEYVALS = new Set([
	Gdk.KEY_Shift_L, Gdk.KEY_Shift_R,
	Gdk.KEY_Control_L, Gdk.KEY_Control_R,
	Gdk.KEY_Alt_L, Gdk.KEY_Alt_R,
	Gdk.KEY_Super_L, Gdk.KEY_Super_R,
	Gdk.KEY_Meta_L, Gdk.KEY_Meta_R,
	Gdk.KEY_Hyper_L, Gdk.KEY_Hyper_R,
	Gdk.KEY_Caps_Lock, Gdk.KEY_Num_Lock,
]);

export function showToast(toastOverlay, title) {
	if (!toastOverlay || !title) {
		return;
	};
	toastOverlay.add_toast(new Adw.Toast({title, timeout: 3}));
}

export function createSwitchRow(settings, key, title, subtitle) {
	const row = new Adw.SwitchRow({title, subtitle});
	settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
	return row;
}

export function createSpinRow(settings, key, title, subtitle, {lower, upper, step = 1, page = 10}) {
	const row = new Adw.SpinRow({
		title,
		subtitle,
		adjustment: new Gtk.Adjustment({
			lower,
			upper,
			step_increment: step,
			page_increment: page,
		}),
		digits: 0,
		numeric: true,
	});

	let syncing = false;
	row.set_value(settings.get_int(key));

	row.connect('notify::value', () => {
		if (syncing) {
			return;
		};
		settings.set_int(key, Math.round(row.get_value()));
	});

	const signalId = settings.connect(`changed::${key}`, () => {
		const nextValue = settings.get_int(key);
		if (Math.round(row.get_value()) !== nextValue) {
			syncing = true;
			row.set_value(nextValue);
			syncing = false;
		};
	});

	row.connect('destroy', () => {
		settings.disconnect(signalId);
	});

	return row;
}

export function createEntryRow(settings, key, title, {
	tooltip = null,
	normalize = value => value.trim(),
	onSaved = null,
} = {}) {
	const row = new Adw.EntryRow({
		title,
		text: settings.get_string(key),
		show_apply_button: true,
	});

	if (tooltip) {
		row.set_tooltip_text(tooltip);
	};

	row.connect('apply', () => {
		const value = normalize(row.get_text());
		settings.set_string(key, value);
		if (row.get_text() !== value) {
			row.set_text(value);
		};
		onSaved?.(value);
	});

	const signalId = settings.connect(`changed::${key}`, () => {
		const nextValue = settings.get_string(key);
		if (row.get_text() !== nextValue) {
			row.set_text(nextValue);
		};
	});

	row.connect('destroy', () => {
		settings.disconnect(signalId);
	});

	return row;
}

export function getPlacedWidgets(settings) {
	const raw = settings?.get_string(LAYOUT_KEY)?.trim();
	if (!raw) {
		return DEFAULT_PLACED_WIDGETS.map(widget => ({...widget}));
	};

	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed?.widgets)) {
			return DEFAULT_PLACED_WIDGETS.map(widget => ({...widget}));
		};
		return parsed.widgets
			.filter(widget => widget && widget.id && widget.type)
			.map(widget => ({
				...widget,
				id: String(widget.id),
				type: String(widget.type),
				size: normalizeRatio(widget.size, '1:1'),
				zoom: normalizeZoom(widget.zoom, DEFAULT_ZOOM),
				fonts: normalizeFonts(widget.fonts),
			}));
	} catch {
		return DEFAULT_PLACED_WIDGETS.map(widget => ({...widget}));
	};
}

export function updatePlacedWidget(settings, widgetId, patch) {
	if (!settings || !widgetId) {
		return false;
	};
	const widgets = getPlacedWidgets(settings);
	const index = widgets.findIndex(w => w.id === String(widgetId));
	if (index < 0) {
		return false;
	};
	widgets[index] = {
		...widgets[index],
		...patch,
	};
	settings.set_string(LAYOUT_KEY, JSON.stringify({widgets}));
	return true;
}

export function bindSingleInstanceDescription(group, settings, type, baseText, _) {
	const update = () => {
		const match = getPlacedWidgets(settings).find(widget => widget.type === type);
		const safeId = match ? GLib.markup_escape_text(match.id, -1) : null;
		const instanceInfo = safeId
			? _('Single instance (ID: %s)').replace('%s', safeId)
			: _('Single instance (Not placed on desktop)');
		group.set_description(`${baseText} · ${instanceInfo}`);
	};

	update();
	const signalId = settings.connect(`changed::${LAYOUT_KEY}`, update);
	group.connect('destroy', () => settings.disconnect(signalId));
}

export function createLinkRow(window, title, subtitle, iconName, uri) {
	const row = new Adw.ActionRow({
		title,
		subtitle,
		activatable: true,
	});
	row.add_prefix(new Gtk.Image({icon_name: iconName}));
	row.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));

	row.connect('activated', () => {
		const launcher = new Gtk.UriLauncher({uri});
		launcher.launch(window, null, (source, result) => {
			try {
				source.launch_finish(result);
			} catch (error) {
				console.error(`Unable to open ${uri}: ${error.message}`);
			};
		});
	});

	return row;
}

function openShortcutCaptureDialog(window, title, currentAccel, onSave, _) {
	const dialog = new Adw.Window({
		transient_for: window,
		modal: true,
		resizable: false,
		default_width: 360,
		default_height: 220,
		title,
	});

	const toolbar = new Adw.ToolbarView();
	toolbar.add_top_bar(new Adw.HeaderBar());

	const box = new Gtk.Box({
		orientation: Gtk.Orientation.VERTICAL,
		spacing: 12,
		margin_top: 24,
		margin_bottom: 24,
		margin_start: 24,
		margin_end: 24,
		valign: Gtk.Align.CENTER,
		halign: Gtk.Align.CENTER,
	});

	box.append(new Gtk.Image({
		icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
		pixel_size: 40,
	}));

	const heading = new Gtk.Label({
		label: _('Press a new shortcut'),
		css_classes: ['title-3'],
	});
	box.append(heading);

	const hint = new Gtk.Label({
		label: _('Press Backspace to clear, or Escape to cancel.'),
		css_classes: ['dim-label'],
		wrap: true,
		justify: Gtk.Justification.CENTER,
	});
	box.append(hint);

	if (currentAccel) {
		box.append(new Gtk.ShortcutLabel({
			accelerator: currentAccel,
			halign: Gtk.Align.CENTER,
		}));
	};

	toolbar.set_content(box);
	dialog.set_content(toolbar);

	const keyController = new Gtk.EventControllerKey();
	keyController.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
		if (MODIFIER_KEYVALS.has(keyval)) {
			return Gdk.EVENT_PROPAGATE;
		};

		const mask = state & Gtk.accelerator_get_default_mod_mask();

		if (keyval === Gdk.KEY_Escape && mask === 0) {
			dialog.close();
			return Gdk.EVENT_STOP;
		};

		if (keyval === Gdk.KEY_BackSpace && mask === 0) {
			onSave('');
			dialog.close();
			return Gdk.EVENT_STOP;
		};

		if (Gtk.accelerator_valid(keyval, mask)) {
			const accel = Gtk.accelerator_name(keyval, mask);
			if (accel) {
				onSave(accel);
				dialog.close();
				return Gdk.EVENT_STOP;
			};
		};

		return Gdk.EVENT_STOP;
	});
	dialog.add_controller(keyController);
	dialog.present();
}

export function createShortcutRow({settings, key, window, title, subtitle, _}) {
	const row = new Adw.ActionRow({
		title,
		subtitle,
		activatable: true,
	});

	const shortcutLabel = new Gtk.ShortcutLabel({
		accelerator: settings.get_strv(key)[0] ?? '',
		disabled_text: _('Disabled'),
		valign: Gtk.Align.CENTER,
	});
	row.add_suffix(shortcutLabel);

	row.connect('activated', () => {
		const current = settings.get_strv(key)[0] ?? '';
		openShortcutCaptureDialog(window, title, current, nextAccel => {
			settings.set_strv(key, nextAccel ? [nextAccel] : []);
		}, _);
	});

	const signalId = settings.connect(`changed::${key}`, () => {
		shortcutLabel.set_accelerator(settings.get_strv(key)[0] ?? '');
	});

	row.connect('destroy', () => {
		settings.disconnect(signalId);
	});

	return row;
}
