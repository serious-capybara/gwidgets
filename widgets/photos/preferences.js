import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {DEFAULT_ZOOM, normalizeRatio, normalizeZoom} from '../../utils/widgetSize.js';
import {createWidgetLayoutRows} from '../../preferences/widgetSizeSection.js';

const IMAGE_MIME_TYPES = [
	'image/avif',
	'image/bmp',
	'image/gif',
	'image/jpeg',
	'image/png',
	'image/svg+xml',
	'image/webp',
];

const IMAGE_SUFFIXES = ['avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp'];
const SLIDESHOW_ENABLED_KEY = 'photos-enable-slide-show';
const SLIDESHOW_INTERVAL_KEY = 'photos-slide-interval';
const PHOTO_WIDGET_SOURCES_KEY = 'photos-widget-sources';
const PHOTO_WIDGET_CONFIGS_KEY = 'photos-widget-configs';
const LAYOUT_KEY = 'layout-json';

const MIN_INTERVAL = 5;
const MAX_INTERVAL = 300;
const DEFAULT_INTERVAL = 30;

function getPrimaryDefaultCameraPath() {
	const homeDir = GLib.get_home_dir();
	const picturesDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ??
		GLib.build_filenamev([homeDir, 'Pictures']);
	return GLib.build_filenamev([picturesDir, 'Camera']);
}

function getPlacedPhotoWidgets(settings) {
	const raw = settings?.get_string(LAYOUT_KEY)?.trim();
	if (!raw) {
		return [{id: 'photos-default', type: 'photos', size: '4:3', zoom: DEFAULT_ZOOM}];
	};

	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed?.widgets)) {
			return [{id: 'photos-default', type: 'photos', size: '4:3', zoom: DEFAULT_ZOOM}];
		};
		return parsed.widgets
			.filter(widget => widget?.id && widget?.type === 'photos')
			.map(widget => ({
				id: String(widget.id),
				type: 'photos',
				size: normalizeRatio(widget.size, '4:3'),
				zoom: normalizeZoom(widget.zoom, DEFAULT_ZOOM),
			}));
	} catch {
		return [{id: 'photos-default', type: 'photos', size: '4:3', zoom: DEFAULT_ZOOM}];
	};
}

function readJsonMap(settings, key) {
	if (!settings) {
		return {};
	};
	if (settings.settings_schema && !settings.settings_schema.has_key(key)) {
		return {};
	};

	try {
		const raw = settings.get_string(key);
		if (!raw) {
			return {};
		};
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	};
}

function getEntriesForWidget(settings, widgetId) {
	const map = readJsonMap(settings, PHOTO_WIDGET_SOURCES_KEY);
	const list = map[widgetId];
	return Array.isArray(list)
		? list.map(value => String(value ?? '').trim()).filter(Boolean)
		: [];
}

function setEntriesForWidget(settings, widgetId, entries) {
	const cleaned = entries.map(value => String(value ?? '').trim()).filter(Boolean);
	const map = readJsonMap(settings, PHOTO_WIDGET_SOURCES_KEY);
	if (cleaned.length === 0) {
		delete map[widgetId];
	} else {
		map[widgetId] = cleaned;
	};
	settings.set_string(PHOTO_WIDGET_SOURCES_KEY, JSON.stringify(map));
}

function clampInterval(value) {
	return Math.max(MIN_INTERVAL, Math.min(MAX_INTERVAL, Math.round(Number(value))));
}

function getSlideshowConfigForWidget(settings, widgetId) {
	const fallbackEnabled = settings.get_boolean(SLIDESHOW_ENABLED_KEY);
	const fallbackInterval = clampInterval(settings.get_int(SLIDESHOW_INTERVAL_KEY) || DEFAULT_INTERVAL);
	const map = readJsonMap(settings, PHOTO_WIDGET_CONFIGS_KEY);
	const cfg = map[widgetId];

	if (!cfg || typeof cfg !== 'object') {
		return {enabled: fallbackEnabled, interval: fallbackInterval};
	};

	return {
		enabled: typeof cfg.slideshowEnabled === 'boolean' ? cfg.slideshowEnabled : fallbackEnabled,
		interval: Number.isFinite(cfg.slideInterval) ? clampInterval(cfg.slideInterval) : fallbackInterval,
	};
}

function updateSlideshowConfigForWidget(settings, widgetId, patch) {
	if (settings.settings_schema && !settings.settings_schema.has_key(PHOTO_WIDGET_CONFIGS_KEY)) {
		return;
	};
	const map = readJsonMap(settings, PHOTO_WIDGET_CONFIGS_KEY);
	const current = getSlideshowConfigForWidget(settings, widgetId);
	map[widgetId] = {
		slideshowEnabled: patch.enabled ?? current.enabled,
		slideInterval: patch.interval !== undefined ? clampInterval(patch.interval) : current.interval,
	};
	settings.set_string(PHOTO_WIDGET_CONFIGS_KEY, JSON.stringify(map));
}

