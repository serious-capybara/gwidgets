import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
	DEFAULT_WIDGETS,
	DEFAULT_ZOOM,
	GRID_SIZE,
	WIDGETS,
	WIDGET_GAP,
	allowsMultipleWidgets,
	supportedWidgetSize,
} from './catalog.js';
import {
	clampZoom,
	computeWidgetDimensions,
	exactZoomForHeight,
	normalizeFonts,
	normalizeRatio,
	normalizeZoom,
} from '../utils/widgetSize.js';
import {
	compensateResizeBox,
	detectEdgePins,
	findAdjacentSpanMatch,
	snapPositionToNeighbors,
} from './layoutSnap.js';
import {
	monitorProfileKey,
	normalizeAnchor,
	normalizePositions,
	projectWidgetsForBounds,
	recordWidgetProfile,
} from './layoutProjection.js';

const LAYOUT_KEY = 'layout-json';
export const WIDGET_GAP_KEY = 'layout-widget-gap';
export const EDGE_MARGIN_KEY = 'layout-edge-margin';

export function clamp(value, min, max) {
	return Math.max(min, Math.min(max, value));
};

export function snap(value) {
	return Math.round(value / GRID_SIZE) * GRID_SIZE;
};

export function snapCoordinate(value, minVal, maxVal, step = GRID_SIZE) {
	if (maxVal <= minVal) return minVal;
	const grid = Math.max(1, step);
	if (value >= maxVal - grid / 2) return maxVal;
	return clamp(minVal + Math.round((value - minVal) / grid) * grid, minVal, maxVal);
};

export function snapStepForGap(gap) {
	if (gap >= GRID_SIZE) return GRID_SIZE;
	return gap > 0 && gap % 2 !== 0 ? 1 : 2;
};

export function widgetGapFromSettings(settings) {
	if (!settings?.settings_schema?.has_key(WIDGET_GAP_KEY)) return WIDGET_GAP;
	return clamp(settings.get_int(WIDGET_GAP_KEY), 0, 80);
};

export function edgeMarginFromSettings(settings) {
	if (!settings?.settings_schema?.has_key(EDGE_MARGIN_KEY)) return WIDGET_GAP;
	return clamp(settings.get_int(EDGE_MARGIN_KEY), 0, 120);
};

export function firstDesktopGridRow(edgeMargin = WIDGET_GAP) {
	return (Main.panel?.height ?? 0) + edgeMargin;
};

export function monitorBounds(edgeMargin = WIDGET_GAP) {
	const monitor = Main.layoutManager.primaryMonitor ?? Main.layoutManager.monitors?.[0];
	return {
		monitorWidth: monitor?.width ?? 1920,
		monitorHeight: monitor?.height ?? 1080,
		panelHeight: Main.panel?.height ?? 32,
		gap: edgeMargin,
	};
};

function defaultWidgetPositions(dimensionsMap, bounds, widgetGap = WIDGET_GAP, edgeMargin = WIDGET_GAP) {
	const monitorW = bounds.monitorWidth;
	const topY = firstDesktopGridRow(edgeMargin);
	const photosDims = dimensionsMap.get('photos') ?? [288, 216];
	const calendarDims = dimensionsMap.get('calendar') ?? [216, 216];
	const weatherDims = dimensionsMap.get('weather') ?? [216, 216];
	const batteryDims = dimensionsMap.get('battery') ?? [480, 216];
	const clockDims = dimensionsMap.get('clock') ?? [216, 216];

	const photosX = snapCoordinate(monitorW - photosDims[0] - edgeMargin, edgeMargin, Math.max(edgeMargin, monitorW - photosDims[0] - edgeMargin));
	const calendarX = Math.max(edgeMargin, photosX - calendarDims[0] - widgetGap);
	const weatherX = Math.max(edgeMargin, calendarX - weatherDims[0] - widgetGap);
	const topRowBottom = Math.max(photosDims[1], calendarDims[1], weatherDims[1]);
	const bottomY = topY + topRowBottom + widgetGap;
	const batteryX = snapCoordinate(monitorW - batteryDims[0] - edgeMargin, edgeMargin, Math.max(edgeMargin, monitorW - batteryDims[0] - edgeMargin));
	const clockX = Math.max(edgeMargin, batteryX - clockDims[0] - widgetGap);

	return {
		weather: {x: weatherX, y: topY},
		calendar: {x: calendarX, y: topY},
		photos: {x: photosX, y: topY},
		clock: {x: clockX, y: bottomY},
		battery: {x: batteryX, y: bottomY},
	};
};

