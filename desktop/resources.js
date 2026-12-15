import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {
	WIDGET_MODULES,
	WIDGETS,
	getLoadedWidgetModule,
	getLoadedWidgetModules,
	preloadWidgetModules,
} from './catalog.js';
import * as Storage from '../utils/storage.js';
import {cleanupHttpSession} from '../utils/http.js';
import {cleanupDesktopAppInfoCache} from '../utils/desktopAppInfo.js';

function loadFileContentsAsync(file, cancellable) {
	return new Promise(resolve => {
		file.load_contents_async(cancellable, (source, res) => {
			try {
				const [ok, bytes] = source.load_contents_finish(res);
				resolve(ok ? new TextDecoder().decode(bytes) : null);
			} catch {
				resolve(null);
			}
		});
	});
}

function queryInfoAsync(file, attrs, cancellable) {
	return new Promise(resolve => {
		file.query_info_async(attrs, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable, (source, res) => {
			try {
				resolve(source.query_info_finish(res));
			} catch {
				resolve(null);
			}
		});
	});
}

export class WidgetResources {
	constructor(settings, directory) {
		this._settings = settings;
		this._directory = directory;
		this._stylesheets = [];
		this._loadedTypes = new Set();
		this._initializedTypes = new Set();
		this._bundleLoaded = false;
		this._bundleFile = null;
		this._validateIdleId = 0;
		this._cancellable = null;
		this._theme = null;
	};

	enable(initialTypes = null) {
		this._theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
		this._cancellable = new Gio.Cancellable();

		const activeTypes = initialTypes ? [...new Set(initialTypes)] : [];
		preloadWidgetModules(activeTypes).then(() => {
			if (this._cancellable?.is_cancelled()) return;
			for (const type of activeTypes) {
				this.ensureInitialized(type);
			}
		}).catch(() => {});

		if (this._loadCachedBundleFast()) {
			this._scheduleBundleValidation();
			return;
		};

		for (const type of activeTypes) {
			this.ensureStylesheet(type);
		};
		this._scheduleBundleValidation();
	};

	ensureInitialized(type) {
		if (!this._settings || this._initializedTypes.has(type)) return;
		const mod = getLoadedWidgetModule(type);
		if (!mod) return;
		this._initializedTypes.add(type);
		mod.initialize?.({settings: this._settings});
	};