function resolvePathToFile(entry) {
	const trimmed = String(entry ?? '').trim();
	if (!trimmed) {
		return null;
	};

	if (trimmed.startsWith('file://')) {
		try {
			return Gio.File.new_for_uri(trimmed);
		} catch {
			return null;
		};
	};

	const homeDir = GLib.get_home_dir();
	let fullPath = trimmed;
	if (trimmed === '~') {
		fullPath = homeDir;
	} else if (trimmed.startsWith('~/')) {
		fullPath = GLib.build_filenamev([homeDir, trimmed.slice(2)]);
	} else if (!trimmed.startsWith('/')) {
		fullPath = GLib.build_filenamev([homeDir, trimmed]);
	};

	return Gio.File.new_for_path(fullPath);
}

function normalizeEntryForStorage(rawEntry) {
	const file = resolvePathToFile(rawEntry);
	return file?.get_path() ?? String(rawEntry ?? '').trim();
}

function formatDisplayPath(path) {
	const homeDir = GLib.get_home_dir();
	if (path === homeDir) {
		return '~';
	};
	if (path.startsWith(`${homeDir}/`)) {
		return `~/${path.slice(homeDir.length + 1)}`;
	};
	return path;
}

function shortWidgetId(widgetId) {
	const cleaned = String(widgetId ?? '').replace(/^photos-/, '');
	return cleaned.length > 10 ? cleaned.slice(0, 8) : cleaned;
}

function sizeLabel(size, _) {
	const labels = {
		small: _('Small'),
		medium: _('Wide'),
		large: _('Large'),
	};
	return labels[size] ?? _('Wide');
}

function getInitialBrowseFolder(entries) {
	const homeDir = GLib.get_home_dir();
	const picturesDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ??
		GLib.build_filenamev([homeDir, 'Pictures']);

	const candidates = [
		...entries.map(resolvePathToFile).filter(Boolean),
		Gio.File.new_for_path(getPrimaryDefaultCameraPath()),
		Gio.File.new_for_path(picturesDir),
		Gio.File.new_for_path(homeDir),
	];

	for (const candidate of candidates) {
		try {
			const fileType = candidate.query_file_type(Gio.FileQueryInfoFlags.NONE, null);
			if (fileType === Gio.FileType.DIRECTORY) {
				return candidate;
			};
			if (fileType === Gio.FileType.REGULAR) {
				const parent = candidate.get_parent();
				if (parent?.query_exists(null)) {
					return parent;
				};
			};
		} catch (_error) {
			// Fall through to next candidate folder.
		};
	};

	return Gio.File.new_for_path(homeDir);
}

function inspectEntry(entry) {
	const file = resolvePathToFile(entry);
	const resolvedPath = file?.get_path() ?? entry;
	const basename = resolvedPath ? GLib.path_get_basename(resolvedPath) : entry;

	if (!file) {
		return {
			title: basename || entry,
			subtitle: entry,
			iconName: 'dialog-warning-symbolic',
		};
	};

	try {
		const fileType = file.query_file_type(Gio.FileQueryInfoFlags.NONE, null);
		if (fileType === Gio.FileType.DIRECTORY) {
			return {
				title: basename || resolvedPath,
				subtitle: formatDisplayPath(resolvedPath),
				iconName: 'folder-symbolic',
			};
		};
		if (fileType === Gio.FileType.REGULAR) {
			return {
				title: basename || resolvedPath,
				subtitle: formatDisplayPath(resolvedPath),
				iconName: 'image-x-generic-symbolic',
			};
		};
	} catch (_error) {
		// Handled below as missing path.
	};

	return {
		title: basename || resolvedPath,
		subtitle: `${formatDisplayPath(resolvedPath)} (not found)`,
		iconName: 'dialog-warning-symbolic',
	};
}

function createImageFileFilter(_) {
	const filter = new Gtk.FileFilter();
	filter.set_name(_('Image files'));

	for (const mimeType of IMAGE_MIME_TYPES) {
		filter.add_mime_type(mimeType);
	};
	for (const suffix of IMAGE_SUFFIXES) {
		filter.add_suffix(suffix);
	};

	return filter;
}

function appendConfiguredPaths(settings, widgetId, newPaths) {
	const existing = getEntriesForWidget(settings, widgetId);
	const merged = [...existing];
	const seen = new Set(existing.map(normalizeEntryForStorage));

	for (const candidate of newPaths) {
		const normalized = normalizeEntryForStorage(candidate);
		if (!normalized || seen.has(normalized)) {
			continue;
		};
		seen.add(normalized);
		merged.push(normalized);
	};

	setEntriesForWidget(settings, widgetId, merged);
}

