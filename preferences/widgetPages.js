import Adw from 'gi://Adw';
import {createBmsSyncRow, createThemeComboRow} from './blurMyShell.js';
import Gtk from 'gi://Gtk';
import {populatePhotosPreferencesPage} from '../widgets/photos/preferences.js';
import {
	bindSingleInstanceDescription,
	createEntryRow,
	createLinkRow,
	createSpinRow,
	createSwitchRow,
	getPlacedWidgets,
	showToast,
} from './helpers.js';

const HOUR_FORMATS = ['12', '24'];
const DEFAULT_STOCK_SYMBOLS = ['^GSPC', '^IXIC', 'AAPL'];
const MAX_STOCK_SYMBOLS = 8;
const WIDGET_GAP_KEY = 'layout-widget-gap';
const EDGE_MARGIN_KEY = 'layout-edge-margin';

const SOURCE_URL = 'https://github.com/serious-capybara/gwidgets';
const ISSUES_URL = `${SOURCE_URL}/issues`;
const OPEN_METEO_URL = 'https://open-meteo.com/';
const UPSTREAM_AUTHOR_URL = 'https://github.com/TheRealSourcer';
const CONTRIBUTOR_URL = 'https://github.com/r3nhick';

function createMultiInstanceOverviewPage({settings, type, title, itemLabel, iconName, description, _}) {
	const page = new Adw.PreferencesPage({title, icon_name: iconName});

	const group = new Adw.PreferencesGroup({
		title,
		description,
	});

	let dynamicRows = [];
	let lastSignature = '';
	const rebuild = (force = false) => {
		const matches = getPlacedWidgets(settings).filter(widget => widget.type === type);
		const signature = matches.map(w => w.id).join('|');
		if (!force && signature === lastSignature && dynamicRows.length > 0) {
			return;
		};
		lastSignature = signature;

		for (const row of dynamicRows) {
			group.remove(row);
		};
		dynamicRows = [];

		if (matches.length === 0) {
			const emptyRow = new Adw.ActionRow({
				title: _('Not placed on desktop'),
				subtitle: _('Add this widget from the gallery (Super+W) to create a new instance.'),
			});
			emptyRow.add_prefix(new Gtk.Image({icon_name: iconName}));
			group.add(emptyRow);
			dynamicRows.push(emptyRow);
			return;
		};

		matches.forEach((widget, index) => {
			const row = new Adw.ActionRow({
				title: `${itemLabel} ${index + 1}`,
				subtitle: _('Widget ID: %s · Independent data').replace('%s', widget.id),
				use_markup: false,
			});
			row.add_prefix(new Gtk.Image({icon_name: iconName}));
			group.add(row);
			dynamicRows.push(row);
		});
	};

	rebuild(true);
	const signalId = settings.connect('changed::layout-json', () => rebuild(false));
	page.connect('destroy', () => settings.disconnect(signalId));

	page.add(group);
	return page;
}

export function createPhotosPage({settings, window, _}) {
	const page = new Adw.PreferencesPage({
		title: _('Photos Widget'),
		icon_name: 'image-x-generic-symbolic',
	});
	return populatePhotosPreferencesPage(page, settings, window, _);
}

export function createTasksPage({settings, _}) {
	return createMultiInstanceOverviewPage({
		settings,
		type: 'todo',
		title: _('Tasks Widget'),
		itemLabel: _('Tasks'),
		iconName: 'view-list-symbolic',
		description: _('Multiple instances supported · Each widget saves its own task list independently.'),
		_,
	});
}

export function createAppLauncherPage({settings, _}) {
	return createMultiInstanceOverviewPage({
		settings,
		type: 'applauncher',
		title: _('App Launcher Widget'),
		itemLabel: _('App Launcher'),
		iconName: 'view-app-grid-symbolic',
		description: _('Multiple instances supported · Each launcher saves its own pinned apps independently.'),
		_,
	});
}

export function createScreenTimePage({settings, _}) {
	const page = new Adw.PreferencesPage({
		title: _('Screen Time Widget'),
		icon_name: 'preferences-system-time-symbolic',
	});

	const group = new Adw.PreferencesGroup({
		title: _('Screen Time'),
	});
	bindSingleInstanceDescription(
		group,
		settings,
		'screentime',
		_('Configure local application usage retention'),
		_
	);

	group.add(createSpinRow(
		settings,
		'screentime-retention-days',
		_('History retention (days)'),
		_('Number of days of local per-application history to keep'),
		{lower: 1, upper: 3650, step: 1, page: 30}
	));

	page.add(group);
	return page;
}

