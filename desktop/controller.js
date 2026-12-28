import GLib from 'gi://GLib';
import {WorkspaceIntegration} from '../workspaceIntegration.js';

import {DesktopLayout} from './layout.js';
import {DesktopTheme} from './theme.js';
import {DesktopRenderer} from './renderer.js';
import {DesktopGallery} from './gallery.js';
import {WidgetResources} from './resources.js';

export class ExtensionController {
	constructor(settings, directory, openPreferences) {
		this._settings = settings;
		this._openPreferences = openPreferences;
		this._spacingTimerId = 0;
		this._layout = new DesktopLayout(settings);
		this._theme = new DesktopTheme(settings);
		this._resources = new WidgetResources(settings, directory);
		this._workspaceIntegration = new WorkspaceIntegration();
		this._renderer = new DesktopRenderer(settings, this._layout, this._theme,
			this._workspaceIntegration, id => this.removeWidget(id),
			type => this._resources?.ensureStylesheet(type),
			(id, zoom) => this.resizeWidget(id, zoom),
			(id, fonts) => this.updateWidgetFonts(id, fonts),
			(id, ratio) => this.updateWidgetRatio(id, ratio));
		this._gallery = new DesktopGallery(settings, this._theme, this._renderer,
			this._workspaceIntegration, this, () => this._resources?.ensureAllStylesheets());
	};

	enable() {
		this._layout.enable();
		const activeTypes = this._layout.widgets.map(widget => widget.type);
		this._resources.enable(activeTypes);
		this._theme.enable(() => {
			this._renderer.rebuild();
			this._gallery.invalidate();
		}, accent => this._gallery.setAccentColor(accent, false));
		this._renderer.enable();
		this._gallery.enable();
		this._workspaceIntegration.enable(this._renderer.allLayersMap());
		this._settings.connectObject('changed::layout-json', () => {
			if (this._layout.isSaving)
				return;
			this._layout.reload();
			this._renderer.rebuild();
			this._gallery.invalidate();
		}, this);
		const onSpacingChanged = () => {
			if (this._layout.isSaving || this._spacingTimerId)
				return;
			this._spacingTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
				this._spacingTimerId = 0;
				if (!this._layout || this._layout.isSaving)
					return GLib.SOURCE_REMOVE;
				this._layout.applySpacing();
				this._renderer.rebuild();
				return GLib.SOURCE_REMOVE;
			});
		};
		if (this._settings.settings_schema?.has_key('layout-widget-gap')) {
			this._settings.connectObject('changed::layout-widget-gap', onSpacingChanged, this);
		};
		if (this._settings.settings_schema?.has_key('layout-edge-margin')) {
			this._settings.connectObject('changed::layout-edge-margin', onSpacingChanged, this);
		};
		const onSecondaryChanged = () => this._renderer?.syncSecondaryMonitors(true);
		for (const key of [
			'secondary-monitor-mode',
			'secondary-monitor-target',
			'secondary-monitor-connectors',
			'secondary-monitor-blur',
		]) {
			if (this._settings.settings_schema?.has_key(key)) {
				this._settings.connectObject(`changed::${key}`, onSecondaryChanged, this);
			};
		};
	};

	destroy() {
		if (this._spacingTimerId) {
			GLib.Source.remove(this._spacingTimerId);
			this._spacingTimerId = 0;
		};
		this._settings?.disconnectObject(this);
		this._settings = null;
		this._workspaceIntegration.destroy();
		this._gallery.destroy();
		this._renderer.destroy();
		this._theme.destroy();
		this._resources.destroy();
		this._layout.destroy();
		this._openPreferences = null;
		this._workspaceIntegration = null;
		this._gallery = null;
		this._renderer = null;
		this._theme = null;
		this._resources = null;
		this._layout = null;
	};

	toggleGallery() {
		this._gallery.toggle();
	};

	get editMode() {
		return this._renderer.editMode;
	};

	setEditMode(enabled) {
		this._renderer.setEditMode(enabled);
	};

	canAddWidget(type) {
		return this._layout.canAdd(type);
	};

	addWidget(type, size = null, dropPoint = null) {
		const widget = this._layout.add(type, size, dropPoint);
		if (widget) {
			this._renderer.rebuild();
			if (this._renderer.editMode) {
				this._renderer.selectWidget(widget.id);
			};
			this._gallery.invalidate();
		};
	};

	resizeWidget(id, zoom) {
		const widget = this._layout.resizeWidget(id, zoom);
		if (widget) {
			this._renderer.recreateWidget(widget);
		};
	};

	updateWidgetFonts(id, fonts) {
		const widget = this._layout.setWidgetFonts(id, fonts);
		if (widget) {
			this._renderer.recreateWidget(widget);
		};
	};

	updateWidgetRatio(id, ratio) {
		const widget = this._layout.setWidgetRatio(id, ratio);
		if (widget) {
			this._renderer.recreateWidget(widget);
		};
	};

	removeWidget(id) {
		this._layout.remove(id);
		this._renderer.rebuild();
		this._gallery.invalidate();
	};

	resetWidgets() {
		this._layout.reset();
		this._renderer.rebuild();
		this._gallery.invalidate();
	};

	openPreferences() {
		this._openPreferences();
	};
};
