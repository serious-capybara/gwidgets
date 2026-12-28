import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {hasSetting} from '../compatibility.js';
import {WIDGETS, supportedWidgetSize} from './catalog.js';
import {
	buildRuntimeDisplaysJson,
	projectWidgetsForMonitor,
	resolveMonitorContexts,
	selectSecondaryMonitors,
} from './monitorContext.js';

const MODE_KEY = 'secondary-monitor-mode';
const TARGET_KEY = 'secondary-monitor-target';
const CONNECTORS_KEY = 'secondary-monitor-connectors';
const BLUR_KEY = 'secondary-monitor-blur';
const DISPLAYS_KEY = 'runtime-displays-json';

export class SecondaryMonitorManager {
	constructor(settings, layout, renderer) {
		this._settings = settings;
		this._layout = layout;
		this._renderer = renderer;
		this._entries = new Map();
		this._syncTimerId = 0;
		this._pendingForceRebuild = false;
	}

	destroy() {
		if (this._syncTimerId) {
			GLib.Source.remove(this._syncTimerId);
			this._syncTimerId = 0;
		}
		this._pendingForceRebuild = false;
		this._clearEntries();
		this._settings = null;
		this._layout = null;
		this._renderer = null;
	}

	getLayersMap() {
		const layers = new Map();
		for (const [monitorIndex, entry] of this._entries) {
			if (entry.host) layers.set(monitorIndex, entry.host);
		}
		return layers;
	}

