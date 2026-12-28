import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';

import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {clipRounded} from '../utils/roundedClip.js';
import {ease} from '../utils/animation.js';
import {CHILD_ADDED, VERTICAL} from '../compatibility.js';
import {warn} from '../logger.js';
import {WIDGETS, getLoadedWidgetModule, loadWidgetModule} from './catalog.js';
import {DEFAULT_ZOOM, cornerSafePadding, effectiveBorderRadius, normalizeFonts, normalizeRatio, previewDimensions} from '../utils/widgetSize.js';
import {sizeForWidget} from './layout.js';
import {cleanupAllSharedWallpapers, createBlurredSurface, raiseActor} from './surface.js';
import {DesktopEditor} from './editor.js';
import {DesktopAppLauncher} from './appLauncher.js';
import {SecondaryMonitorManager} from './secondaryMonitors.js';


const ZERO_PADDING_WIDGETS = new Set(['clock', 'photos', 'music', 'screentime', 'applauncher']);

function densityStyleClass(type, width, height) {
	if (ZERO_PADDING_WIDGETS.has(type)) return '';
	const minSide = Math.min(width, height);
	return minSide < 130
		? ' widget-density-tiny'
		: minSide < 185 ? ' widget-density-compact' : '';
};

export class DesktopRenderer {
	constructor(settings, layout, theme, workspaceIntegration, onRemove, ensureStylesheet = null, onResize = null, onFontChange = null, onRatioChange = null) {
		this._layoutSettings = settings;
		this._layout = layout;
		this._theme = theme;
		this._workspaceIntegration = workspaceIntegration;
		this._ensureStylesheet = ensureStylesheet;
		this._layer = null;
		this._views = new Map();
		this._editMode = false;
		this._rebuildIdleId = 0;
		this._geometrySyncId = 0;
		this._rebuiltMonitorWidth = 0;
		this._rebuiltMonitorHeight = 0;
		this._previewQueue = [];
		this._previewIdleId = 0;
		this._raisingLayers = false;
		this._editor = new DesktopEditor(this, layout, theme, onRemove, onResize, onFontChange, onRatioChange);
		this._appLauncher = new DesktopAppLauncher(this);
		this._secondaryMonitors = new SecondaryMonitorManager(settings, layout, this);
	};

	enable() {
		this._createLayer();
		this._appLauncher.enable();
		Main.layoutManager.connectObject('monitors-changed', () => this._scheduleGeometrySync(), this);
		Main.panel?.connectObject('notify::height', () => this._scheduleGeometrySync(), this);
		this._secondaryMonitors?.syncPrimaryState?.();
		this._syncPrimaryVisibility();
		this.rebuild();
		this._secondaryMonitors?.queueSync?.(0);
	};

	destroy() {
		this._clearPreviewQueue();
		if (this._rebuildIdleId) {
			GLib.Source.remove(this._rebuildIdleId);
			this._rebuildIdleId = 0;
		};
		if (this._geometrySyncId) {
			GLib.Source.remove(this._geometrySyncId);
			this._geometrySyncId = 0;
		};
		Main.layoutManager.disconnectObject(this);
		Main.panel?.disconnectObject(this);
		Main.layoutManager._backgroundGroup?.disconnectObject(this);
		this._appLauncher.destroy();
		this._secondaryMonitors?.destroy();
		this._secondaryMonitors = null;
		this._destroyLayer();
		cleanupAllSharedWallpapers();
		this._editor.destroy();
		this._layoutSettings = null;
		this._layout = null;
		this._theme = null;
		this._workspaceIntegration = null;
		this._ensureStylesheet = null;
	};

	get layer() {
		return this._layer;
	};

	get views() {
		return this._views;
	};

	get editMode() {
		return this._editMode;
	};

	setEditMode(enabled) {
		enabled = Boolean(enabled);
		if (enabled === this._editMode) return;

		this._editMode = enabled;
		if (!enabled) {
			this._editor.clearSelection();
		};
		this._syncPrimaryVisibility();
		this.rebuild();
	};