export function cloneDefaultWidgets(widgetGap = WIDGET_GAP, edgeMargin = WIDGET_GAP) {
	const bounds = monitorBounds(edgeMargin);
	const hasMonitor = Boolean(Main.layoutManager.primaryMonitor);
	const profileKey = monitorProfileKey(bounds);
	const dimensionsMap = new Map();
	for (const widget of DEFAULT_WIDGETS) {
		dimensionsMap.set(
			widget.type,
			computeWidgetDimensions(widget.size, widget.zoom ?? DEFAULT_ZOOM, bounds)
		);
	}
	const positions = defaultWidgetPositions(dimensionsMap, bounds, widgetGap, edgeMargin);

	return DEFAULT_WIDGETS.map(widget => {
		const [width, height] = dimensionsMap.get(widget.type) ?? [216, 216];
		const x = positions?.[widget.type]?.x ?? edgeMargin;
		const y = positions?.[widget.type]?.y ?? firstDesktopGridRow(edgeMargin);
		return {
			id: widget.id,
			type: widget.type,
			size: normalizeRatio(widget.size, '1:1'),
			zoom: DEFAULT_ZOOM,
			fonts: normalizeFonts(null),
			width,
			height,
			x,
			y,
			positions: hasMonitor ? {[profileKey]: {x, y}} : {},
			anchor: {
				x,
				y,
				width,
				height,
				monitorWidth: bounds.monitorWidth,
				monitorHeight: bounds.monitorHeight,
				panelHeight: bounds.panelHeight,
				margin: edgeMargin,
			},
			data: {},
		};
	});
};

export function sizeForWidget(widget, edgeMargin = WIDGET_GAP) {
	if (Number.isFinite(widget.width) && Number.isFinite(widget.height) &&
		widget.width > 0 && widget.height > 0) {
		return [widget.width, widget.height];
	}
	return computeWidgetDimensions(
		widget.size ?? '1:1',
		widget.zoom ?? DEFAULT_ZOOM,
		monitorBounds(edgeMargin)
	);
};

export function rectForWidget(widget, edgeMargin = WIDGET_GAP) {
	const [width, height] = sizeForWidget(widget, edgeMargin);

	return {
		x: widget.x,
		y: widget.y,
		width,
		height,
	};
};

export function rectsOverlap(a, b, gap = WIDGET_GAP) {
	return a.x < b.x + b.width + gap &&
		a.x + a.width + gap > b.x &&
		a.y < b.y + b.height + gap &&
		a.y + a.height + gap > b.y;
};

export class DesktopLayout {
	constructor(settings) {
		this._settings = settings;
		this.widgets = [];
		this._saving = false;
		this._appliedGap = WIDGET_GAP;
		this._appliedMargin = WIDGET_GAP;
		this._adaptedSignature = null;
	};

	get isSaving() {
		return this._saving;
	};

	get widgetGap() {
		return widgetGapFromSettings(this._settings);
	};

	get edgeMargin() {
		return edgeMarginFromSettings(this._settings);
	};

	enable() {
		if (!this._settings.get_boolean('style-surface-default-migrated')) {
			this._settings.set_boolean('style-background-blur', false);
			this._settings.set_boolean('style-surface-default-migrated', true);
		};
		const serialized = this._settings.get_string(LAYOUT_KEY);
		this._appliedGap = this.widgetGap;
		this._appliedMargin = this.edgeMargin;
		this.widgets = this._loadWidgets(serialized);
		if (!serialized) {
			this.save();
		} else {
			this.adaptToMonitor();
			if (this.fitInitialFlushEdges()) {
				this.save();
			};
		};
	};

	destroy() {
		this.widgets = [];
		this._adaptedSignature = null;
		this._settings = null;
	};

	reload() {
		this._appliedGap = this.widgetGap;
		this._appliedMargin = this.edgeMargin;
		this._adaptedSignature = null;
		this.widgets = this._loadWidgets();
		this.adaptToMonitor();
	};

	reset() {
		this._appliedGap = this.widgetGap;
		this._appliedMargin = this.edgeMargin;
		this._adaptedSignature = null;
		this.widgets = cloneDefaultWidgets(this._appliedGap, this._appliedMargin);
		this.save();
	};

	remove(id) {
		this.widgets = this.widgets.filter(widget => widget.id !== id);
		this._adaptedSignature = null;
		this.save({commitProfile: false});
	};

