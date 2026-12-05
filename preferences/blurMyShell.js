import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {
	BMS_ROOT_SCHEMA,
	BMS_WATCHED_WINDOW_LIST_KEYS,
	BMS_WINDOW_LIST_SCHEMA,
	createBmsSettings,
	hasBmsKey,
	parseBmsPipelineStyle,
	resolveBmsPipelineId,
} from '../utils/blurMyShell.js';

const THEME_MODES = ['system', 'light', 'dark'];

export function createThemeComboRow({settings, _}) {
	const model = new Gtk.StringList({
		strings: [
			_('Follow System'),
			_('Light (White)'),
			_('Dark (Black)'),
		],
	});

	const row = new Adw.ComboRow({
		title: _('Widget theme'),
		subtitle: _('Switch widgets between white, black, or system appearance'),
		model,
	});

	let syncing = false;
	const syncFromSettings = () => {
		const mode = hasBmsKey(settings, 'style-theme-mode')
			? settings.get_string('style-theme-mode')
			: 'system';
		const index = Math.max(0, THEME_MODES.indexOf(mode));
		syncing = true;
		row.set_selected(index);
		syncing = false;
	};
	syncFromSettings();

	const selectedId = row.connect('notify::selected', () => {
		if (syncing || !hasBmsKey(settings, 'style-theme-mode'))
			return;
		const mode = THEME_MODES[row.get_selected()] ?? 'system';
		if (settings.get_string('style-theme-mode') !== mode)
			settings.set_string('style-theme-mode', mode);
	});

	const settingsId = hasBmsKey(settings, 'style-theme-mode')
		? settings.connect('changed::style-theme-mode', syncFromSettings)
		: 0;

	row.connect('destroy', () => {
		if (selectedId)
			row.disconnect(selectedId);
		if (settingsId)
			settings.disconnect(settingsId);
	});

	return row;
}

function isDarkForPreview(settings) {
	const mode = hasBmsKey(settings, 'style-theme-mode')
		? settings.get_string('style-theme-mode')
		: 'system';
	if (mode === 'dark')
		return true;
	if (mode === 'light')
		return false;
	return Adw.StyleManager.get_default()?.dark ?? false;
}

export function createBmsSyncRow({settings, _}) {
	const row = new Adw.SwitchRow({
		title: _('Connect to Blur My Shell (Window List)'),
		subtitle: _('Checking Blur My Shell settings...'),
	});

	if (hasBmsKey(settings, 'style-blur-my-shell-sync')) {
		settings.bind(
			'style-blur-my-shell-sync',
			row,
			'active',
			Gio.SettingsBindFlags.DEFAULT
		);
	}

	const rootBms = createBmsSettings(BMS_ROOT_SCHEMA);
	const windowListBms = createBmsSettings(BMS_WINDOW_LIST_SCHEMA);
	const styleManager = Adw.StyleManager.get_default();

	const updateSubtitle = () => {
		if (!windowListBms) {
			row.set_subtitle(_('Blur My Shell is not installed. Enable once installed to mirror its Window List blur and pipeline.'));
			return;
		}
		const blurOn = hasBmsKey(windowListBms, 'blur') && windowListBms.get_boolean('blur');
		if (!blurOn) {
			row.set_subtitle(_('Window List blur is Off in Blur My Shell · Turn it on in Blur My Shell to blur widgets'));
			return;
		}
		const pipelineId = resolveBmsPipelineId(windowListBms, isDarkForPreview(settings));
		const pipeline = parseBmsPipelineStyle(rootBms, pipelineId);
		row.set_subtitle(_('Window List blur is On · Pipeline: %s').replace('%s', pipeline.name));
	};

	updateSubtitle();

	const bmsSignals = [];
	if (windowListBms) {
		for (const key of BMS_WATCHED_WINDOW_LIST_KEYS) {
			if (hasBmsKey(windowListBms, key))
				bmsSignals.push([windowListBms, windowListBms.connect(`changed::${key}`, updateSubtitle)]);
		}
	}
	if (rootBms && hasBmsKey(rootBms, 'pipelines'))
		bmsSignals.push([rootBms, rootBms.connect('changed::pipelines', updateSubtitle)]);

	const themeModeId = hasBmsKey(settings, 'style-theme-mode')
		? settings.connect('changed::style-theme-mode', updateSubtitle)
		: 0;
	const styleManagerId = styleManager
		? styleManager.connect('notify::dark', updateSubtitle)
		: 0;

	row.connect('destroy', () => {
		for (const [obj, id] of bmsSignals)
			obj.disconnect(id);
		if (themeModeId)
			settings.disconnect(themeModeId);
		if (styleManagerId && styleManager)
			styleManager.disconnect(styleManagerId);
	});

	return row;
}
