import St from 'gi://St';
import {WIDGET_MODULES, WIDGETS} from './catalog.js';
import * as Storage from '../utils/storage.js';

export class WidgetResources {
	constructor(settings, directory) {
		this._settings = settings;
		this._directory = directory;
		this._stylesheets = [];
		this._loadedTypes = new Set();
		this._modules = [];
		this._theme = null;
	};

	enable(initialTypes = null) {
		this._theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
		const targetTypes = initialTypes ? new Set(initialTypes) : null;

		for (const widgetModule of WIDGET_MODULES) {
			this._modules.push(widgetModule);
			widgetModule.initialize?.({settings: this._settings});

			if (!targetTypes || targetTypes.has(widgetModule.type)) {
				this.ensureStylesheet(widgetModule.type);
			};
		};
	};

	ensureStylesheet(type) {
		if (!this._theme || !this._directory || this._loadedTypes.has(type)) {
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
		for (const widgetModule of WIDGET_MODULES) {
			this.ensureStylesheet(widgetModule.type);
		};
	};

	destroy() {
		for (const widgetModule of this._modules) widgetModule.cleanup?.();
		this._modules = [];
		this._loadedTypes.clear();
		Storage.cleanup();
		for (const file of this._stylesheets) this._theme?.unload_stylesheet(file);
		this._stylesheets = [];
		this._settings = null;
		this._directory = null;
		this._theme = null;
	};
};