	_parseWidgets(serialized) {
		const parsed = JSON.parse(serialized);
		if (!Array.isArray(parsed.widgets)) {
			return cloneDefaultWidgets(this.widgetGap, this.edgeMargin);
		};

		const margin = this.edgeMargin;
		const bounds = monitorBounds(margin);
		const hasMonitor = Boolean(Main.layoutManager.primaryMonitor);
		const profileKey = monitorProfileKey(bounds);
		const minY = firstDesktopGridRow(margin);
		const seenSingleTypes = new Set();

		return parsed.widgets
			.filter(widget => widget.id && widget.type)
			.filter(widget => WIDGETS.has(widget.type))
			.filter(widget => {
				const type = String(widget.type);
				if (allowsMultipleWidgets(type)) return true;
				if (seenSingleTypes.has(type)) return false;
				seenSingleTypes.add(type);
				return true;
			})
			.map(widget => {
				const widgetModule = WIDGETS.get(widget.type);
				const size = supportedWidgetSize(widget.size, widgetModule);
				const zoom = clampZoom(widget.zoom, DEFAULT_ZOOM);
				const [width, height] = computeWidgetDimensions(size, zoom, bounds);
				const x = Number.isFinite(widget.x) ? widget.x : margin;
				const y = Number.isFinite(widget.y) ? widget.y : minY;
				const positions = normalizePositions(widget.positions);
				const savedWidth = Number.isFinite(widget.width) && widget.width > 0 ? widget.width : width;
				const savedHeight = Number.isFinite(widget.height) && widget.height > 0 ? widget.height : height;
				const fitsCurrent = x >= margin &&
					x + savedWidth <= bounds.monitorWidth - margin &&
					y >= minY &&
					y + savedHeight <= bounds.monitorHeight - margin;

				if (hasMonitor && Object.keys(positions).length === 0 && fitsCurrent) {
					positions[profileKey] = {x, y};
				};

				const scaleGuess = savedHeight > 0 && height > 0 && Math.abs(savedHeight - height) > 2
					? savedHeight / height
					: 1;
				const anchor = normalizeAnchor(widget.anchor, {
					x,
					y,
					width: savedWidth,
					height: savedHeight,
					monitorWidth: fitsCurrent ? bounds.monitorWidth : Math.max(x + savedWidth + margin, Math.round(bounds.monitorWidth * scaleGuess)),
					monitorHeight: fitsCurrent ? bounds.monitorHeight : Math.max(y + savedHeight + margin, Math.round(bounds.monitorHeight * scaleGuess)),
					panelHeight: bounds.panelHeight,
					margin,
				});

				const fitsCustom = Boolean(widget.customFit) && fitsCurrent;
				const finalWidth = fitsCustom ? savedWidth : width;
				const finalHeight = fitsCustom ? savedHeight : height;

				return {
					id: String(widget.id),
					type: String(widget.type),
					size,
					zoom,
					fonts: normalizeFonts(widget.fonts),
					width: finalWidth,
					height: finalHeight,
					customFit: Boolean(widget.customFit),
					x,
					y,
					positions,
					anchor,
					data: widget.data && typeof widget.data === 'object' ? widget.data : {},
				};
			});
	};

	_loadWidgets(serialized = this._settings.get_string(LAYOUT_KEY)) {
		try {
			return serialized ? this._parseWidgets(serialized) : cloneDefaultWidgets(this.widgetGap, this.edgeMargin);
		} catch {
			return cloneDefaultWidgets(this.widgetGap, this.edgeMargin);
		}
	};

	commitWidgetProfile(widget) {
		if (!widget || !Main.layoutManager.primaryMonitor) return;
		recordWidgetProfile(widget, monitorBounds(this.edgeMargin));
	};

	commitWidgetPosition(widget) {
		if (!widget) return;
		this.commitWidgetProfile(widget);
		this.save({commitProfile: false});
	};

	save({commitProfile = true} = {}) {
		if (commitProfile && Main.layoutManager.primaryMonitor) {
			const bounds = monitorBounds(this.edgeMargin);
			for (const widget of this.widgets) {
				recordWidgetProfile(widget, bounds);
			};
		};
		this._adaptedSignature = null;
		this._saving = true;
		try {
			this._settings.set_string(LAYOUT_KEY, JSON.stringify({widgets: this.widgets}));
		} finally {
			this._saving = false;
		};
	};