	_bundlePath() {
		const cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'gwidgets@serious-capybara.com']);
		return {
			cacheDir,
			bundlePath: GLib.build_filenamev([cacheDir, 'widgets-bundle.css']),
		};
	};

	_loadCachedBundleFast() {
		if (!this._theme || !this._directory) {
			return false;
		};
		const {bundlePath} = this._bundlePath();
		if (!GLib.file_test(bundlePath, GLib.FileTest.IS_REGULAR)) {
			return false;
		};
		try {
			const bundleFile = Gio.File.new_for_path(bundlePath);
			this._theme.load_stylesheet(bundleFile);
			this._stylesheets.push(bundleFile);
			this._bundleFile = bundleFile;
			this._bundleLoaded = true;
			for (const widgetModule of WIDGET_MODULES) {
				this._loadedTypes.add(widgetModule.type);
			};
			return true;
		} catch {
			return false;
		};
	};

	_scheduleBundleValidation() {
		if (this._validateIdleId || !this._theme || !this._directory) return;
		this._validateIdleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
			this._validateIdleId = 0;
			this._validateOrBuildBundleAsync();
			return GLib.SOURCE_REMOVE;
		});
	};

	async _validateOrBuildBundleAsync() {
		const cancellable = this._cancellable;
		if (!cancellable || cancellable.is_cancelled() || !this._theme || !this._directory) return;

		try {
			const seenPaths = new Set();
			const entries = [];
			const sigParts = [this._directory.get_path() ?? ''];

			for (const widgetModule of WIDGET_MODULES) {
				if (!widgetModule?.stylesheet || seenPaths.has(widgetModule.stylesheet)) continue;
				seenPaths.add(widgetModule.stylesheet);
				const file = this._directory.resolve_relative_path(widgetModule.stylesheet);
				if (!file) continue;
				entries.push({stylesheet: widgetModule.stylesheet, file});
			}

			const infos = await Promise.all(
				entries.map(entry => queryInfoAsync(entry.file, 'standard::size,time::modified', cancellable))
			);
			if (cancellable.is_cancelled()) return;

			const validFiles = [];
			for (let i = 0; i < entries.length; i++) {
				const info = infos[i];
				if (!info) continue;
				sigParts.push(`${entries[i].stylesheet}:${info.get_size()}:${info.get_attribute_uint64('time::modified')}`);
				validFiles.push(entries[i]);
			}

			if (validFiles.length === 0) return;

			const {cacheDir, bundlePath} = this._bundlePath();
			const bundleFile = Gio.File.new_for_path(bundlePath);
			const header = `/* ${sigParts.join('|')} */\n`;

			if (this._bundleLoaded) {
				const existing = await loadFileContentsAsync(bundleFile, cancellable);
				if (cancellable.is_cancelled()) return;
				if (existing && existing.startsWith(header)) return;
			}

			const contents = await Promise.all(
				validFiles.map(item => loadFileContentsAsync(item.file, cancellable))
			);
			if (cancellable.is_cancelled()) return;

			const chunks = [header];
			for (let i = 0; i < validFiles.length; i++) {
				if (contents[i] !== null) {
					chunks.push(`\n/* ${validFiles[i].stylesheet} */\n`, contents[i], '\n');
				}
			}

			GLib.mkdir_with_parents(cacheDir, 0o755);
			const bytes = new GLib.Bytes(new TextEncoder().encode(chunks.join('')));
			await new Promise(resolve => {
				bundleFile.replace_contents_bytes_async(
					bytes,
					null,
					false,
					Gio.FileCreateFlags.NONE,
					cancellable,
					(source, res) => {
						try {
							source.replace_contents_finish(res);
							resolve(true);
						} catch {
							resolve(false);
						}
					}
				);
			});
			if (cancellable.is_cancelled() || !this._theme) return;

			if (this._bundleFile) {
				this._theme.unload_stylesheet(this._bundleFile);
				this._stylesheets = this._stylesheets.filter(f => f !== this._bundleFile);
			}
			for (const file of this._stylesheets) {
				this._theme.unload_stylesheet(file);
			}
			this._stylesheets = [bundleFile];
			this._bundleFile = bundleFile;
			this._theme.load_stylesheet(bundleFile);
			this._bundleLoaded = true;
			for (const widgetModule of WIDGET_MODULES) {
				this._loadedTypes.add(widgetModule.type);
			}
		} catch {
		}
	};

	ensureStylesheet(type) {
		this.ensureInitialized(type);
		if (this._bundleLoaded || !this._theme || !this._directory || this._loadedTypes.has(type)) {
			return;
		};

		const widgetModule = WIDGETS.get(type);
		this._loadedTypes.add(type);
		if (!widgetModule?.stylesheet) {
			return;
		};

		const file = this._directory.resolve_relative_path(widgetModule.stylesheet);
		this._theme.load_stylesheet(file);
		this._stylesheets.push(file);
	};

	ensureAllStylesheets() {
		if (!this._bundleLoaded) {
			for (const widgetModule of WIDGET_MODULES) {
				this.ensureStylesheet(widgetModule.type);
			};
		};
	};

	destroy() {
		if (this._validateIdleId) {
			GLib.Source.remove(this._validateIdleId);
			this._validateIdleId = 0;
		};
		this._cancellable?.cancel();
		this._cancellable = null;
		for (const widgetModule of getLoadedWidgetModules()) {
			widgetModule.cleanup?.();
		}
		this._initializedTypes.clear();
		this._loadedTypes.clear();
		this._bundleLoaded = false;
		this._bundleFile = null;
		cleanupHttpSession();
		cleanupDesktopAppInfoCache();
		Storage.cleanup();
		for (const file of this._stylesheets) this._theme?.unload_stylesheet(file);
		this._stylesheets = [];
		this._settings = null;
		this._directory = null;
		this._theme = null;
	};
};