function createPhotoFrameGroup({settings, window, widget, index, cancellable, isDestroyed, _}) {
	const safeId = GLib.markup_escape_text(shortWidgetId(widget.id), -1);
	const group = new Adw.PreferencesGroup({
		title: _('Photo Frame %d').replace('%d', index + 1),
		description: `ID: ${safeId} · ${_('Independent slideshow, photos, ratio, and zoom')}`,
	});

	const config = getSlideshowConfigForWidget(settings, widget.id);
	let syncingConfig = false;

	const slideshowRow = new Adw.SwitchRow({
		title: _('Enable slideshow'),
		subtitle: _('Cycle through photos automatically for this frame'),
		active: config.enabled,
	});

	const intervalRow = new Adw.SpinRow({
		title: _('Slideshow interval (seconds)'),
		subtitle: _('Time between automatic photo changes'),
		adjustment: new Gtk.Adjustment({
			lower: MIN_INTERVAL,
			upper: MAX_INTERVAL,
			step_increment: 5,
			page_increment: 30,
		}),
		digits: 0,
		numeric: true,
	});
	intervalRow.set_value(config.interval);
	intervalRow.set_sensitive(config.enabled);

	slideshowRow.connect('notify::active', () => {
		intervalRow.set_sensitive(slideshowRow.get_active());
		if (!syncingConfig) {
			updateSlideshowConfigForWidget(settings, widget.id, {enabled: slideshowRow.get_active()});
		};
	});

	intervalRow.connect('notify::value', () => {
		if (!syncingConfig) {
			updateSlideshowConfigForWidget(settings, widget.id, {interval: intervalRow.get_value()});
		};
	});

	if (!settings.settings_schema || settings.settings_schema.has_key(PHOTO_WIDGET_CONFIGS_KEY)) {
		const configSignalId = settings.connect(`changed::${PHOTO_WIDGET_CONFIGS_KEY}`, () => {
			if (isDestroyed()) {
				return;
			};
			const next = getSlideshowConfigForWidget(settings, widget.id);
			syncingConfig = true;
			if (slideshowRow.get_active() !== next.enabled) {
				slideshowRow.set_active(next.enabled);
			};
			if (Math.round(intervalRow.get_value()) !== next.interval) {
				intervalRow.set_value(next.interval);
			};
			intervalRow.set_sensitive(next.enabled);
			syncingConfig = false;
		});
		group.connect('destroy', () => settings.disconnect(configSignalId));
	};

	group.add(slideshowRow);
	group.add(intervalRow);
	for (const layoutRow of createWidgetLayoutRows(settings, widget, _)) {
		group.add(layoutRow);
	};

	const actionsRow = new Adw.ActionRow({
		title: _('Photo sources'),
		subtitle: _('Select folders or individual images for this frame'),
	});

	const actionsBox = new Gtk.Box({
		orientation: Gtk.Orientation.HORIZONTAL,
		spacing: 6,
		valign: Gtk.Align.CENTER,
	});

	const addFolderButton = new Gtk.Button({
		child: new Adw.ButtonContent({
			icon_name: 'folder-new-symbolic',
			label: _('Add Folder'),
		}),
		tooltip_text: _('Select a folder of photos'),
	});

	const addPhotosButton = new Gtk.Button({
		child: new Adw.ButtonContent({
			icon_name: 'insert-image-symbolic',
			label: _('Add Photos'),
		}),
		tooltip_text: _('Select one or more image files'),
	});

	actionsBox.append(addFolderButton);
	actionsBox.append(addPhotosButton);
	actionsRow.add_suffix(actionsBox);
	group.add(actionsRow);

	addFolderButton.connect('clicked', () => {
		const dialog = new Gtk.FileDialog({
			title: _('Select Photo Folder'),
			modal: true,
			initial_folder: getInitialBrowseFolder(getEntriesForWidget(settings, widget.id)),
		});

		dialog.select_folder(window, cancellable, (source, result) => {
			if (isDestroyed()) {
				return;
			};
			try {
				const folder = source.select_folder_finish(result);
				const path = folder?.get_path();
				if (path) {
					appendConfiguredPaths(settings, widget.id, [path]);
				};
			} catch (error) {
				if (error instanceof GLib.Error && error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED)) {
					return;
				};
				console.error(`Unable to select photo folder: ${error.message}`);
			};
		});
	});

	addPhotosButton.connect('clicked', () => {
		const filter = createImageFileFilter(_);
		const filters = new Gio.ListStore({item_type: Gtk.FileFilter.$gtype});
		filters.append(filter);

		const dialog = new Gtk.FileDialog({
			title: _('Select Photos'),
			modal: true,
			initial_folder: getInitialBrowseFolder(getEntriesForWidget(settings, widget.id)),
			default_filter: filter,
			filters,
		});

		dialog.open_multiple(window, cancellable, (source, result) => {
			if (isDestroyed()) {
				return;
			};
			try {
				const listModel = source.open_multiple_finish(result);
				const paths = [];
				const count = listModel?.get_n_items() ?? 0;
				for (let idx = 0; idx < count; idx++) {
					const file = listModel.get_item(idx);
					const path = file?.get_path();
					if (path) {
						paths.push(path);
					};
				};
				if (paths.length > 0) {
					appendConfiguredPaths(settings, widget.id, paths);
				};
			} catch (error) {
				if (error instanceof GLib.Error && error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED)) {
					return;
				};
				console.error(`Unable to select photos: ${error.message}`);
			};
		});
	});

	const entries = getEntriesForWidget(settings, widget.id);
	if (entries.length === 0) {
		const defaultRow = new Adw.ActionRow({
			title: _('Using default folder'),
			subtitle: formatDisplayPath(getPrimaryDefaultCameraPath()),
			use_markup: false,
		});
		defaultRow.add_prefix(new Gtk.Image({icon_name: 'folder-pictures-symbolic'}));
		group.add(defaultRow);
	} else {
		entries.forEach((entry, entryIndex) => {
			const details = inspectEntry(entry);
			const row = new Adw.ActionRow({
				title: details.title,
				subtitle: details.subtitle,
				use_markup: false,
				subtitle_lines: 1,
			});
			row.add_prefix(new Gtk.Image({icon_name: details.iconName}));

			const removeButton = new Gtk.Button({
				icon_name: 'edit-delete-symbolic',
				valign: Gtk.Align.CENTER,
				tooltip_text: _('Remove photo source'),
				css_classes: ['flat'],
			});
			removeButton.connect('clicked', () => {
				const current = getEntriesForWidget(settings, widget.id);
				current.splice(entryIndex, 1);
				setEntriesForWidget(settings, widget.id, current);
			});
			row.add_suffix(removeButton);
			group.add(row);
		});
	};

	return group;
}