	canAdd(type) {
		if (!WIDGETS.has(type)) return false;
		return allowsMultipleWidgets(type) || !this.widgets.some(widget => widget.type === type);
	};

	add(type, requestedSize = null, dropPoint = null) {
		const widgetModule = WIDGETS.get(type);

		if (!widgetModule || !this.canAdd(type)) return null;

		const margin = this.edgeMargin;
		const bounds = monitorBounds(margin);
		const index = this.widgets.length;
		const size = supportedWidgetSize(requestedSize ?? widgetModule.defaultSize, widgetModule);
		const zoom = DEFAULT_ZOOM;
		const [width, height] = computeWidgetDimensions(size, zoom, bounds);

		const widget = {
			id: `${type}-${GLib.uuid_string_random()}`,
			type,
			size,
			zoom,
			fonts: normalizeFonts(null),
			width,
			height,
			x: snapCoordinate(margin + (index % 4) * 240, margin, Math.max(margin, bounds.monitorWidth - width - margin)),
			y: snapCoordinate(firstDesktopGridRow(margin) + Math.floor(index / 4) * 250, firstDesktopGridRow(margin), Math.max(firstDesktopGridRow(margin), bounds.monitorHeight - height - margin)),
			data: {},
		};

		if (dropPoint) {
			const monitor = Main.layoutManager.primaryMonitor;
			const localX = dropPoint.x - (monitor?.x ?? 0) - width / 2;
			const localY = dropPoint.y - (monitor?.y ?? 0) - height / 2;
			const minY = firstDesktopGridRow(margin);
			widget.x = snapCoordinate(localX, margin, Math.max(margin, (monitor?.width ?? width) - width - margin));
			widget.y = snapCoordinate(localY, minY, Math.max(minY, (monitor?.height ?? height) - height - margin));
		} else {
			const position = this.findOpenPosition(widget, this.widgets);
			widget.x = position.x;
			widget.y = position.y;
		};
		this.widgets.push(widget);
		this.fitAdjacentEdges(widget);
		this.commitWidgetPosition(widget);
		return widget;
	};

	fitAdjacentEdges(widget, options = {}) {
		const monitor = Main.layoutManager.primaryMonitor ?? Main.layoutManager.monitors?.[0];
		if (!widget || !monitor) return false;

		const margin = this.edgeMargin;
		const gap = this.widgetGap;
		const minY = firstDesktopGridRow(margin);
		const safeBounds = {
			minX: margin,
			maxRight: Math.max(margin, monitor.width - margin),
			minY,
			maxBottom: Math.max(minY, monitor.height - margin),
		};
		const rect = rectForWidget(widget, margin);
		const others = [];
		for (const other of this.widgets) {
			if (other !== widget) {
				others.push(rectForWidget(other, margin));
			};
		};
		const matched = findAdjacentSpanMatch({
			rect,
			others,
			bounds: safeBounds,
			gap,
			gridSize: GRID_SIZE,
			...options,
		});
		if (!matched) return false;

		widget.x = matched.x;
		widget.y = matched.y;
		widget.width = matched.width;
		widget.height = matched.height;
		widget.customFit = true;
		return true;
	};

	fitInitialFlushEdges() {
		let changed = false;
		for (const widget of this.widgets) {
			if (widget.customFit) continue;
			if (this.fitAdjacentEdges(widget, {
				requireFlushOppositeEdge: true,
				multiRowOnlyForWidth: true,
				multiColumnOnlyForHeight: true,
			})) {
				changed = true;
			};
		};
		return changed;
	};

