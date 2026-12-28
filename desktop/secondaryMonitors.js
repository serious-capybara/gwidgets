import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {hasSetting} from '../compatibility.js';
import {WIDGETS, supportedWidgetSize} from './catalog.js';
import {
	buildRuntimeDisplaysJson,
	isMonitorEnabledForMode,
	normalizeMonitorDisplayMode,
	projectWidgetsForMonitor,
	resolveMonitorContexts,
	selectSecondaryMonitors,
} from './monitorContext.js';

const MODE_KEY = 'monitor-display-mode';
const BUILTIN_CONNECTOR_KEY = 'builtin-monitor-connector';
const DISPLAYS_KEY = 'runtime-displays-json';

export class SecondaryMonitorManager {
	constructor(settings, layout, renderer) {
		this._settings = settings;
		this._layout = layout;
		this._renderer = renderer;
		this._entries = new Map();
		this._syncTimerId = 0;
		this._pendingForceRebuild = false;
		this._primaryEnabled = true;
	}

	destroy() {
		if (this._syncTimerId) {
			GLib.Source.remove(this._syncTimerId);
			this._syncTimerId = 0;
		}
		this._pendingForceRebuild = false;
		this._primaryEnabled = true;
		this._clearEntries();
		this._settings = null;
		this._layout = null;
		this._renderer = null;
	}

	isPrimaryEnabled() {
		return this._primaryEnabled;
	}

	syncPrimaryState() {
		if (!this._settings || !this._layout) return true;
		const monitorManager = global.backend?.get_monitor_manager?.() ?? Meta.MonitorManager?.get?.() ?? null;
		const contexts = resolveMonitorContexts(Main.layoutManager, monitorManager);
		this._publishRuntimeDisplays(contexts);
		const config = this._readConfig();
		const primaryCtx = contexts.find(c => c.isPrimary) ?? null;
		this._primaryEnabled = primaryCtx
			? isMonitorEnabledForMode(primaryCtx, contexts, config)
			: true;
		return this._primaryEnabled;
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
			if (typeof this._renderer?.syncSecondaryMonitors === 'function') {
				this._renderer.syncSecondaryMonitors(forceRebuild);
			} else {
				this.sync({forceRebuild});
				this._renderer?.raiseLayers?.();
				this._renderer?.syncWorkspaceSources?.();
			}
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

		const config = this._readConfig();
		const primaryCtx = contexts.find(c => c.isPrimary) ?? null;
		this._primaryEnabled = primaryCtx
			? isMonitorEnabledForMode(primaryCtx, contexts, config)
			: true;

		const targets = selectSecondaryMonitors(contexts, config);
		const backgroundGroup = Main.layoutManager._backgroundGroup;
		if (!backgroundGroup || targets.length === 0) {
			this._clearEntries();
			return this.getLayersMap();
		}

		const activeIndices = new Set(targets.map(t => t.index));
		for (const idx of [...this._entries.keys()]) {
			if (!activeIndices.has(idx)) this._destroyEntry(idx);
		}

		for (const ctx of targets) {
			this._syncMirrorMonitor(ctx, primaryCtx, backgroundGroup, shouldForce);
		}
		return this.getLayersMap();
	}

	_readConfig() {
		const rawMode = hasSetting(this._settings, MODE_KEY) ? this._settings.get_string(MODE_KEY) : 'all';
		const mode = normalizeMonitorDisplayMode(rawMode);
		const rawBuiltin = hasSetting(this._settings, BUILTIN_CONNECTOR_KEY)
			? this._settings.get_string(BUILTIN_CONNECTOR_KEY)
			: 'auto';
		const builtinConnector = typeof rawBuiltin === 'string' && rawBuiltin.trim()
			? rawBuiltin.trim()
			: 'auto';
		return {mode, builtinConnector};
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
			entry.host = null;
		}, entry.host);
	}

	_syncMirrorMonitor(ctx, primaryCtx, backgroundGroup, forceRebuild) {
		let entry = this._entries.get(ctx.index);
		if (!forceRebuild && entry && entry.connector === ctx.connector &&
			entry.width === ctx.width && entry.height === ctx.height &&
			entry.panelHeight === ctx.panelHeight &&
			entry.host?.get_parent() === backgroundGroup) {
			entry.host.set_position(ctx.x, ctx.y);
			return;
		}

		// Reuse existing mirror container when geometry is unchanged so shared wallpaper caches stay warm.
		const canReuseHost = entry && entry.connector === ctx.connector &&
			entry.width === ctx.width && entry.height === ctx.height &&
			entry.host?.get_parent() === backgroundGroup;
		if (canReuseHost) {
			for (const view of entry.views.values()) view.actor?.destroy();
			entry.views.clear();
			entry.host.set_position(ctx.x, ctx.y);
			entry.panelHeight = ctx.panelHeight;
			entry.primaryWidth = primaryCtx?.width ?? 0;
			entry.primaryHeight = primaryCtx?.height ?? 0;
		} else {
			this._destroyEntry(ctx.index);
			const host = new St.Widget({
				style_class: 'widget-layer widget-layer-secondary',
				x: ctx.x, y: ctx.y, width: ctx.width, height: ctx.height,
				reactive: false, x_expand: true, y_expand: true,
			});
			backgroundGroup.add_child(host);
			entry = {
				host, connector: ctx.connector,
				width: ctx.width, height: ctx.height, panelHeight: ctx.panelHeight,
				primaryWidth: primaryCtx?.width ?? 0, primaryHeight: primaryCtx?.height ?? 0,
				views: new Map(),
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
				monitorIndex: ctx.index, allowBlur: true, isMirror: true, interactive: true, editMode: false,
			});
			if (view) entry.views.set(widget.id, view);
		}
	}
}
