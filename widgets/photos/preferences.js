import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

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
const PHOTO_DIRECTORIES_KEY = 'photos-directories';

function getPrimaryDefaultCameraPath() {
	const homeDir = GLib.get_home_dir();
	const picturesDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ??
		GLib.build_filenamev([homeDir, 'Pictures']);
	return GLib.build_filenamev([picturesDir, 'Camera']);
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

function appendConfiguredPaths(settings, newPaths) {
	const existing = settings.get_strv(PHOTO_DIRECTORIES_KEY)
		.map(value => String(value ?? '').trim())
		.filter(Boolean);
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

	settings.set_strv(PHOTO_DIRECTORIES_KEY, merged);
}

export function createPhotosPreferencesGroup(settings, window, _) {
	const group = new Adw.PreferencesGroup({
		title: _('Photos'),
		description: _('Choose folders or individual image files and configure the slideshow.'),
	});

	const cancellable = new Gio.Cancellable();
	let destroyed = false;

	const headerBox = new Gtk.Box({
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

	headerBox.append(addFolderButton);
	headerBox.append(addPhotosButton);
	group.set_header_suffix(headerBox);

	const slideshowRow = new Adw.SwitchRow({
		title: _('Enable slideshow'),
		subtitle: _('Cycle through photos automatically'),
	});
	settings.bind(SLIDESHOW_ENABLED_KEY, slideshowRow, 'active', Gio.SettingsBindFlags.DEFAULT);
	group.add(slideshowRow);

	const intervalRow = new Adw.SpinRow({
		title: _('Slideshow interval (seconds)'),
		subtitle: _('Time between automatic photo changes'),
		adjustment: new Gtk.Adjustment({
			lower: 5,
			upper: 300,
			step_increment: 5,
			page_increment: 30,
		}),
		digits: 0,
		numeric: true,
	});
	let syncingInterval = false;
	intervalRow.set_value(settings.get_int(SLIDESHOW_INTERVAL_KEY));
	intervalRow.connect('notify::value', () => {
		if (syncingInterval) {
			return;
		};
		settings.set_int(SLIDESHOW_INTERVAL_KEY, Math.round(intervalRow.get_value()));
	});
	group.add(intervalRow);

	const manualEntryRow = new Adw.EntryRow({
		title: _('Add folder or photo path manually'),
		show_apply_button: true,
	});
	manualEntryRow.set_tooltip_text(_('Enter a folder or image path (for example ~/Pictures/Camera) and press Apply'));
	manualEntryRow.connect('apply', () => {
		const raw = manualEntryRow.get_text().trim();
		if (!raw) {
			return;
		};
		appendConfiguredPaths(settings, [raw]);
		manualEntryRow.set_text('');
	});
	group.add(manualEntryRow);

	addFolderButton.connect('clicked', () => {
		const dialog = new Gtk.FileDialog({
			title: _('Select Photo Folder'),
			modal: true,
			initial_folder: getInitialBrowseFolder(settings.get_strv(PHOTO_DIRECTORIES_KEY)),
		});

		dialog.select_folder(window, cancellable, (source, result) => {
			if (destroyed) {
				return;
			};
			try {
				const folder = source.select_folder_finish(result);
				const path = folder?.get_path();
				if (path) {
					appendConfiguredPaths(settings, [path]);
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
			initial_folder: getInitialBrowseFolder(settings.get_strv(PHOTO_DIRECTORIES_KEY)),
			default_filter: filter,
			filters,
		});

		dialog.open_multiple(window, cancellable, (source, result) => {
			if (destroyed) {
				return;
			};
			try {
				const listModel = source.open_multiple_finish(result);
				const paths = [];
				const count = listModel?.get_n_items() ?? 0;
				for (let index = 0; index < count; index++) {
					const file = listModel.get_item(index);
					const path = file?.get_path();
					if (path) {
						paths.push(path);
					};
				};
				if (paths.length > 0) {
					appendConfiguredPaths(settings, paths);
				};
			} catch (error) {
				if (error instanceof GLib.Error && error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED)) {
					return;
				};
				console.error(`Unable to select photos: ${error.message}`);
			};
		});
	});

	let dynamicRows = [];

	const rebuildPathRows = () => {
		if (destroyed) {
			return;
		};

		for (const row of dynamicRows) {
			group.remove(row);
		};
		dynamicRows = [];

		const entries = settings.get_strv(PHOTO_DIRECTORIES_KEY)
			.map(value => String(value ?? '').trim())
			.filter(Boolean);

		if (entries.length === 0) {
			const defaultCamera = formatDisplayPath(getPrimaryDefaultCameraPath());
			const defaultRow = new Adw.ActionRow({
				title: _('Using default photo folders'),
				subtitle: `${defaultCamera} (${_('fallback: Screenshots, Pictures, Downloads')})`,
				use_markup: false,
			});
			defaultRow.add_prefix(new Gtk.Image({icon_name: 'folder-pictures-symbolic'}));
			group.add(defaultRow);
			dynamicRows.push(defaultRow);
			return;
		};

		entries.forEach((entry, index) => {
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
				const current = settings.get_strv(PHOTO_DIRECTORIES_KEY)
					.map(value => String(value ?? '').trim())
					.filter(Boolean);
				current.splice(index, 1);
				settings.set_strv(PHOTO_DIRECTORIES_KEY, current);
			});
			row.add_suffix(removeButton);

			group.add(row);
			dynamicRows.push(row);
		});

		const resetRow = new Adw.ActionRow({
			title: _('Reset to default folders'),
			subtitle: formatDisplayPath(getPrimaryDefaultCameraPath()),
			use_markup: false,
			activatable: true,
		});
		resetRow.add_prefix(new Gtk.Image({icon_name: 'view-refresh-symbolic'}));
		resetRow.connect('activated', () => {
			settings.set_strv(PHOTO_DIRECTORIES_KEY, []);
		});
		group.add(resetRow);
		dynamicRows.push(resetRow);
	};

	rebuildPathRows();

	const signalIds = [
		settings.connect(`changed::${PHOTO_DIRECTORIES_KEY}`, rebuildPathRows),
		settings.connect(`changed::${SLIDESHOW_INTERVAL_KEY}`, () => {
			if (destroyed) {
				return;
			};
			const nextValue = settings.get_int(SLIDESHOW_INTERVAL_KEY);
			if (Math.round(intervalRow.get_value()) !== nextValue) {
				syncingInterval = true;
				intervalRow.set_value(nextValue);
				syncingInterval = false;
			};
		}),
	];

	group.connect('destroy', () => {
		destroyed = true;
		cancellable.cancel();
		for (const id of signalIds) {
			settings.disconnect(id);
		};
	});

	return group;
}