	previewDimensionsFor(widget, zoom, requestedSize = null) {
		const margin = this.edgeMargin;
		const gap = this.widgetGap;
		const bounds = monitorBounds(margin);
		const widgetModule = WIDGETS.get(widget.type);
		const size = supportedWidgetSize(requestedSize ?? widget.size, widgetModule);
		const normZoom = clampZoom(zoom, widget.zoom ?? DEFAULT_ZOOM);
		const [rawW, rawH] = computeWidgetDimensions(size, normZoom, bounds);
		const minY = firstDesktopGridRow(margin);
		const boundRect = {
			minX: margin,
			maxRight: Math.max(margin + rawW, bounds.monitorWidth - margin),
			minY,
			maxBottom: Math.max(minY + rawH, bounds.monitorHeight - margin),
		};
		const safeBounds = {
			minX: margin,
			maxRight: Math.max(margin, bounds.monitorWidth - margin),
			minY,
			maxBottom: Math.max(minY, bounds.monitorHeight - margin),
		};
		const origRect = rectForWidget(widget, margin);
		const others = [];
		for (const other of this.widgets) {
			if (other !== widget) {
				others.push(rectForWidget(other, margin));
			};
		};

		const fit = compensateResizeBox({
			origRect,
			targetW: rawW,
			targetH: rawH,
			ratioKey: size,
			others,
			bounds: safeBounds,
			gap,
			allowShift: true,
		});
		if (fit) {
			const edgeFitted = findAdjacentSpanMatch({
				rect: {x: fit.x, y: fit.y, width: fit.width, height: fit.height},
				others,
				bounds: safeBounds,
				gap,
				gridSize: GRID_SIZE,
				allowWidthMatch: true,
				allowHeightMatch: true,
				multiColumnOnlyForHeight: requestedSize === null,
			});
			const finalRect = edgeFitted ?? fit;
			const isCustomFit = Boolean(edgeFitted);
			const effectiveZoom = isCustomFit
				? normZoom
				: (fit.height === rawH && fit.width === rawW
					? normZoom
					: exactZoomForHeight(finalRect.height, bounds, normZoom));
			return {
				x: finalRect.x,
				y: finalRect.y,
				width: finalRect.width,
				height: finalRect.height,
				zoom: effectiveZoom,
				size,
				customFit: isCustomFit,
				blocked: false,
			};
		};

		const pins = detectEdgePins(origRect, safeBounds.minX, safeBounds.maxRight, safeBounds.minY, safeBounds.maxBottom);
		const maxX = Math.max(margin, boundRect.maxRight - rawW);
		const maxY = Math.max(minY, boundRect.maxBottom - rawH);
		const fallbackX = pins.right ? maxX : pins.left ? margin : clamp(widget.x, margin, maxX);
		const fallbackY = pins.bottom ? maxY : pins.top ? minY : clamp(widget.y, minY, maxY);
		return {x: fallbackX, y: fallbackY, width: rawW, height: rawH, zoom: normZoom, size, customFit: false, blocked: true};
	};

	_updateWidgetGeometry(widgetId, nextZoom, nextSize = null) {
		const widget = this.widgets.find(w => w.id === widgetId);
		if (!widget) return null;

		const gap = this.widgetGap;
		const margin = this.edgeMargin;
		const next = this.previewDimensionsFor(widget, nextZoom, nextSize);
		widget.size = next.size;
		widget.zoom = next.zoom;
		widget.width = next.width;
		widget.height = next.height;
		widget.customFit = Boolean(next.customFit);
		widget.x = next.x;
		widget.y = next.y;

		if (next.blocked) {
			const others = this.widgets.filter(other => other !== widget);
			if (others.some(other => rectsOverlap(rectForWidget(widget, margin), rectForWidget(other, margin), gap))) {
				const open = this.findOpenPosition(widget, others);
				widget.x = open.x;
				widget.y = open.y;
			};
		};
		this.clampWidget(widget);
		this.commitWidgetPosition(widget);
		return widget;
	};

	resizeWidget(widgetId, nextZoom) {
		return this._updateWidgetGeometry(widgetId, nextZoom);
	};

	setWidgetRatio(widgetId, nextRatio) {
		const widget = this.widgets.find(w => w.id === widgetId);
		if (!widget) return null;
		return this._updateWidgetGeometry(widgetId, widget.zoom, nextRatio);
	};

	setWidgetFonts(widgetId, nextFonts) {
		const widget = this.widgets.find(w => w.id === widgetId);
		if (!widget) return null;

		widget.fonts = normalizeFonts({...widget.fonts, ...nextFonts});
		this.save({commitProfile: false});
		return widget;
	};

