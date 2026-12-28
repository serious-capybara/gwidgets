import {projectWidgetsForBounds} from './layoutProjection.js';
import {
	DEFAULT_ZOOM, MIN_WIDGET_DIMENSION, clampZoom,
	computeWidgetDimensions, normalizeFonts, normalizeRatio,
} from '../utils/widgetSize.js';

function clampValue(value, min, max) {
	return Math.max(min, Math.min(max, value));
}

function rectsOverlap(a, b, gap = 0) {
	return a.x < b.x + b.width + gap && a.x + a.width + gap > b.x &&
		a.y < b.y + b.height + gap && a.y + a.height + gap > b.y;
}

function clonePlain(value) {
	if (Array.isArray(value)) return value.map(clonePlain);
	if (!value || typeof value !== 'object') return value;
	const copy = {};
	for (const [k, v] of Object.entries(value)) copy[k] = clonePlain(v);
	return copy;
}

function cloneWidget(widget) {
	const positions = {};
	for (const [key, pos] of Object.entries(widget.positions ?? {})) {
		if (pos && typeof pos === 'object') positions[key] = {x: pos.x, y: pos.y};
	}
	return {
		id: widget.id, type: widget.type, size: widget.size, zoom: widget.zoom,
		fonts: normalizeFonts(widget.fonts),
		data: widget.data && typeof widget.data === 'object' ? clonePlain(widget.data) : {},
		positions,
		anchor: widget.anchor && typeof widget.anchor === 'object' ? {...widget.anchor} : undefined,
		x: widget.x, y: widget.y, width: widget.width, height: widget.height,
		customFit: Boolean(widget.customFit),
	};
}

/** Resolve active monitor descriptors and panel offsets from GNOME Shell managers. */
export function resolveMonitorContexts(layoutManager, monitorManager = null) {
	const monitors = layoutManager?.monitors ?? [];
	const primaryIndex = Number.isInteger(layoutManager?.primaryIndex) ? layoutManager.primaryIndex : 0;
	const logicalMap = new Map();
	try {
		for (const lm of monitorManager?.get_logical_monitors?.() ?? []) {
			const num = lm?.get_number?.();
			const metaMon = lm?.get_monitors?.()?.[0];
			if (!Number.isInteger(num) || !metaMon) continue;
			logicalMap.set(num, {
				connector: metaMon.get_connector?.() || '',
				displayName: metaMon.get_display_name?.() || '',
				isVirtual: Boolean(metaMon.is_virtual?.()),
				isBuiltin: Boolean(metaMon.is_builtin?.()),
			});
		}
	} catch {
		// Ignore monitorManager quirks in tests or headless sessions.
	}

	const contexts = [];
	for (let i = 0; i < monitors.length; i++) {
		const mon = monitors[i];
		if (!mon) continue;
		const meta = logicalMap.get(i);
		const x = Number.isFinite(mon.x) ? mon.x : 0;
		const y = Number.isFinite(mon.y) ? mon.y : 0;
		const workArea = layoutManager?.getWorkAreaForMonitor?.(i) ?? null;
		const connector = meta?.connector || `display-${i}`;
		contexts.push({
			index: i, isPrimary: i === primaryIndex, connector,
			displayName: meta?.displayName || connector,
			isVirtual: Boolean(meta?.isVirtual), isBuiltin: Boolean(meta?.isBuiltin),
			x, y,
			width: Math.max(0, Math.round(mon.width ?? 0)),
			height: Math.max(0, Math.round(mon.height ?? 0)),
			panelHeight: workArea && Number.isFinite(workArea.y) ? Math.max(0, workArea.y - y) : 0,
		});
	}
	return contexts;
}

/** Normalize monitor display mode to all, built-in, or external. */
export function normalizeMonitorDisplayMode(mode) {
	return mode === 'built-in' || mode === 'external' ? mode : 'all';
}

/** Resolve the built-in monitor connector from explicit config or detected monitor flags. */
export function resolveBuiltinConnector(contexts, configuredBuiltin = 'auto') {
	const configured = typeof configuredBuiltin === 'string' ? configuredBuiltin.trim() : '';
	if (configured && configured !== 'auto') {
		const matched = (contexts ?? []).find(c => c?.connector === configured);
		return matched ? matched.connector : configured;
	}
	const list = (contexts ?? []).filter(Boolean);
	return list.find(c => c.isBuiltin && c.connector)?.connector ??
		list.find(c => c.isPrimary && c.connector)?.connector ??
		list.find(c => c.connector)?.connector ??
		null;
}

/** Return whether a monitor context should show widgets under the active display mode. */
export function isMonitorEnabledForMode(ctx, contexts, config = {}) {
	if (!ctx || !(ctx.width > 0) || !(ctx.height > 0)) return false;
	const mode = normalizeMonitorDisplayMode(config?.mode);
	if (mode === 'all') return true;
	const builtin = resolveBuiltinConnector(contexts, config?.builtinConnector ?? 'auto');
	const isBuiltIn = Boolean(builtin && ctx.connector === builtin) || (!builtin && Boolean(ctx.isBuiltin));
	return mode === 'built-in' ? isBuiltIn : !isBuiltIn;
}

