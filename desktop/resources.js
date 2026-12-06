import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {WIDGET_MODULES, WIDGETS} from './catalog.js';
import * as Storage from '../utils/storage.js';

export class WidgetResources {
	constructor(settings, directory) {
		this._settings = settings;
		this._directory = directory;
		this._stylesheets = [];
		this._loadedTypes = new Set();
		this._bundleLoaded = false;
		this._modules = [];
		this._theme = null;
	};

	enable(_initialTypes = null) {
		this._theme = St.ThemeContext.get_for_stage(global.stage).get_theme();

		for (const widgetModule of WIDGET_MODULES) {
			this._modules.push(widgetModule);
			widgetModule.initialize?.({settings: this._settings});
		};

		if (this._loadBundledStylesheet()) {
			return;
		};

		const targetTypes = _initialTypes ? new Set(_initialTypes) : null;
		for (const widgetModule of WIDGET_MODULES) {
			if (!targetTypes || targetTypes.has(widgetModule.type)) {
				this.ensureStylesheet(widgetModule.type);
			};
		};
	};

	_loadBundledStylesheet() {
		if (!this._theme || !this._directory) {
			return false;
		};

		try {
			const seenPaths = new Set();
			const files = [];
			const sigParts = [this._directory.get_path() ?? ''];

			for (const widgetModule of WIDGET_MODULES) {
				if (!widgetModule?.stylesheet || seenPaths.has(widgetModule.stylesheet)) {
					continue;
				};
				seenPaths.add(widgetModule.stylesheet);
				const file = this._directory.resolve_relative_path(widgetModule.stylesheet);
				if (!file?.query_exists(null)) {
					continue;
				};
				const info = file.query_info('standard::size,time::modified', Gio.FileQueryInfoFlags.NONE, null);
				sigParts.push(`${widgetModule.stylesheet}:${info.get_size()}:${info.get_attribute_uint64('time::modified')}`);
				files.push({stylesheet: widgetModule.stylesheet, file});
			};

			if (files.length === 0) {
				this._bundleLoaded = true;
				return true;
			};

			const cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'gwidgets@serious-capybara.com']);
			GLib.mkdir_with_parents(cacheDir, 0o755);
			const bundlePath = GLib.build_filenamev([cacheDir, 'widgets-bundle.css']);
			const bundleFile = Gio.File.new_for_path(bundlePath);
			const header = `/* ${sigParts.join('|')} */\n`;

			let needsWrite = true;
			if (bundleFile.query_exists(null)) {
				try {
					const [ok, bytes] = bundleFile.load_contents(null);
					if (ok) {
						const existing = new TextDecoder().decode(bytes);
						if (existing.startsWith(header)) {
							needsWrite = false;
						};
					};
				} catch (_error) {
					needsWrite = true;
				};
			};

			if (needsWrite) {
				const decoder = new TextDecoder();
				const chunks = [header];
				for (const {stylesheet, file} of files) {
					const [ok, bytes] = file.load_contents(null);
					if (ok) {
						chunks.push(`\n/* ${stylesheet} */\n`, decoder.decode(bytes), '\n');
					};
				};
				GLib.file_set_contents(bundlePath, chunks.join(''));
			};

			this._theme.load_stylesheet(bundleFile);
			this._stylesheets.push(bundleFile);
			this._bundleLoaded = true;
			for (const widgetModule of WIDGET_MODULES) {
				this._loadedTypes.add(widgetModule.type);
			};
			return true;
		} catch (_error) {
			return false;
		};
	};

	ensureStylesheet(type) {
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
		if (this._bundleLoaded) {
			return;
		};
		for (const widgetModule of WIDGET_MODULES) {
			this.ensureStylesheet(widgetModule.type);
		};
	};

	destroy() {
		for (const widgetModule of this._modules) widgetModule.cleanup?.();
		this._modules = [];
		this._loadedTypes.clear();
		this._bundleLoaded = false;
		Storage.cleanup();
		for (const file of this._stylesheets) this._theme?.unload_stylesheet(file);
		this._stylesheets = [];
		this._settings = null;
		this._directory = null;
		this._theme = null;
	};
};