	clampWidget(widget) {
		const monitor = Main.layoutManager.primaryMonitor;
		if (!monitor) {
			return false;
		};

		const margin = this.edgeMargin;
		const bounds = monitorBounds(margin);
		const widgetModule = WIDGETS.get(widget.type);
		const size = supportedWidgetSize(widget.size, widgetModule);
		const zoom = clampZoom(widget.zoom, DEFAULT_ZOOM);
		const [defaultW, defaultH] = computeWidgetDimensions(size, zoom, bounds);
		const oldWidth = widget.width;
		const oldHeight = widget.height;
		const width = widget.customFit && Number.isFinite(oldWidth) && oldWidth > 0
			? clamp(oldWidth, 64, Math.max(64, monitor.width - margin * 2))
			: defaultW;
		const height = widget.customFit && Number.isFinite(oldHeight) && oldHeight > 0
			? clamp(oldHeight, 64, Math.max(64, monitor.height - (Main.panel?.height ?? 0) - margin * 2))
			: defaultH;
		const minY = firstDesktopGridRow(margin);
		const maxRight = Math.max(margin, monitor.width - margin);
		const maxBottom = Math.max(minY, monitor.height - margin);
		const maxX = Math.max(margin, maxRight - width);
		const maxY = Math.max(minY, maxBottom - height);
		const pins = detectEdgePins(
			{x: widget.x, y: widget.y, width: oldWidth || width, height: oldHeight || height},
			margin, maxRight, minY, maxBottom
		);
		const x = pins.right ? maxX : pins.left ? margin : clamp(widget.x, margin, maxX);
		const y = pins.bottom ? maxY : pins.top ? minY : clamp(widget.y, minY, maxY);

		if (x === widget.x && y === widget.y && width === oldWidth && height === oldHeight &&
			size === widget.size && zoom === widget.zoom) {
			return false;
		};

		widget.size = size;
		widget.zoom = zoom;
		widget.x = x;
		widget.y = y;
		widget.width = width;
		widget.height = height;

		return true;
	};

	_positionIsFreeAgainst(widget, x, y, blockingWidgets) {
		const gap = this.widgetGap;
		const margin = this.edgeMargin;
		const [width, height] = sizeForWidget(widget, margin);
		const rect = {x, y, width, height};

		return !blockingWidgets.some(other => other !== widget && rectsOverlap(rect, rectForWidget(other, margin), gap));
	};

	snapDragPosition(widget, rawX, rawY) {
		const monitor = Main.layoutManager.primaryMonitor;
		const margin = this.edgeMargin;
		const gap = this.widgetGap;
		const [width, height] = sizeForWidget(widget, margin);
		const minY = firstDesktopGridRow(margin);
		const monitorW = monitor?.width ?? width + margin * 2;
		const monitorH = monitor?.height ?? height + minY + margin;
		const step = snapStepForGap(gap);
		const others = [];
		for (const other of this.widgets) {
			if (other !== widget) {
				others.push(rectForWidget(other, margin));
			};
		};
		return snapPositionToNeighbors({
			rawX,
			rawY,
			width,
			height,
			others,
			bounds: {
				minX: margin,
				maxRight: Math.max(margin + width, monitorW - margin),
				minY,
				maxBottom: Math.max(minY + height, monitorH - margin),
			},
			gap,
			gridStep: step,
			gridSize: GRID_SIZE,
		});
	};