/** Return secondary monitor contexts matching the configured monitor display mode. */
export function selectSecondaryMonitors(contexts, config = {}) {
	const list = contexts ?? [];
	return list.filter(c => c && !c.isPrimary && isMonitorEnabledForMode(c, list, config));
}

/** Serialize display contexts into the JSON payload stored for preferences. */
export function buildRuntimeDisplaysJson(contexts) {
	return JSON.stringify((contexts ?? []).map(({index, connector, displayName, width, height, isPrimary, isVirtual, isBuiltin}) => ({
		index, connector, displayName: displayName || connector,
		width, height, isPrimary: Boolean(isPrimary),
		isVirtual: Boolean(isVirtual), isBuiltin: Boolean(isBuiltin),
	})));
}

/** Build bounds compatible with computeWidgetDimensions and projectWidgetsForBounds. */
export function monitorBoundsForContext(ctx, edgeMargin = 20) {
	return {monitorWidth: ctx.width, monitorHeight: ctx.height, panelHeight: ctx.panelHeight ?? 0, gap: edgeMargin};
}

function findOpenSlot(widget, settled, minX, maxX, minY, maxY, gap) {
	const xs = new Set([minX, maxX, widget.x]);
	const ys = new Set([minY, maxY, widget.y]);
	for (const o of settled) {
		for (const x of [o.x, o.x + o.width + gap, o.x - widget.width - gap]) xs.add(Math.round(clampValue(x, minX, maxX)));
		for (const y of [o.y, o.y + o.height + gap, o.y - widget.height - gap]) ys.add(Math.round(clampValue(y, minY, maxY)));
	}
	const stepX = Math.max(20, Math.ceil((maxX - minX) / 32));
	const stepY = Math.max(20, Math.ceil((maxY - minY) / 24));
	for (let x = minX; x <= maxX; x += stepX) xs.add(Math.round(x));
	for (let y = minY; y <= maxY; y += stepY) ys.add(Math.round(y));

	const candidates = [];
	for (const x of xs) {
		for (const y of ys) candidates.push({x, y, d: Math.abs(x - widget.x) + Math.abs(y - widget.y)});
	}
	candidates.sort((a, b) => a.d - b.d || a.y - b.y || a.x - b.x);
	return candidates.find(c => !settled.some(o => rectsOverlap({x: c.x, y: c.y, width: widget.width, height: widget.height}, o, gap))) ?? null;
}

/** Project and de-overlap primary widgets for a secondary monitor without mutating inputs. */
export function projectWidgetsForMonitor(widgets, ctx, widgetGap, edgeMargin, supportedSizeFn = null) {
	if (!Array.isArray(widgets) || widgets.length === 0 || !ctx || ctx.width <= 0 || ctx.height <= 0) return [];
	const margin = Math.max(0, Number.isFinite(edgeMargin) ? edgeMargin : 20);
	const gap = Math.max(0, Number.isFinite(widgetGap) ? widgetGap : 20);
	const cloned = widgets.map(cloneWidget);
	const bounds = monitorBoundsForContext(ctx, margin);
	const maxWidth = Math.max(MIN_WIDGET_DIMENSION, bounds.monitorWidth - margin * 2);
	const maxHeight = Math.max(MIN_WIDGET_DIMENSION, bounds.monitorHeight - bounds.panelHeight - margin * 2);

	const {restored, projected} = projectWidgetsForBounds(cloned, bounds, gap, (w, b) => {
		const rawSize = typeof supportedSizeFn === 'function' ? supportedSizeFn(w) : w.size;
		const size = normalizeRatio(rawSize, '1:1');
		const zoom = clampZoom(w.zoom, DEFAULT_ZOOM);
		w.size = size;
		w.zoom = zoom;
		if (w.customFit && Number.isFinite(w.width) && Number.isFinite(w.height) &&
			w.anchor?.monitorWidth === b.monitorWidth && w.anchor?.monitorHeight === b.monitorHeight) {
			return [
				Math.round(clampValue(w.width, MIN_WIDGET_DIMENSION, maxWidth)),
				Math.round(clampValue(w.height, MIN_WIDGET_DIMENSION, maxHeight)),
			];
		}
		w.customFit = false;
		return computeWidgetDimensions(size, zoom, b);
	});

	const byTopRight = (a, b) => (a.y - b.y) || (b.x - a.x);
	const ordered = [...[...restored].sort(byTopRight), ...[...projected].sort(byTopRight)];
	const minX = margin;
	const minY = bounds.panelHeight + margin;
	const settled = [];
	for (const w of ordered) {
		const maxX = Math.max(minX, bounds.monitorWidth - margin - w.width);
		const maxY = Math.max(minY, bounds.monitorHeight - margin - w.height);
		w.x = Math.round(clampValue(w.x, minX, maxX));
		w.y = Math.round(clampValue(w.y, minY, maxY));
		if (!settled.some(other => rectsOverlap(w, other, gap))) {
			settled.push(w);
			continue;
		}
		// Shift colliding widgets into the nearest open slot, or skip if the monitor has no space left.
		const slot = findOpenSlot(w, settled, minX, maxX, minY, maxY, gap);
		if (slot) {
			w.x = slot.x;
			w.y = slot.y;
			settled.push(w);
		}
	}
	return settled;
}
