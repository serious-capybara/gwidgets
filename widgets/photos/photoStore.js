import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {warn} from '../../logger.js';

export const IMAGE_EXTENSIONS = ['.avif', '.bmp', '.gif', '.jpeg', '.jpg', '.png', '.svg', '.webp'];
export const PHOTO_SETTINGS_KEY = 'photos-directories';

const MAX_SCAN_DEPTH = 4;
const MAX_IMAGES_PER_ROOT = 300;
const PHOTO_CACHE_TTL_MS = 60 * 1000;
const ENUMERATE_BATCH_SIZE = 64;

let poolCache = {
	time: 0,
	configKey: null,
	pools: [],
};

const activeAssignments = new Map();
const rememberedPaths = new Map();

function queryFileInfoAsync(file, attributes, cancellable) {
	return new Promise((resolve, reject) => {
		file.query_info_async(attributes, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
			try {
				resolve(source.query_info_finish(result));
			} catch (error) {
				reject(error);
			};
		});
	});
}

function enumerateChildrenAsync(directory, cancellable) {
	return new Promise((resolve, reject) => {
		directory.enumerate_children_async(
			'standard::name,standard::type',
			Gio.FileQueryInfoFlags.NONE,
			GLib.PRIORITY_DEFAULT,
			cancellable,
			(source, result) => {
				try {
					resolve(source.enumerate_children_finish(result));
				} catch (error) {
					reject(error);
				};
			}
		);
	});
}

function nextFilesAsync(enumerator, cancellable) {
	return new Promise((resolve, reject) => {
		enumerator.next_files_async(ENUMERATE_BATCH_SIZE, GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
			try {
				resolve(source.next_files_finish(result));
			} catch (error) {
				reject(error);
			};
		});
	});
}

function closeEnumeratorAsync(enumerator) {
	return new Promise(resolve => {
		enumerator.close_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
			try {
				source.close_finish(result);
			} catch (_error) {
				// Best-effort close on cleanup/cancellation.
			};
			resolve();
		});
	});
}

function isErrorCode(error, code) {
	return error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, code);
}

export function filePath(file) {
	return file?.get_path() ?? null;
}

export function safeImageUri(file) {
	const uri = file?.get_uri() ?? null;
	if (typeof uri !== 'string' || uri.length === 0 || uri.length > 4096 || /[\u0000-\u001f\u007f]/u.test(uri)) {
		return null;
	};

	try {
		const parsed = GLib.Uri.parse(uri, GLib.UriFlags.NONE);
		const scheme = parsed.get_scheme()?.toLowerCase();
		return scheme === 'file' ? parsed.to_string() : null;
	} catch {
		return null;
	};
}

export function isSupportedImageName(name) {
	if (typeof name !== 'string' || name.length === 0) {
		return false;
	};

	const lower = name.toLowerCase();
	return IMAGE_EXTENSIONS.some(extension => lower.endsWith(extension));
}

export function getDefaultPhotoDirectories() {
	const homeDir = GLib.get_home_dir();
	const xdgPictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES);
	const picturesDir = xdgPictures ?? GLib.build_filenamev([homeDir, 'Pictures']);
	const downloadsDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ??
		GLib.build_filenamev([homeDir, 'Downloads']);

	const candidates = [
		GLib.build_filenamev([picturesDir, 'Camera']),
		GLib.build_filenamev([homeDir, 'Pictures', 'Camera']),
		GLib.build_filenamev([picturesDir, 'Screenshots']),
		picturesDir,
		downloadsDir,
	];

	return [...new Set(candidates.filter(Boolean))];
}

export function resolveConfiguredFile(entry) {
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
	let expanded = trimmed;
	if (trimmed === '~') {
		expanded = homeDir;
	} else if (trimmed.startsWith('~/')) {
		expanded = GLib.build_filenamev([homeDir, trimmed.slice(2)]);
	} else if (!trimmed.startsWith('/')) {
		expanded = GLib.build_filenamev([homeDir, trimmed]);
	};

	return Gio.File.new_for_path(expanded);
}

