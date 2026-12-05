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
		this._layout = new DesktopLayout(settings);
		this._theme = new DesktopTheme(settings);
		this._resources = new WidgetResources(settings, directory);
		this._workspaceIntegration = new WorkspaceIntegration();
		this._renderer = new DesktopRenderer(settings, this._layout, this._theme,
			this._workspaceIntegration, id => this.removeWidget(id),
			type => this._resources?.ensureStylesheet(type));
		this._gallery = new DesktopGallery(settings, this._theme, this._renderer,
			this._workspaceIntegration, this, () => this._resources?.ensureAllStylesheets());
	};

	enable() {
		this._layout.enable();
		this._resources.enable(this._layout.widgets.map(widget => widget.type));
		this._theme.enable(() => {
			this._renderer.rebuild();
			this._gallery.invalidate();
		}, accent => this._gallery.setAccentColor(accent));
		this._renderer.enable();
		this._gallery.enable();
		this._workspaceIntegration.enable(this._renderer.layer);
		this._settings.connectObject('changed::layout-json', () => {
			if (this._layout.isSaving)
				return;
			this._layout.reload();
			this._renderer.rebuild();
			this._gallery.invalidate();
		}, this);
	};

	destroy() {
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
		if (this._layout.add(type, size, dropPoint)) {
			this._renderer.rebuild();
			this._gallery.invalidate();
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