export function createMusicPage({settings, _}) {
	const page = new Adw.PreferencesPage({
		title: _('Music Widget'),
		icon_name: 'audio-x-generic-symbolic',
	});

	const playbackGroup = new Adw.PreferencesGroup({
		title: _('Playback Sources'),
	});
	bindSingleInstanceDescription(
		playbackGroup,
		settings,
		'music',
		_('Control which media players appear in the Music widget'),
		_
	);

	playbackGroup.add(createSwitchRow(
		settings,
		'music-ignore-browsers',
		_('Ignore web browsers'),
		_('Prevent browser media sessions from taking over the Music widget')
	));
	playbackGroup.add(createSwitchRow(
		settings,
		'hide-system-media-controls',
		_('Hide GNOME media controls'),
		_('Hide the built-in media cards in the notification list while active')
	));
	page.add(playbackGroup);

	const appearanceGroup = new Adw.PreferencesGroup({
		title: _('Backdrop'),
	});
	appearanceGroup.add(createSwitchRow(
		settings,
		'music-blurred-background',
		_('Tint Music with album artwork'),
		_('Use enlarged, dimmed artwork behind high-contrast playback controls')
	));
	page.add(appearanceGroup);

	return page;
}

export function createWeatherPage({settings, window, toastOverlay, _}) {
	const page = new Adw.PreferencesPage({
		title: _('Weather Widget'),
		icon_name: 'weather-few-clouds-symbolic',
	});

	const group = new Adw.PreferencesGroup({
		title: _('Weather Location'),
	});
	bindSingleInstanceDescription(
		group,
		settings,
		'weather',
		_('Set a custom city or sync with GNOME Weather'),
		_
	);

	const locationRow = createEntryRow(settings, 'weather-location', _('City name'), {
		tooltip: _('City for Open-Meteo, for example New York or Tokyo'),
		onSaved: value => showToast(toastOverlay, value ? _('Weather location updated') : _('Using GNOME Weather location')),
	});
	group.add(locationRow);

	const clearRow = new Adw.ActionRow({
		title: _('Use GNOME Weather location'),
		subtitle: _('Clear custom city and sync with the GNOME Weather app if installed'),
		activatable: true,
	});
	clearRow.add_prefix(new Gtk.Image({icon_name: 'edit-clear-symbolic'}));
	clearRow.set_sensitive(Boolean(settings.get_string('weather-location').trim()));
	clearRow.connect('activated', () => {
		settings.set_string('weather-location', '');
		showToast(toastOverlay, _('Using GNOME Weather location'));
	});
	const locationSignalId = settings.connect('changed::weather-location', () => {
		clearRow.set_sensitive(Boolean(settings.get_string('weather-location').trim()));
	});
	clearRow.connect('destroy', () => settings.disconnect(locationSignalId));
	group.add(clearRow);
	page.add(group);

	const providerGroup = new Adw.PreferencesGroup({
		title: _('Forecast Provider'),
	});
	providerGroup.add(createLinkRow(
		window,
		_('Open-Meteo'),
		_('Weather and geocoding data powered by Open-Meteo.com'),
		'weather-clear-symbolic',
		OPEN_METEO_URL
	));
	page.add(providerGroup);

	return page;
}

export function createDigitalClockPage({settings, _}) {
	const page = new Adw.PreferencesPage({
		title: _('Digital Clock Widget'),
		icon_name: 'alarm-symbolic',
	});

	const group = new Adw.PreferencesGroup({
		title: _('Time Display'),
	});
	bindSingleInstanceDescription(
		group,
		settings,
		'digitalclock',
		_('Customize Digital Clock formatting'),
		_
	);

	const formatRow = new Adw.ComboRow({
		title: _('Clock format'),
		subtitle: _('Choose a 12-hour or 24-hour clock'),
		model: Gtk.StringList.new([_('12-hour'), _('24-hour')]),
	});
	let syncingFormat = false;
	formatRow.set_selected(Math.max(0, HOUR_FORMATS.indexOf(settings.get_string('digitalclock-hour-format'))));
	group.add(formatRow);

	group.add(createSwitchRow(
		settings,
		'digitalclock-show-seconds',
		_('Show seconds'),
		_('Display seconds when supported by the selected clock size')
	));

	const amPmRow = createSwitchRow(
		settings,
		'digitalclock-show-ampm',
		_('Show AM/PM'),
		_('Display the period indicator in 12-hour mode')
	);
	amPmRow.set_sensitive(formatRow.get_selected() === 0);
	group.add(amPmRow);

	formatRow.connect('notify::selected', () => {
		const selected = formatRow.get_selected();
		amPmRow.set_sensitive(selected === 0);
		if (!syncingFormat) {
			settings.set_string('digitalclock-hour-format', HOUR_FORMATS[selected] ?? '24');
		};
	});

	const formatSignalId = settings.connect('changed::digitalclock-hour-format', () => {
		const targetIndex = Math.max(0, HOUR_FORMATS.indexOf(settings.get_string('digitalclock-hour-format')));
		if (formatRow.get_selected() !== targetIndex) {
			syncingFormat = true;
			formatRow.set_selected(targetIndex);
			syncingFormat = false;
		};
		amPmRow.set_sensitive(targetIndex === 0);
	});
	formatRow.connect('destroy', () => settings.disconnect(formatSignalId));

	page.add(group);
	return page;
}