async function collectPicturesAsync(directory, images, seenDirectories, seenFiles, cancellable, depth = 0, ignoreMissing = false) {
	if (!directory || cancellable?.is_cancelled() || depth > MAX_SCAN_DEPTH || images.length >= MAX_IMAGES_PER_ROOT) {
		return;
	};

	const path = directory.get_path();
	if (!path || seenDirectories.has(path)) {
		return;
	};

	seenDirectories.add(path);

	let enumerator = null;
	const subDirectories = [];

	try {
		enumerator = await enumerateChildrenAsync(directory, cancellable);

		while (!cancellable?.is_cancelled() && images.length < MAX_IMAGES_PER_ROOT) {
			const infos = await nextFilesAsync(enumerator, cancellable);
			if (!infos || infos.length === 0) {
				break;
			};

			for (const info of infos) {
				if (images.length >= MAX_IMAGES_PER_ROOT) {
					break;
				};

				const name = info.get_name();
				const fileType = info.get_file_type();
				const child = directory.get_child(name);

				if (fileType === Gio.FileType.DIRECTORY) {
					subDirectories.push(child);
					continue;
				};

				if (fileType !== Gio.FileType.REGULAR || !isSupportedImageName(name)) {
					continue;
				};

				const childPath = child.get_path();
				if (childPath && !seenFiles.has(childPath)) {
					seenFiles.add(childPath);
					images.push(child);
				};
			};
		};
	} catch (error) {
		if (isErrorCode(error, Gio.IOErrorEnum.CANCELLED)) {
			return;
		};
		if (!(ignoreMissing && isErrorCode(error, Gio.IOErrorEnum.NOT_FOUND))) {
			warn('photos-directory-read', `Could not read photos from ${path}: ${error.message}`);
		};
	} finally {
		if (enumerator) {
			await closeEnumeratorAsync(enumerator);
		};
	};

	for (const subDirectory of subDirectories) {
		if (cancellable?.is_cancelled() || images.length >= MAX_IMAGES_PER_ROOT) {
			break;
		};
		await collectPicturesAsync(subDirectory, images, seenDirectories, seenFiles, cancellable, depth + 1, ignoreMissing);
	};
}

function sortFilesByPath(files) {
	files.sort((a, b) => (a.get_path() ?? '').localeCompare(b.get_path() ?? ''));
}

async function scanCustomEntriesAsync(entries, cancellable) {
	const customImages = [];
	const seenFiles = new Set();
	const seenDirectories = new Set();

	for (const entry of entries) {
		if (cancellable?.is_cancelled()) {
			return [];
		};

		const file = resolveConfiguredFile(entry);
		const path = filePath(file);
		if (!file || !path) {
			continue;
		};

		try {
			const info = await queryFileInfoAsync(file, 'standard::type,standard::name', cancellable);
			const fileType = info.get_file_type();

			if (fileType === Gio.FileType.DIRECTORY) {
				const dirImages = [];
				await collectPicturesAsync(file, dirImages, seenDirectories, seenFiles, cancellable, 0, false);
				sortFilesByPath(dirImages);
				customImages.push(...dirImages);
			} else if (fileType === Gio.FileType.REGULAR) {
				if (isSupportedImageName(info.get_name() ?? path) && !seenFiles.has(path)) {
					seenFiles.add(path);
					customImages.push(file);
				};
			};
		} catch (error) {
			if (isErrorCode(error, Gio.IOErrorEnum.CANCELLED)) {
				return [];
			};
			warn('photos-path-read', `Could not read path ${path}: ${error.message}`);
		};
	};

	return customImages.length > 0 ? [customImages] : [];
}

async function scanDefaultDirectoriesAsync(cancellable) {
	const directories = getDefaultPhotoDirectories();
	const pools = [];

	for (const dirPath of directories) {
		if (cancellable?.is_cancelled()) {
			return [];
		};

		const images = [];
		await collectPicturesAsync(
			Gio.File.new_for_path(dirPath),
			images,
			new Set(),
			new Set(),
			cancellable,
			0,
			true
		);
		sortFilesByPath(images);
		if (images.length > 0) {
			pools.push(images);
		};
	};

	return pools;
}