	selectWidget(widgetId) {
		this._editor.selectWidget(widgetId);
	};

	clearSelection() {
		this._editor.clearSelection();
	};

	resolveLayout(anchor = null, animate = false, save = false) {
		return this._layout.resolve(anchor, animate, save,
			(widget, shouldAnimate) => this.animateWidget(widget, shouldAnimate));
	};

	_clearViews(preserveSelection = false) {
		this._editor.clearViews(preserveSelection);
		this._views.clear();
	};

	_syncPrimaryVisibility() {
		if (!this._layer) return;
		this._layer.visible = Boolean(this._editMode || this._secondaryMonitors?.isPrimaryEnabled?.() !== false);
	};

	allLayersMap() {
		const layers = new Map();
		if (this._layer && this._layer.visible) {
			const primaryIndex = Number.isInteger(Main.layoutManager.primaryIndex)
				? Main.layoutManager.primaryIndex
				: 0;
			layers.set(primaryIndex, this._layer);
		};
		for (const [monitorIndex, actor] of this._secondaryMonitors?.getLayersMap() ?? []) {
			if (actor) layers.set(monitorIndex, actor);
		};
		return layers;
	};

	raiseLayers() {
		if (this._raisingLayers) return;
		this._raisingLayers = true;
		try {
			if (this._layer && this._layer.visible) raiseActor(this._layer);
			for (const actor of this._secondaryMonitors?.getLayersMap().values() ?? []) {
				raiseActor(actor);
			};
		} finally {
			this._raisingLayers = false;
		};
	};

	syncWorkspaceSources() {
		this._workspaceIntegration?.setSources(this.allLayersMap());
	};

	syncSecondaryMonitors(forceRebuild = false) {
		if (!this._secondaryMonitors) return;
		this._secondaryMonitors.sync({forceRebuild});
		this._syncPrimaryVisibility();
		this.raiseLayers();
		this.syncWorkspaceSources();
		this._workspaceIntegration?.queueSync();
	};

	_destroyLayer() {
		this._workspaceIntegration?.setSources(null);
		this._clearViews();
		if (this._layer) {
			Main.layoutManager._backgroundGroup?.disconnectObject(this);
			this._layer.destroy();
			this._layer = null;
		};
	};

	_createLayer() {
		const backgroundGroup = Main.layoutManager._backgroundGroup;

		if (!backgroundGroup) {
			warn('background-group-missing', 'Could not find GNOME Shell background group');
			return;
		};

		this._destroyLayer();

		this._layer = new St.Widget({
			style_class: 'widget-layer',
			reactive: false,
			x_expand: true,
			y_expand: true,
		});
		this._syncPrimaryVisibility();

		backgroundGroup.add_child(this._layer);
		this.raiseLayers();
		backgroundGroup.disconnectObject(this);
		backgroundGroup.connectObject(CHILD_ADDED, (_group, child) => {
			if (this._raisingLayers) return;
			for (const layer of this.allLayersMap().values()) {
				if (child === layer) return;
			};
			this.raiseLayers();
		}, this);
		this.syncWorkspaceSources();
		this._syncLayerGeometry(true);
	};

