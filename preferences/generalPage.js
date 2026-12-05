import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {createShortcutRow, createSpinRow, createSwitchRow, showToast} from './helpers.js';

const GALLERY_SHORTCUT_KEY = 'toggle-gallery';
const LAUNCHER_ENABLED_KEY = 'edge-launcher-enabled';
const WIDGET_GAP_KEY = 'layout-widget-gap';
const EDGE_MARGIN_KEY = 'layout-edge-margin';
const FONT_TITLE_KEY = 'font-title-size';
const FONT_SUBTITLE_KEY = 'font-subtitle-size';
const FONT_BODY_KEY = 'font-body-size';
const DEFAULT_FONT_TITLE = 12;
const DEFAULT_FONT_SUBTITLE = 11;
const DEFAULT_FONT_BODY = 10;
const LAYOUT_KEY = 'layout-json';

function createJsonFileFilter(_) {
	const filter = new Gtk.FileFilter();
	filter.set_name(_('JSON layout files'));
	filter.add_mime_type('application/json');
	filter.add_suffix('json');
	return filter;
}

function validateLayoutPayload(text) {
	const parsed = JSON.parse(text);
	if (!parsed || !Array.isArray(parsed.widgets)) {
		throw new Error('Layout file must contain a "widgets" array.');
	};
	return JSON.stringify({widgets: parsed.widgets});
}