	queueSync(delayMs = 100) {
		if (!this._settings || !this._layout || !this._renderer) return;
		this._pendingForceRebuild = true;
		if (this._syncTimerId) {
			GLib.Source.remove(this._syncTimerId);
			this._syncTimerId = 0;
		}
		this._syncTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(0, delayMs), () => {
			this._syncTimerId = 0;
			const forceRebuild = this._pendingForceRebuild;
			this._pendingForceRebuild = false;
			this.sync({forceRebuild});
			this._renderer?.raiseLayers?.();
			this._renderer?.syncWorkspaceSources?.();
			return GLib.SOURCE_REMOVE;
		});
	}

	sync({forceRebuild = false} = {}) {
		if (!this._settings || !this._layout || !this._renderer) return new Map();
		if (this._syncTimerId) {
			GLib.Source.remove(this._syncTimerId);
			this._syncTimerId = 0;
		}
		const shouldForce = forceRebuild || this._pendingForceRebuild;
		this._pendingForceRebuild = false;

		const monitorManager = global.backend?.get_monitor_manager?.() ?? Meta.MonitorManager?.get?.() ?? null;
		const contexts = resolveMonitorContexts(Main.layoutManager, monitorManager);
		this._publishRuntimeDisplays(contexts);

		const {mode, target, connectors, allowBlur} = this._readConfig();
		const targets = selectSecondaryMonitors(contexts, {mode, target, connectors});
		const backgroundGroup = Main.layoutManager._backgroundGroup;
		if (!backgroundGroup || mode === 'off' || targets.length === 0) {
			this._clearEntries();
			return this.getLayersMap();
		}

		const activeIndices = new Set(targets.map(t => t.index));
		for (const idx of [...this._entries.keys()]) {
			if (!activeIndices.has(idx)) this._destroyEntry(idx);
		}

		const primaryCtx = contexts.find(c => c.isPrimary) ?? null;
		const primaryLayer = this._renderer.layer;
		if (mode === 'clone') {
			if (!primaryLayer || !primaryCtx || primaryCtx.width <= 0 || primaryCtx.height <= 0) {
				this._clearEntries();
				return this.getLayersMap();
			}
			for (const ctx of targets) {
				this._syncCloneMonitor(ctx, primaryLayer, primaryCtx, backgroundGroup);
			}
		} else {
			for (const ctx of targets) {
				this._syncMirrorMonitor(ctx, primaryCtx, allowBlur, backgroundGroup, shouldForce);
			}
		}
		return this.getLayersMap();
	}

	_readConfig() {
		const rawMode = hasSetting(this._settings, MODE_KEY) ? this._settings.get_string(MODE_KEY) : 'off';
		const mode = rawMode === 'mirror' || rawMode === 'clone' ? rawMode : 'off';
		const rawTarget = hasSetting(this._settings, TARGET_KEY) ? this._settings.get_string(TARGET_KEY) : 'all';
		const target = rawTarget === 'selected' ? 'selected' : 'all';
		const connectors = hasSetting(this._settings, CONNECTORS_KEY) ? this._settings.get_strv(CONNECTORS_KEY) : [];
		const allowBlur = hasSetting(this._settings, BLUR_KEY) ? this._settings.get_boolean(BLUR_KEY) : false;
		return {mode, target, connectors, allowBlur};
	}

	_publishRuntimeDisplays(contexts) {
		if (!hasSetting(this._settings, DISPLAYS_KEY)) return;
		const nextPayload = buildRuntimeDisplaysJson(contexts);
		if (this._settings.get_string(DISPLAYS_KEY) !== nextPayload) {
			this._settings.set_string(DISPLAYS_KEY, nextPayload);
		}
	}

	_destroyEntry(monitorIndex) {
		const entry = this._entries.get(monitorIndex);
		if (!entry) return;
		this._entries.delete(monitorIndex);
		for (const view of entry.views.values()) view.actor?.destroy();
		entry.views.clear();
		entry.clone = null;
		entry.host?.destroy();
		entry.host = null;
	}

	_clearEntries() {
		for (const idx of [...this._entries.keys()]) this._destroyEntry(idx);
		this._entries.clear();
	}

	_bindEntryLifecycle(monitorIndex, entry) {
		entry.host.connectObject('destroy', () => {
			if (this._entries.get(monitorIndex) !== entry) return;
			this._entries.delete(monitorIndex);
			entry.views.clear();
			entry.clone = null;
			entry.host = null;
		}, entry.host);
	}

	_syncCloneMonitor(ctx, primaryLayer, primaryCtx, backgroundGroup) {
		const existing = this._entries.get(ctx.index);
		if (existing && existing.mode === 'clone' && existing.connector === ctx.connector &&
			existing.width === ctx.width && existing.height === ctx.height &&
			existing.primaryWidth === primaryCtx.width && existing.primaryHeight === primaryCtx.height &&
			existing.clone?.source === primaryLayer && existing.host?.get_parent() === backgroundGroup) {
			existing.host.set_position(ctx.x, ctx.y);
			return;
		}
		this._destroyEntry(ctx.index);

		const host = new St.Widget({
			style_class: 'widget-layer widget-layer-clone',
			x: ctx.x, y: ctx.y, width: ctx.width, height: ctx.height,
			reactive: false, clip_to_allocation: true, visible: true,
			layout_manager: new Clutter.FixedLayout(),
		});
		const clone = new Clutter.Clone({
			source: primaryLayer, reactive: false,
			width: primaryCtx.width, height: primaryCtx.height,
		});
		const scale = Math.min(ctx.width / primaryCtx.width, ctx.height / primaryCtx.height);
		const scaledW = Math.round(primaryCtx.width * scale);
		const scaledH = Math.round(primaryCtx.height * scale);
		clone.set_scale(scale, scale);
		clone.set_position(Math.round((ctx.width - scaledW) / 2), Math.round((ctx.height - scaledH) / 2));
		host.add_child(clone);
		backgroundGroup.add_child(host);

		const entry = {
			host, clone, mode: 'clone', connector: ctx.connector,
			width: ctx.width, height: ctx.height, panelHeight: ctx.panelHeight,
			primaryWidth: primaryCtx.width, primaryHeight: primaryCtx.height,
			allowBlur: false, views: new Map(),
		};
		this._entries.set(ctx.index, entry);
		this._bindEntryLifecycle(ctx.index, entry);
	}

	_syncMirrorMonitor(ctx, primaryCtx, allowBlur, backgroundGroup, forceRebuild) {
		let entry = this._entries.get(ctx.index);
		if (!forceRebuild && entry && entry.mode === 'mirror' && entry.connector === ctx.connector &&
			entry.width === ctx.width && entry.height === ctx.height &&
			entry.panelHeight === ctx.panelHeight && entry.allowBlur === allowBlur &&
			entry.host?.get_parent() === backgroundGroup) {
			entry.host.set_position(ctx.x, ctx.y);
			return;
		}

		// Reuse existing mirror container when geometry is unchanged so shared wallpaper caches stay warm.
		const canReuseHost = entry && entry.mode === 'mirror' && entry.connector === ctx.connector &&
			entry.width === ctx.width && entry.height === ctx.height &&
			entry.host?.get_parent() === backgroundGroup;
		if (canReuseHost) {
			for (const view of entry.views.values()) view.actor?.destroy();
			entry.views.clear();
			entry.host.set_position(ctx.x, ctx.y);
			entry.panelHeight = ctx.panelHeight;
			entry.primaryWidth = primaryCtx?.width ?? 0;
			entry.primaryHeight = primaryCtx?.height ?? 0;
			entry.allowBlur = allowBlur;
		} else {
			this._destroyEntry(ctx.index);
			const host = new St.Widget({
				style_class: 'widget-layer widget-layer-secondary',
				x: ctx.x, y: ctx.y, width: ctx.width, height: ctx.height,
				reactive: false, x_expand: true, y_expand: true,
			});
			backgroundGroup.add_child(host);
			entry = {
				host, clone: null, mode: 'mirror', connector: ctx.connector,
				width: ctx.width, height: ctx.height, panelHeight: ctx.panelHeight,
				primaryWidth: primaryCtx?.width ?? 0, primaryHeight: primaryCtx?.height ?? 0,
				allowBlur, views: new Map(),
			};
			this._entries.set(ctx.index, entry);
			this._bindEntryLifecycle(ctx.index, entry);
		}

		const projected = projectWidgetsForMonitor(
			this._layout.widgets, ctx, this._layout.widgetGap, this._layout.edgeMargin,
			w => supportedWidgetSize(w.size, WIDGETS.get(w.type)),
		);
		for (const widget of projected) {
			const view = this._renderer.createExternalWidget(entry.host, widget, {
				monitorIndex: ctx.index, allowBlur, isMirror: true, interactive: true, editMode: false,
			});
			if (view) entry.views.set(widget.id, view);
		}
	}
}