export function invalidatePoolCache() {
	poolCache = {
		time: 0,
		configKey: null,
		pools: [],
	};
}

export async function loadPhotoPoolsAsync(settings, {force = false, cancellable = null} = {}) {
	const entries = (settings?.get_strv(PHOTO_SETTINGS_KEY) ?? [])
		.map(value => String(value ?? '').trim())
		.filter(Boolean);
	const configKey = JSON.stringify(entries);
	const now = Date.now();

	if (!force && poolCache.configKey === configKey && now - poolCache.time < PHOTO_CACHE_TTL_MS) {
		return poolCache.pools;
	};

	const pools = entries.length > 0
		? await scanCustomEntriesAsync(entries, cancellable)
		: await scanDefaultDirectoriesAsync(cancellable);

	if (!cancellable?.is_cancelled()) {
		poolCache = {
			time: Date.now(),
			configKey,
			pools,
		};
	};

	return pools;
}

export async function fileExistsAsync(file, cancellable = null) {
	if (!file) {
		return false;
	};

	try {
		await queryFileInfoAsync(file, 'standard::type', cancellable);
		return true;
	} catch (_error) {
		return false;
	};
}

function stablePictureIndex(seed, length) {
	let hash = Math.floor(Date.now() / 86400000);

	for (const character of String(seed)) {
		hash = ((hash * 31) + character.codePointAt(0)) >>> 0;
	};

	return hash % length;
}

export function activePoolForFile(pools, file) {
	const targetPath = filePath(file);
	if (targetPath) {
		const matchingPool = pools.find(pool => pool.some(item => filePath(item) === targetPath));
		if (matchingPool) {
			return matchingPool;
		};
	};

	return pools.find(pool => pool.length > 0) ?? [];
}

export function assignPictureFile(assignment, pools, {excludedPath = null} = {}) {
	if (!pools || pools.length === 0) {
		activeAssignments.delete(assignment.token);
		return null;
	};

	const preferredPath = activeAssignments.get(assignment.token) ?? rememberedPaths.get(assignment.id) ?? null;
	const poolPaths = new Set(pools.flatMap(pool => pool.map(filePath)));
	const usedPaths = new Set(
		[...activeAssignments.entries()]
			.filter(([token, path]) => token !== assignment.token && poolPaths.has(path))
			.map(([, path]) => path)
	);

	for (const skipUsed of [true, false]) {
		for (const pool of pools) {
			const available = pool.filter(file => {
				const path = filePath(file);
				if (!path || path === excludedPath) {
					return false;
				};
				return !skipUsed || !usedPaths.has(path);
			});

			if (available.length === 0) {
				continue;
			};

			const current = preferredPath
				? available.find(file => filePath(file) === preferredPath)
				: null;
			const selected = current ?? available[stablePictureIndex(assignment.id, available.length)];
			const selectedPath = filePath(selected);

			activeAssignments.set(assignment.token, selectedPath);
			rememberedPaths.set(assignment.id, selectedPath);
			return selected;
		};
	};

	activeAssignments.delete(assignment.token);
	return null;
}

export function stepPictureFile(assignment, pools, currentFile, direction = 1) {
	const pool = activePoolForFile(pools, currentFile);
	if (pool.length === 0) {
		activeAssignments.delete(assignment.token);
		return null;
	};

	const currentPath = filePath(currentFile);
	const currentIndex = currentPath
		? pool.findIndex(file => filePath(file) === currentPath)
		: -1;
	const step = direction >= 0 ? 1 : -1;
	const nextIndex = currentIndex === -1
		? 0
		: (currentIndex + step + pool.length) % pool.length;
	const selected = pool[nextIndex];
	const selectedPath = filePath(selected);

	activeAssignments.set(assignment.token, selectedPath);
	rememberedPaths.set(assignment.id, selectedPath);
	return selected;
}

export function forgetRememberedPath(widgetId) {
	rememberedPaths.delete(widgetId);
}

export function releasePictureFile(assignment) {
	activeAssignments.delete(assignment.token);
}

export function cleanupPhotoStore() {
	invalidatePoolCache();
	activeAssignments.clear();
	rememberedPaths.clear();
}