export function createGitHubPage({settings, toastOverlay, _}) {
	const page = new Adw.PreferencesPage({
		title: _('GitHub Widget'),
		icon_name: 'system-users-symbolic',
	});

	const group = new Adw.PreferencesGroup({
		title: _('Profile and Theme'),
	});
	bindSingleInstanceDescription(
		group,
		settings,
		'github',
		_('Configure the public GitHub profile'),
		_
	);

	group.add(createEntryRow(settings, 'github-username', _('GitHub username'), {
		tooltip: _('Public GitHub handle (without @)'),
		normalize: value => value.trim().replace(/^@/, ''),
		onSaved: value => showToast(toastOverlay, value ? _('GitHub username updated') : _('GitHub username cleared')),
	}));

	group.add(createSwitchRow(
		settings,
		'github-use-green',
		_('Use GitHub green colors'),
		_('Use GitHub’s contribution colors instead of the system accent color')
	));

	page.add(group);
	return page;
}

export function createStocksPage({settings, toastOverlay, _}) {
	const page = new Adw.PreferencesPage({
		title: _('Stocks Widget'),
		icon_name: 'utilities-system-monitor-symbolic',
	});

	const group = new Adw.PreferencesGroup({
		title: _('Watchlist'),
	});
	bindSingleInstanceDescription(
		group,
		settings,
		'stocks',
		_('Add up to 8 market ticker symbols (for example ^GSPC, AAPL, MSFT)'),
		_
	);

	const addRow = new Adw.EntryRow({
		title: _('Add ticker symbol'),
		show_apply_button: true,
	});
	addRow.connect('apply', () => {
		const raw = addRow.get_text().trim().toUpperCase();
		if (!raw) {
			return;
		};
		const incoming = raw.split(',').map(s => s.trim()).filter(Boolean);
		const current = settings.get_strv('stocks-symbols').map(s => s.trim().toUpperCase()).filter(Boolean);
		const merged = [...new Set([...current, ...incoming])].slice(0, MAX_STOCK_SYMBOLS);
		settings.set_strv('stocks-symbols', merged);
		addRow.set_text('');
		showToast(toastOverlay, _('Watchlist updated'));
	});
	group.add(addRow);

	let dynamicRows = [];
	const rebuildSymbolRows = () => {
		for (const row of dynamicRows) {
			group.remove(row);
		};
		dynamicRows = [];

		const symbols = settings.get_strv('stocks-symbols').filter(Boolean);
		symbols.forEach((symbol, index) => {
			const row = new Adw.ActionRow({
				title: symbol,
				use_markup: false,
			});
			row.add_prefix(new Gtk.Image({icon_name: 'utilities-system-monitor-symbolic'}));

			const removeButton = new Gtk.Button({
				icon_name: 'user-trash-symbolic',
				valign: Gtk.Align.CENTER,
				tooltip_text: _('Remove symbol'),
				css_classes: ['flat'],
			});
			removeButton.connect('clicked', () => {
				const next = settings.get_strv('stocks-symbols').filter((_, i) => i !== index);
				settings.set_strv('stocks-symbols', next);
			});
			row.add_suffix(removeButton);
			group.add(row);
			dynamicRows.push(row);
		});

		const resetRow = new Adw.ActionRow({
			title: _('Reset default symbols'),
			subtitle: DEFAULT_STOCK_SYMBOLS.join(', '),
			use_markup: false,
			activatable: true,
		});
		resetRow.add_prefix(new Gtk.Image({icon_name: 'view-refresh-symbolic'}));
		resetRow.connect('activated', () => {
			settings.set_strv('stocks-symbols', [...DEFAULT_STOCK_SYMBOLS]);
			showToast(toastOverlay, _('Default stock symbols restored'));
		});
		group.add(resetRow);
		dynamicRows.push(resetRow);
	};

	rebuildSymbolRows();
	const signalId = settings.connect('changed::stocks-symbols', rebuildSymbolRows);
	page.connect('destroy', () => settings.disconnect(signalId));

	page.add(group);
	return page;
}