	applySpacing() {
		const monitor = Main.layoutManager.primaryMonitor;
		const nextGap = this.widgetGap;
		const nextMargin = this.edgeMargin;
		const prevGap = this._appliedGap;
		const prevMargin = this._appliedMargin;
		this._appliedGap = nextGap;
		this._appliedMargin = nextMargin;

		if (!monitor || this.widgets.length === 0) {
			return false;
		};

		const monitorW = monitor.width;
		const monitorH = monitor.height;
		const panelH = Main.panel?.height ?? 0;
		const topMinY = firstDesktopGridRow(nextMargin);
		const edgeTol = Math.max(24, prevMargin + 24);
		const gapTol = Math.max(24, prevGap + 24);
		const overlap1D = (a0, a1, b0, b1) => a0 < b1 && a1 > b0;

		const orig = new Map(this.widgets.map(w => [w, rectForWidget(w, prevMargin)]));

		// Horizontal adjustment
		const placedX = new Set();
		const rightSorted = [...this.widgets].sort((a, b) => orig.get(b).x - orig.get(a).x);
		for (let i = 0; i < rightSorted.length; i++) {
			const w = rightSorted[i];
			const o = orig.get(w);
			if (monitorW - (o.x + o.width) <= edgeTol) {
				w.x = Math.max(nextMargin, monitorW - o.width - nextMargin);
				placedX.add(w);
				continue;
			};
			for (let j = i - 1; j >= 0; j--) {
				const anchor = rightSorted[j];
				if (!placedX.has(anchor)) continue;
				const oAnchor = orig.get(anchor);
				if (!overlap1D(o.y, o.y + o.height, oAnchor.y, oAnchor.y + oAnchor.height)) continue;
				const oldGap = oAnchor.x - (o.x + o.width);
				if (oldGap >= -8 && oldGap <= gapTol) {
					w.x = Math.max(nextMargin, anchor.x - o.width - nextGap);
					placedX.add(w);
					break;
				};
			};
		};

		const leftSorted = [...this.widgets].sort((a, b) => orig.get(a).x - orig.get(b).x);
		for (let i = 0; i < leftSorted.length; i++) {
			const w = leftSorted[i];
			if (placedX.has(w)) continue;
			const o = orig.get(w);
			if (o.x <= edgeTol) {
				w.x = nextMargin;
				placedX.add(w);
				continue;
			};
			for (let j = i - 1; j >= 0; j--) {
				const anchor = leftSorted[j];
				const oAnchor = orig.get(anchor);
				if (!overlap1D(o.y, o.y + o.height, oAnchor.y, oAnchor.y + oAnchor.height)) continue;
				const oldGap = o.x - (oAnchor.x + oAnchor.width);
				if (oldGap >= -8 && oldGap <= gapTol) {
					w.x = anchor.x + oAnchor.width + nextGap;
					placedX.add(w);
					break;
				};
			};
		};

		// Vertical adjustment
		const topSorted = [...this.widgets].sort((a, b) => orig.get(a).y - orig.get(b).y);
		const placedY = new Set();
		for (let i = 0; i < topSorted.length; i++) {
			const w = topSorted[i];
			const o = orig.get(w);
			if (o.y - panelH <= edgeTol) {
				w.y = topMinY;
				placedY.add(w);
				continue;
			};
			for (let j = i - 1; j >= 0; j--) {
				const above = topSorted[j];
				const oAbove = orig.get(above);
				if (!overlap1D(o.x, o.x + o.width, oAbove.x, oAbove.x + oAbove.width)) continue;
				const oldGap = o.y - (oAbove.y + oAbove.height);
				if (oldGap >= -8 && oldGap <= gapTol) {
					w.y = above.y + oAbove.height + nextGap;
					placedY.add(w);
					break;
				};
			};
		};

		const bottomSorted = [...this.widgets].sort((a, b) => orig.get(b).y - orig.get(a).y);
		for (let i = 0; i < bottomSorted.length; i++) {
			const w = bottomSorted[i];
			if (placedY.has(w)) continue;
			const o = orig.get(w);
			if (monitorH - (o.y + o.height) <= edgeTol) {
				w.y = Math.max(topMinY, monitorH - o.height - nextMargin);
				placedY.add(w);
				continue;
			};
			for (let j = i - 1; j >= 0; j--) {
				const below = bottomSorted[j];
				const oBelow = orig.get(below);
				if (!overlap1D(o.x, o.x + o.width, oBelow.x, oBelow.x + oBelow.width)) continue;
				const oldGap = oBelow.y - (o.y + o.height);
				if (oldGap >= -8 && oldGap <= gapTol) {
					w.y = Math.max(topMinY, below.y - o.height - nextGap);
					placedY.add(w);
					break;
				};
			};
		};

		this.resolve(null, false, false);
		this.save();
		return true;
	};

	findOpenPosition(widget, blockingWidgets = []) {
		const monitor = Main.layoutManager.primaryMonitor;

		if (!monitor) {
			return {x: widget.x, y: widget.y};
		};

		const margin = this.edgeMargin;
		const gap = this.widgetGap;
		const step = snapStepForGap(gap);
		const [width, height] = sizeForWidget(widget, margin);
		const minX = margin;
		const minY = firstDesktopGridRow(margin);
		const maxX = Math.max(minX, monitor.width - width - margin);
		const maxY = Math.max(minY, monitor.height - height - margin);
		const originX = snapCoordinate(widget.x, minX, maxX, step);
		const originY = snapCoordinate(widget.y, minY, maxY, step);
		const candidates = [];

		for (let y = minY; y <= maxY; y += GRID_SIZE) {
			for (let x = minX; x <= maxX; x += GRID_SIZE) {
				const snappedX = clamp(x, minX, maxX);
				const snappedY = clamp(y, minY, maxY);
				const distance = Math.abs(snappedX - originX) + Math.abs(snappedY - originY);
				candidates.push({x: snappedX, y: snappedY, distance});
			};
		};
		for (const other of blockingWidgets) {
			if (other === widget) continue;
			const o = rectForWidget(other, margin);
			const xs = [o.x, o.x + o.width + gap, o.x - width - gap].map(v => clamp(v, minX, maxX));
			const ys = [o.y, o.y + o.height + gap, o.y - height - gap].map(v => clamp(v, minY, maxY));
			for (const x of xs) {
				for (const y of ys) {
					candidates.push({x, y, distance: Math.abs(x - originX) + Math.abs(y - originY)});
				};
			};
		};
		if (maxX > minX && ((maxX - minX) % GRID_SIZE) !== 0) {
			for (let y = minY; y <= maxY; y += GRID_SIZE) {
				candidates.push({x: maxX, y: clamp(y, minY, maxY), distance: Math.abs(maxX - originX) + Math.abs(y - originY)});
			};
		};
		if (maxY > minY && ((maxY - minY) % GRID_SIZE) !== 0) {
			for (let x = minX; x <= maxX; x += GRID_SIZE) {
				candidates.push({x: clamp(x, minX, maxX), y: maxY, distance: Math.abs(x - originX) + Math.abs(maxY - originY)});
			};
		};

		candidates.sort((a, b) => a.distance - b.distance);

		for (const candidate of candidates) {
			if (this._positionIsFreeAgainst(widget, candidate.x, candidate.y, blockingWidgets)) {
				return {x: candidate.x, y: candidate.y};
			};
		};

		return {x: originX, y: originY};
	};