	_scheduleGeometrySync() {
		const monitor = Main.layoutManager.primaryMonitor;
		if (monitor && this._layer) {
			this._layer.set_position(monitor.x, monitor.y);
			this._layer.set_size(monitor.width, monitor.height);
			this._editor.updateControlPosition();
		};
		if (this._geometrySyncId) {
			GLib.Source.remove(this._geometrySyncId);
		};
		this._geometrySyncId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
			this._geometrySyncId = 0;
			this._syncLayerGeometry(false);
			return GLib.SOURCE_REMOVE;
		});
	};

	_syncLayerGeometry(initial = false) {
		const monitor = Main.layoutManager.primaryMonitor;

		if (!monitor || !this._layer) return;

		this._layer.set_position(monitor.x, monitor.y);
		this._layer.set_size(monitor.width, monitor.height);
		const primarySizeChanged = monitor.width !== this._rebuiltMonitorWidth ||
			monitor.height !== this._rebuiltMonitorHeight;
		if (!initial && !this._rebuildIdleId) {
			if (primarySizeChanged || this._layout.adaptToMonitor()) {
				this.rebuild();
				return;
			};
			this._secondaryMonitors?.sync();
			this._syncPrimaryVisibility();
		};
		this.raiseLayers();
		this.syncWorkspaceSources();
		this._editor.updateControlPosition();

		this._workspaceIntegration.queueSync();
	};

	_clearPreviewQueue() {
		this._previewQueue = [];
		if (this._previewIdleId) {
			GLib.Source.remove(this._previewIdleId);
			this._previewIdleId = 0;
		};
	};

	_enqueuePreviewRender(task) {
		this._previewQueue.push(task);
		if (this._previewIdleId)
			return;
		this._previewIdleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
			while (this._previewQueue.length > 0) {
				const next = this._previewQueue.shift();
				if (next())
					return GLib.SOURCE_CONTINUE;
			};
			this._previewIdleId = 0;
			return GLib.SOURCE_REMOVE;
		});
	};

	createPreview(type, ratio, availableWidth, availableHeight) {
		const normalizedRatio = normalizeRatio(ratio, WIDGETS.get(type)?.defaultSize ?? '1:1');
		const [width, height] = previewDimensions(normalizedRatio, 216);
		const baseTheme = this._theme.current();
		const effectiveRadius = effectiveBorderRadius(baseTheme.radius, width, height);
		const cornerPadding = cornerSafePadding(width, height, effectiveRadius, baseTheme.stroke !== false);
		const isZeroPad = ZERO_PADDING_WIDGETS.has(type);
		const theme = {
			...baseTheme,
			blur: false,
			radius: effectiveRadius,
			cornerPadding,
			padding: isZeroPad ? null : cornerPadding,
		};
		theme.background = theme.dark ? '#242424' : '#ffffff';
		const widget = {
			id: `preview-${type}-${normalizedRatio}`,
			type,
			size: normalizedRatio,
			zoom: DEFAULT_ZOOM,
			width,
			height,
			data: {},
		};
		const densityClass = densityStyleClass(type, width, height);
		const surface = new St.BoxLayout({
			...VERTICAL,
			style_class: `widget widget-${type}${densityClass}`,
			style: this._theme.styleForWidget(widget, theme), width, height,
			clip_to_allocation: true,
		});
		try {
			const body = new St.Bin({
				style_class: 'widget-body', x_expand: true, y_expand: true});
			surface.add_child(body);
			let queued = false;
			let rendered = false;
			let destroyed = false;
			surface.connectObject('destroy', () => {
				destroyed = true;
			}, surface);
			surface.connectObject('notify::mapped', () => {
				if (queued || rendered || destroyed || !surface.mapped) return;
				queued = true;
				this._enqueuePreviewRender(() => {
					if (rendered || destroyed || !surface.mapped)
						return false;
					rendered = true;
					try {
						this._renderWidget(widget, body, theme, true, false);
					} catch (error) {
						warn(`preview-${type}`, error.message);
					};
					return true;
				});
			}, surface);
			const previewInset = 8;
			const scale = Math.min(
				(availableWidth - previewInset * 2) / 480,
				(availableHeight - previewInset * 2) / 228
			);
			surface.set_scale(scale, scale);
			surface.set_position(Math.round((availableWidth - width * scale) / 2),
				Math.round((availableHeight - height * scale) / 2));
			return surface;
		} catch (error) {
			surface.destroy();
			throw error;
		};
	};

	rebuild() {
		if (!this._layer) return;

		if (this._rebuildIdleId) {
			GLib.Source.remove(this._rebuildIdleId);
			this._rebuildIdleId = 0;
		};

		this._editor.cancelDrag();
		const oldViews = [...this._views.values()];
		this._clearViews(this._editMode);

		for (const view of oldViews) view.actor.destroy();

		const monitor = Main.layoutManager.primaryMonitor;
		if (monitor) {
			this._rebuiltMonitorWidth = monitor.width;
			this._rebuiltMonitorHeight = monitor.height;
		};
		this._layout.adaptToMonitor();

		for (const widget of this._layout.widgets) {
			this._createWidget(widget);
		};

		if (this._editMode) {
			this._editor.raiseOverlays();
			this._editor.restoreSelection();
		};
		this._syncPrimaryVisibility();
		this._secondaryMonitors?.queueSync();
		this.raiseLayers();
		this.syncWorkspaceSources();
		this._workspaceIntegration.queueSync();
	};

	recreateWidget(widget) {
		if (!this._layer || !widget) return;

		const oldView = this._views.get(widget.id);
		if (!oldView) {
			this.rebuild();
			return;
		};

		const wasSelected = this._editor.selectedWidgetId === widget.id;
		this._editor.removeViewControls(oldView);
		this._views.delete(widget.id);
		oldView.actor.destroy();

		this._createWidget(widget);
		this._secondaryMonitors?.queueSync();
		this.syncWorkspaceSources();
		this._workspaceIntegration.queueSync();

		if (this._editMode) {
			this._editor.raiseOverlays();
			if (wasSelected) {
				this._editor.selectWidget(widget.id);
			};
		};
	};

	createExternalWidget(layer, widget, {
		monitorIndex = Main.layoutManager.primaryIndex,
		allowBlur = true,
		interactive = true,
		editMode = false,
		isMirror = false,
	} = {}) {
		if (!layer || !widget) return null;
		const [width, height] = sizeForWidget(widget);
		const rawBaseTheme = this._theme.current();
		const baseTheme = !allowBlur && rawBaseTheme.blur
			? {
				...rawBaseTheme,
				blur: false,
				background: rawBaseTheme.dark ? '#242424' : '#ffffff',
			}
			: rawBaseTheme;
		const radius = effectiveBorderRadius(baseTheme.radius, width, height);
		const cornerPadding = cornerSafePadding(width, height, radius, baseTheme.stroke !== false);
		const isZeroPad = ZERO_PADDING_WIDGETS.has(widget.type);
		const theme = {
			...baseTheme,
			radius,
			cornerPadding,
			padding: isZeroPad ? null : cornerPadding,
			fonts: normalizeFonts(widget.fonts ?? baseTheme.fonts),
		};
		const surface = WIDGETS.get(widget.type)?.surface;
		const blurredSurface = theme.blur && surface?.blur !== false;
		const densityClass = densityStyleClass(widget.type, width, height);
		const actorParams = {
			style_class: `widget widget-${widget.type}${densityClass}`,
			reactive: interactive,
			can_focus: interactive,
			track_hover: interactive,
		};
		const style = this._theme.styleForWidget({...widget, width, height}, theme);
		actorParams.style = style;

		const actor = blurredSurface
			? new St.Widget({...actorParams, layout_manager: new Clutter.BinLayout(),
				style_class: `${actorParams.style_class} widget-blurred-surface`,
				style: `color: ${theme.text};`})
			: new St.BoxLayout({...actorParams, ...VERTICAL});
		layer.add_child(actor);
		actor.set_clip_to_allocation(true);
		actor.set_size(width, height);
		const strokeInset = theme.stroke !== false ? 1 : 0;
		const needsEdgeClip = Boolean(surface?.clipContent || widget.type === 'music');
		if (needsEdgeClip || (blurredSurface && strokeInset === 0)) {
			clipRounded(actor, theme.radius);
		};

		if (blurredSurface) {
			try {
				const blurredBackground = createBlurredSurface(actor, {
					monitorIndex,
					radius: theme.bms?.enabled ? theme.bms.radius : 18,
					brightness: theme.bms?.enabled ? theme.bms.brightness : 1,
					cornerRadius: Math.max(0, theme.radius - strokeInset),
					stroke: theme.stroke !== false,
					attachPipeline: theme.bms?.attachPipeline ?? null,
				});
				actor.add_child(blurredBackground);
				if (strokeInset > 0) {
					clipRounded(blurredBackground, theme.radius, strokeInset);
				};
			} catch (error) {
				warn('widget-background-blur', `Could not enable widget background blur: ${error.message}`);
			};
		};
		actor.set_position(widget.x, widget.y);

		const body = new St.Bin({
			style_class: blurredSurface ? `widget widget-body${densityClass}` : 'widget-body',
			x_expand: true,
			y_expand: true,
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.FILL,
			clip_to_allocation: surface?.clipContent ?? false,
			style: blurredSurface ? style : null,
		});
		actor.add_child(body);

		const view = {
			widget,
			actor,
			body,
			editBorder: null,
			removeButton: null,
			isMirror: Boolean(isMirror),
		};

		this._renderWidget(widget, body, theme, editMode, interactive);
		return view;
	};

	_createWidget(widget) {
		const view = this.createExternalWidget(this._layer, widget, {
			monitorIndex: Main.layoutManager.primaryIndex,
			allowBlur: true,
			interactive: true,
			editMode: this._editMode,
		});
		if (!view) return;
		this._views.set(widget.id, view);

		if (this._editMode) {
			this._editor.makeDraggable(view);
			this._editor.addControls(view);
		};
	};


	_renderWidget(widget, host, theme, editMode, interactive = true) {
		this._ensureStylesheet?.(widget.type);
		host.destroy_all_children();
		const renderToken = (host._renderToken ?? 0) + 1;
		host._renderToken = renderToken;
		if (!WIDGETS.has(widget.type)) {
			host.set_child(this._label('Unknown widget', 'widget-text'));
			return;
		};

		const loadedModule = getLoadedWidgetModule(widget.type);
		if (!loadedModule) {
			let cancelled = false;
			host.connectObject('destroy', () => { cancelled = true; }, host);
			loadWidgetModule(widget.type).then(mod => {
				if (cancelled || host._renderToken !== renderToken || (!host.get_stage() && !host.get_parent())) return;
				if (!this._layer && interactive) return;
				if (mod?.render) {
					this._renderWidget(widget, host, theme, editMode, interactive);
				};
			}).catch(error => {
				warn(`load-${widget.type}`, error.message);
			});
			return;
		};

		if (!loadedModule.render) {
			host.set_child(this._label('Unknown widget', 'widget-text'));
			return;
		};

		let body = new St.BoxLayout({...VERTICAL, x_expand: true, y_expand: true,
			x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL});
		host.set_child(body);
		body.connectObject('destroy', () => { body = null; }, body);
		host.connectObject('destroy', () => { body = null; }, body);
		loadedModule.render({
			body,
			actor: host.get_parent(),
			widget,
			theme,
			createLabel: this._label.bind(this),
			sizeForWidget,
			settings: this._layoutSettings,
			editMode,
			isPreview: !interactive,
			refresh: () => {
				const parent = body?.get_parent();
				if (!parent) return;

				this._renderWidget(widget, parent, theme, editMode, interactive);
			},
		});
		if (!interactive && body) {
			const disableInput = actor => {
				actor.reactive = false;
				actor.can_focus = false;
				for (const child of actor.get_children()) disableInput(child);
			};
			disableInput(body);
		};
	};

	_label(text, styleClass, style = null) {
		const params = {
			text,
			style_class: styleClass,
			x_expand: true,
			x_align: Clutter.ActorAlign.START,
		};

		if (style) {
			params.style = style;
		};

		const label = new St.Label(params);

		label.clutter_text.set_line_wrap(true);
		label.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
		label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);

		return label;
	};

	animateWidget(widget, animate) {
		const view = this._views.get(widget.id);

		if (!view) return;

		if (!animate) {
			view.actor.set_position(widget.x, widget.y);
			view.actor.set_size(widget.width, widget.height);
			this._editor.syncControls(widget);
			this._secondaryMonitors?.queueSync();
			return;
		};

		ease(view.actor, {
			x: widget.x,
			y: widget.y,
			width: widget.width,
			height: widget.height,
			duration: 130,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
		});

		this._editor.syncControls(widget, true);
		this._secondaryMonitors?.queueSync();
	};
};