export function createGeneralPage({settings, window, toastOverlay, _}) {
	const page = new Adw.PreferencesPage({
		title: _('General'),
		icon_name: 'preferences-system-symbolic',
	});

	const cancellable = new Gio.Cancellable();
	let destroyed = false;

	const shortcutGroup = new Adw.PreferencesGroup({
		title: _('Widget Gallery Shortcut'),
	});

	const clearButton = new Gtk.Button({
		icon_name: 'user-trash-symbolic',
		tooltip_text: _('Clear shortcut'),
		valign: Gtk.Align.CENTER,
		css_classes: ['flat', 'destructive-action'],
	});
	clearButton.set_sensitive(Boolean(settings.get_strv(GALLERY_SHORTCUT_KEY)[0]));
	clearButton.connect('clicked', () => {
		settings.set_strv(GALLERY_SHORTCUT_KEY, []);
		showToast(toastOverlay, _('Gallery shortcut cleared'));
	});
	shortcutGroup.set_header_suffix(clearButton);

	const shortcutSignalId = settings.connect(`changed::${GALLERY_SHORTCUT_KEY}`, () => {
		if (!destroyed) {
			clearButton.set_sensitive(Boolean(settings.get_strv(GALLERY_SHORTCUT_KEY)[0]));
		};
	});

	shortcutGroup.add(createShortcutRow({
		settings,
		key: GALLERY_SHORTCUT_KEY,
		window,
		title: _('Widget Gallery Shortcut'),
		subtitle: _('Global shortcut to open the widget gallery. Click to change.'),
		_,
	}));
	page.add(shortcutGroup);

	const widgetsGroup = new Adw.PreferencesGroup({
		title: _('Widgets'),
		description: _('Control how the widget gallery and desktop launcher behave.'),
	});

	widgetsGroup.add(createSwitchRow(
		settings,
		LAUNCHER_ENABLED_KEY,
		_('Show panel icon'),
		_('Display the widget gallery button in the GNOME top panel')
	));
	page.add(widgetsGroup);

	const spacingGroup = new Adw.PreferencesGroup({
		title: _('Spacing and Margins'),
		description: _('Adjust spacing between placed widgets and margins from screen edges.'),
	});
	if (!settings.settings_schema || settings.settings_schema.has_key(WIDGET_GAP_KEY)) {
		spacingGroup.add(createSpinRow(
			settings,
			WIDGET_GAP_KEY,
			_('Gap between widgets (px)'),
			_('Minimum space kept between placed widgets on the desktop'),
			{lower: 0, upper: 80, step: 2, page: 10}
		));
	};
	if (!settings.settings_schema || settings.settings_schema.has_key(EDGE_MARGIN_KEY)) {
		spacingGroup.add(createSpinRow(
			settings,
			EDGE_MARGIN_KEY,
			_('Screen edge margin (px)'),
			_('Minimum gap kept between placed widgets and the edges of the screen'),
			{lower: 0, upper: 120, step: 2, page: 10}
		));
	};
	page.add(spacingGroup);

	const typographyGroup = new Adw.PreferencesGroup({
		title: _('Typography'),
		description: _('Base font sizes at 40% zoom. Other zoom levels scale proportionally.'),
	});
	const resetFontsButton = new Gtk.Button({
		icon_name: 'edit-undo-symbolic',
		tooltip_text: _('Reset default font sizes (12 / 11 / 10 px)'),
		valign: Gtk.Align.CENTER,
		css_classes: ['flat'],
	});
	resetFontsButton.connect('clicked', () => {
		if (!settings.settings_schema || settings.settings_schema.has_key(FONT_TITLE_KEY)) {
			settings.set_int(FONT_TITLE_KEY, DEFAULT_FONT_TITLE);
		};
		if (!settings.settings_schema || settings.settings_schema.has_key(FONT_SUBTITLE_KEY)) {
			settings.set_int(FONT_SUBTITLE_KEY, DEFAULT_FONT_SUBTITLE);
		};
		if (!settings.settings_schema || settings.settings_schema.has_key(FONT_BODY_KEY)) {
			settings.set_int(FONT_BODY_KEY, DEFAULT_FONT_BODY);
		};
		showToast(toastOverlay, _('Default font sizes restored'));
	});
	typographyGroup.set_header_suffix(resetFontsButton);
	if (!settings.settings_schema || settings.settings_schema.has_key(FONT_TITLE_KEY)) {
		typographyGroup.add(createSpinRow(
			settings,
			FONT_TITLE_KEY,
			_('Title font size (px)'),
			_('Base widget title size at 40% zoom'),
			{lower: 8, upper: 40, step: 1, page: 4}
		));
	};
	if (!settings.settings_schema || settings.settings_schema.has_key(FONT_SUBTITLE_KEY)) {
		typographyGroup.add(createSpinRow(
			settings,
			FONT_SUBTITLE_KEY,
			_('Subtitle font size (px)'),
			_('Base widget subheading size at 40% zoom'),
			{lower: 8, upper: 36, step: 1, page: 4}
		));
	};
	if (!settings.settings_schema || settings.settings_schema.has_key(FONT_BODY_KEY)) {
		typographyGroup.add(createSpinRow(
			settings,
			FONT_BODY_KEY,
			_('Body font size (px)'),
			_('Base widget body text size at 40% zoom'),
			{lower: 7, upper: 32, step: 1, page: 4}
		));
	};
	page.add(typographyGroup);

	const layoutGroup = new Adw.PreferencesGroup({
		title: _('Layout'),
		description: _('Manage your saved desktop widget layout. Reset or imported layouts apply on reload.'),
	});

	const resetRow = new Adw.ActionRow({
		title: _('Reset default widgets'),
		subtitle: _('Restore the default widgets and positions'),
		activatable: true,
	});
	resetRow.add_suffix(new Gtk.Image({
		icon_name: 'view-refresh-symbolic',
		valign: Gtk.Align.CENTER,
	}));
	resetRow.connect('activated', () => {
		settings.set_string(LAYOUT_KEY, '');
		showToast(toastOverlay, _('Default widget layout restored'));
	});
	layoutGroup.add(resetRow);

	const exportRow = new Adw.ActionRow({
		title: _('Export layout'),
		subtitle: _('Save the current widget layout to a JSON file'),
		activatable: true,
	});
	exportRow.add_suffix(new Gtk.Image({
		icon_name: 'document-save-symbolic',
		valign: Gtk.Align.CENTER,
	}));
	exportRow.connect('activated', () => {
		const raw = settings.get_string(LAYOUT_KEY);
		let prettyJson = '';
		try {
			prettyJson = JSON.stringify(raw ? JSON.parse(raw) : {widgets: []}, null, 2);
		} catch {
			prettyJson = JSON.stringify({widgets: []}, null, 2);
		};

		const filter = createJsonFileFilter(_);
		const filters = new Gio.ListStore({item_type: Gtk.FileFilter.$gtype});
		filters.append(filter);

		const dialog = new Gtk.FileDialog({
			title: _('Export Widget Layout'),
			modal: true,
			initial_name: 'widgets-layout.json',
			default_filter: filter,
			filters,
		});

		dialog.save(window, cancellable, (source, result) => {
			if (destroyed) {
				return;
			};
			try {
				const file = source.save_finish(result);
				if (!file) {
					return;
				};
				const bytes = new TextEncoder().encode(prettyJson);
				file.replace_contents_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable, (f, res) => {
					if (destroyed) {
						return;
					};
					try {
						f.replace_contents_finish(res);
						showToast(toastOverlay, _('Layout exported'));
					} catch (error) {
						if (!(error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))) {
							showToast(toastOverlay, _('Failed to export layout'));
						};
					};
				});
			} catch (error) {
				if (error instanceof GLib.Error && error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED)) {
					return;
				};
				console.error(`Unable to export layout: ${error.message}`);
			};
		});
	});
	layoutGroup.add(exportRow);

	const importRow = new Adw.ActionRow({
		title: _('Import layout'),
		subtitle: _('Load a widget layout from a JSON file'),
		activatable: true,
	});
	importRow.add_suffix(new Gtk.Image({
		icon_name: 'document-open-symbolic',
		valign: Gtk.Align.CENTER,
	}));
	importRow.connect('activated', () => {
		const filter = createJsonFileFilter(_);
		const filters = new Gio.ListStore({item_type: Gtk.FileFilter.$gtype});
		filters.append(filter);

		const dialog = new Gtk.FileDialog({
			title: _('Import Widget Layout'),
			modal: true,
			default_filter: filter,
			filters,
		});

		dialog.open(window, cancellable, (source, result) => {
			if (destroyed) {
				return;
			};
			try {
				const file = source.open_finish(result);
				if (!file) {
					return;
				};
				file.load_contents_async(cancellable, (f, res) => {
					if (destroyed) {
						return;
					};
					try {
						const [ok, contents] = f.load_contents_finish(res);
						if (!ok || !contents) {
							throw new Error('Empty layout file.');
						};
						const text = new TextDecoder('utf-8').decode(contents);
						settings.set_string(LAYOUT_KEY, validateLayoutPayload(text));
						showToast(toastOverlay, _('Layout imported'));
					} catch (error) {
						if (error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
							return;
						};
						showToast(toastOverlay, _('Invalid layout JSON file'));
					};
				});
			} catch (error) {
				if (error instanceof GLib.Error && error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED)) {
					return;
				};
				console.error(`Unable to import layout: ${error.message}`);
			};
		});
	});
	layoutGroup.add(importRow);

	page.add(layoutGroup);

	page.connect('destroy', () => {
		destroyed = true;
		cancellable.cancel();
		settings.disconnect(shortcutSignalId);
	});

	return page;
}