export function createAppearancePage({settings, _}) {
	const page = new Adw.PreferencesPage({
		title: _('Appearance'),
		icon_name: 'applications-graphics-symbolic',
	});

	const themeGroup = new Adw.PreferencesGroup({
		title: _('Widget Theme'),
		description: _('Choose light, dark, or system styling for all desktop widgets.'),
	});
	themeGroup.add(createThemeComboRow({settings, _}));
	themeGroup.add(createBmsSyncRow({settings, _}));
	page.add(themeGroup);

	const group = new Adw.PreferencesGroup({
		title: _('Widget Surfaces'),
		description: _('Customize widget transparency, blur, outer stroke, and corner roundness.'),
	});

	const blurRow = createSwitchRow(
		settings,
		'style-background-blur',
		_('Translucent blurred widgets'),
		_('Make widget surfaces semi-transparent and blur the wallpaper behind them')
	);
	const hasBmsSync = Boolean(settings.settings_schema?.has_key('style-blur-my-shell-sync'));
	const updateBlurSensitivity = () => {
		const synced = hasBmsSync && settings.get_boolean('style-blur-my-shell-sync');
		blurRow.set_sensitive(!synced);
	};
	updateBlurSensitivity();
	const syncChangedId = hasBmsSync
		? settings.connect('changed::style-blur-my-shell-sync', updateBlurSensitivity)
		: 0;
	blurRow.connect('destroy', () => {
		if (syncChangedId)
			settings.disconnect(syncChangedId);
	});
	group.add(blurRow);

	if (!settings.settings_schema || settings.settings_schema.has_key('style-widget-stroke')) {
		group.add(createSwitchRow(
			settings,
			'style-widget-stroke',
			_('Widget stroke'),
			_('Show an outer border stroke around desktop widgets')
		));
	};

	group.add(createSpinRow(
		settings,
		'style-border-radius',
		_('Widget corner radius (px)'),
		_('Roundness of widget corners in pixels'),
		{lower: 12, upper: 40, step: 1, page: 4}
	));

	page.add(group);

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
	return page;
}

export function createAboutPage({window, metadata, _}) {
	const page = new Adw.PreferencesPage({
		title: _('About'),
		icon_name: 'dialog-information-symbolic',
	});

	const infoGroup = new Adw.PreferencesGroup({
		title: _('gWidgets'),
		description: _('Frosted-glass desktop widgets for GNOME Shell'),
	});

	const versionName = metadata?.['version-name'] ?? (metadata?.version ? String(metadata.version) : null);
	if (versionName) {
		const versionRow = new Adw.ActionRow({
			title: _('Version'),
			subtitle: versionName,
		});
		versionRow.add_prefix(new Gtk.Image({icon_name: 'dialog-information-symbolic'}));
		infoGroup.add(versionRow);
	};

	infoGroup.add(createLinkRow(
		window,
		_('Source code'),
		_('View gWidgets on GitHub'),
		'folder-publicshare-symbolic',
		SOURCE_URL
	));
	infoGroup.add(createLinkRow(
		window,
		_('Report a problem'),
		_('Open the GitHub issue tracker'),
		'dialog-warning-symbolic',
		ISSUES_URL
	));
	infoGroup.add(createLinkRow(
		window,
		_('Weather data'),
		_('Powered by Open-Meteo.com'),
		'weather-clear-symbolic',
		OPEN_METEO_URL
	));

	page.add(infoGroup);

	const privacyGroup = new Adw.PreferencesGroup({
		title: _('Privacy and Data Sources'),
		description: _('Network endpoints and clipboard behavior used by optional widgets.'),
	});
	const networkRow = new Adw.ActionRow({
		title: _('Network requests'),
		subtitle: _('Optional online widgets fetch public data from Open-Meteo (CC BY 4.0, non-commercial), LRCLIB, Yahoo Finance, and GitHub only when active.'),
	});
	networkRow.add_prefix(new Gtk.Image({icon_name: 'network-workgroup-symbolic'}));
	privacyGroup.add(networkRow);

	const clipboardRow = new Adw.ActionRow({
		title: _('Clipboard access'),
		subtitle: _('Write-only clipboard access copies highlighted task text when pressing Ctrl+C inside the Tasks viewer; clipboard contents are never read.'),
	});
	clipboardRow.add_prefix(new Gtk.Image({icon_name: 'edit-copy-symbolic'}));
	privacyGroup.add(clipboardRow);
	page.add(privacyGroup);

	const creditsGroup = new Adw.PreferencesGroup({
		title: _('Credits'),
		description: _('Built upon open-source GNOME Shell desktop widget projects.'),
	});
	creditsGroup.add(createLinkRow(
		window,
		_('TheRealSourcer'),
		_('Original Widgets author (github.com/TheRealSourcer)'),
		'system-users-symbolic',
		UPSTREAM_AUTHOR_URL
	));
	creditsGroup.add(createLinkRow(
		window,
		_('r3nhick'),
		_('Author of desktop-widgets (github.com/r3nhick)'),
		'system-users-symbolic',
		CONTRIBUTOR_URL
	));
	page.add(creditsGroup);
	return page;
}