	adaptToMonitor() {
		const monitor = Main.layoutManager.primaryMonitor ?? Main.layoutManager.monitors?.[0];
		if (!monitor || this.widgets.length === 0) {
			this._adaptedSignature = null;
			return false;
		};

		const margin = this.edgeMargin;
		const gap = this.widgetGap;
		const bounds = monitorBounds(margin);
		const signature = `${bounds.monitorWidth}x${bounds.monitorHeight}:${bounds.panelHeight}:${gap}:${margin}`;
		if (this._adaptedSignature === signature) {
			return false;
		};

		const snapshots = this.widgets.map(w => ({x: w.x, y: w.y, width: w.width, height: w.height}));

		const {restored, projected} = projectWidgetsForBounds(this.widgets, bounds, gap, (widget, b) => {
			const widgetModule = WIDGETS.get(widget.type);
			const size = supportedWidgetSize(widget.size, widgetModule);
			const zoom = clampZoom(widget.zoom, DEFAULT_ZOOM);
			widget.size = size;
			widget.zoom = zoom;
			if (widget.customFit && Number.isFinite(widget.width) && Number.isFinite(widget.height) &&
				widget.anchor?.monitorWidth === b.monitorWidth &&
				widget.anchor?.monitorHeight === b.monitorHeight) {
				return [widget.width, widget.height];
			};
			widget.customFit = false;
			return computeWidgetDimensions(size, zoom, b);
		});

		const byTopRight = (a, b) => (a.y - b.y) || (b.x - a.x);
		const sortedRestored = [...restored].sort(byTopRight);
		const sortedProjected = [...projected].sort(byTopRight);
		this.resolve(null, false, false, () => {}, [...sortedRestored, ...sortedProjected]);
		this._adaptedSignature = signature;

		for (let i = 0; i < this.widgets.length; i++) {
			const w = this.widgets[i];
			const s = snapshots[i];
			if (w.x !== s.x || w.y !== s.y || w.width !== s.width || w.height !== s.height) {
				return true;
			};
		};
		return false;
	};

	resolve(anchor = null, animate = false, save = false, onChanged = () => {}, orderedOverride = null) {
		const gap = this.widgetGap;
		const margin = this.edgeMargin;
		const orderedWidgets = orderedOverride
			? [...orderedOverride]
			: anchor
				? [...this.widgets.filter(widget => widget !== anchor), anchor]
				: [...this.widgets];
		const settled = [];
		let changed = false;

		for (const widget of orderedWidgets) {
			const oldX = widget.x;
			const oldY = widget.y;
			const oldWidth = widget.width;
			const oldHeight = widget.height;

			this.clampWidget(widget);

			if (settled.some(other => rectsOverlap(rectForWidget(widget, margin), rectForWidget(other, margin), gap))) {
				const position = this.findOpenPosition(widget, settled);
				widget.x = position.x;
				widget.y = position.y;
				this.clampWidget(widget);
			};

			settled.push(widget);

			if (widget.x !== oldX || widget.y !== oldY || widget.width !== oldWidth || widget.height !== oldHeight) {
				changed = true;
				onChanged(widget, animate);
			};
		};

		if (changed && save) {
			this.save();
		};

		return changed;
	};
};