export function populatePhotosPreferencesPage(page, settings, window, _) {
	const cancellable = new Gio.Cancellable();
	let destroyed = false;
	const isDestroyed = () => destroyed;

	let frameGroups = [];
	let lastPhotoSignature = '';

	const rebuildFrameGroups = (force = false) => {
		if (destroyed) {
			return;
		};

		const photoWidgets = getPlacedPhotoWidgets(settings);
		const signature = JSON.stringify(photoWidgets.map(w => ({
			id: w.id,
			entries: getEntriesForWidget(settings, w.id),
		})));
		if (!force && signature === lastPhotoSignature) {
			return;
		};
		lastPhotoSignature = signature;

		for (const group of frameGroups) {
			page.remove(group);
		};
		frameGroups = [];

		if (photoWidgets.length === 0) {
			const emptyGroup = new Adw.PreferencesGroup({
				title: _('Photos'),
				description: _('Multiple Photos widgets supported · Each widget can have its own slideshow and photos.'),
			});
			const emptyRow = new Adw.ActionRow({
				title: _('No Photos widgets placed on desktop'),
				subtitle: _('Add a Photos widget from the Widget Gallery (Super+W) to customize it here.'),
			});
			emptyRow.add_prefix(new Gtk.Image({icon_name: 'image-x-generic-symbolic'}));
			emptyGroup.add(emptyRow);
			page.add(emptyGroup);
			frameGroups.push(emptyGroup);
			return;
		};

		photoWidgets.forEach((widget, index) => {
			const group = createPhotoFrameGroup({
				settings,
				window,
				widget,
				index,
				cancellable,
				isDestroyed,
				_,
			});
			page.add(group);
			frameGroups.push(group);
		});
	};

	rebuildFrameGroups(true);

	const signalIds = [
		settings.connect(`changed::${LAYOUT_KEY}`, () => rebuildFrameGroups(false)),
	];

	if (!settings.settings_schema || settings.settings_schema.has_key(PHOTO_WIDGET_SOURCES_KEY)) {
		signalIds.push(settings.connect(`changed::${PHOTO_WIDGET_SOURCES_KEY}`, () => rebuildFrameGroups(true)));
	};

	page.connect('destroy', () => {
		destroyed = true;
		cancellable.cancel();
		for (const signalId of signalIds) {
			settings.disconnect(signalId);
		};
	});

	return page;
}
