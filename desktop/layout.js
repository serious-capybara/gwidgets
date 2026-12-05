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
	computeWidgetDimensions,
	normalizeRatio,
	normalizeZoom,
} from '../utils/widgetSize.js';

const LAYOUT_KEY = 'layout-json';

function monitorBounds() {
	const monitor = Main.layoutManager.primaryMonitor ?? Main.layoutManager.monitors?.[0];
	return {
		monitorWidth: monitor?.width ?? 1920,
		monitorHeight: monitor?.height ?? 1080,
		panelHeight: Main.panel?.height ?? 32,
		gap: WIDGET_GAP,
	};
}

export function clamp(value, min, max) {
	return Math.max(min, Math.min(max, value));
};

export function snap(value) {
	return Math.round(value / GRID_SIZE) * GRID_SIZE;
};

export function firstDesktopGridRow() {
	return Math.ceil(((Main.panel?.height ?? 0) + WIDGET_GAP) / GRID_SIZE) * GRID_SIZE;
};

function defaultWidgetPositions(dimensionsMap, bounds) {
	const monitorW = bounds.monitorWidth;
	const topY = firstDesktopGridRow();
	const photosDims = dimensionsMap.get('photos') ?? [288, 216];
	const calendarDims = dimensionsMap.get('calendar') ?? [216, 216];
	const weatherDims = dimensionsMap.get('weather') ?? [216, 216];
	const batteryDims = dimensionsMap.get('battery') ?? [480, 216];
	const clockDims = dimensionsMap.get('clock') ?? [216, 216];

	const photosX = snap(Math.max(WIDGET_GAP, monitorW - photosDims[0] - WIDGET_GAP));
	const calendarX = snap(Math.max(WIDGET_GAP, photosX - calendarDims[0] - WIDGET_GAP));
	const weatherX = snap(Math.max(WIDGET_GAP, calendarX - weatherDims[0] - WIDGET_GAP));
	const topRowBottom = Math.max(photosDims[1], calendarDims[1], weatherDims[1]);
	const bottomY = snap(topY + topRowBottom + WIDGET_GAP);
	const batteryX = snap(Math.max(WIDGET_GAP, monitorW - batteryDims[0] - WIDGET_GAP));
	const clockX = snap(Math.max(WIDGET_GAP, batteryX - clockDims[0] - WIDGET_GAP));

	return {
		weather: {x: weatherX, y: topY},
		calendar: {x: calendarX, y: topY},
		photos: {x: photosX, y: topY},
		clock: {x: clockX, y: bottomY},
		battery: {x: batteryX, y: bottomY},
	};
};

export function cloneDefaultWidgets() {
	const bounds = monitorBounds();
	const dimensionsMap = new Map();
	for (const widget of DEFAULT_WIDGETS) {
		dimensionsMap.set(
			widget.type,
			computeWidgetDimensions(widget.size, widget.zoom ?? DEFAULT_ZOOM, bounds)
		);
	}
	const positions = defaultWidgetPositions(dimensionsMap, bounds);

	return DEFAULT_WIDGETS.map(widget => {
		const [width, height] = dimensionsMap.get(widget.type) ?? [216, 216];
		return {
			id: widget.id,
			type: widget.type,
			size: normalizeRatio(widget.size, '1:1'),
			zoom: DEFAULT_ZOOM,
			width,
			height,
			x: positions?.[widget.type]?.x ?? WIDGET_GAP,
			y: positions?.[widget.type]?.y ?? WIDGET_GAP,
			data: {},
		};
	});
};

export function sizeForWidget(widget) {
	if (Number.isFinite(widget.width) && Number.isFinite(widget.height) &&
		widget.width > 0 && widget.height > 0) {
		return [widget.width, widget.height];
	}
	return computeWidgetDimensions(
		widget.size ?? '1:1',
		widget.zoom ?? DEFAULT_ZOOM,
		monitorBounds()
	);
};

export function rectForWidget(widget) {
	const [width, height] = sizeForWidget(widget);

	return {
		x: widget.x,
		y: widget.y,
		width,
		height,
	};
};

export function rectsOverlap(a, b) {
	return a.x < b.x + b.width + WIDGET_GAP &&
		a.x + a.width + WIDGET_GAP > b.x &&
		a.y < b.y + b.height + WIDGET_GAP &&
		a.y + a.height + WIDGET_GAP > b.y;
};

export class DesktopLayout {
	constructor(settings) {
		this._settings = settings;
		this.widgets = [];
		this._saving = false;
	};

	get isSaving() {
		return this._saving;
	};

	enable() {
		if (!this._settings.get_boolean('style-surface-default-migrated')) {
			this._settings.set_boolean('style-background-blur', false);
			this._settings.set_boolean('style-surface-default-migrated', true);
		};
		const serialized = this._settings.get_string(LAYOUT_KEY);
		this.widgets = this._loadWidgets();
		if (!serialized) {
			this.save();
		};
	};

	destroy() {
		this.widgets = [];
		this._settings = null;
	};

	reload() {
		this.widgets = this._loadWidgets();
	};

	reset() {
		this.widgets = cloneDefaultWidgets();
		this.save();
	};

	remove(id) {
		this.widgets = this.widgets.filter(widget => widget.id !== id);
		this.save();
	};

	_parseWidgets(serialized) {
		const parsed = JSON.parse(serialized);
		if (!Array.isArray(parsed.widgets)) {
			return cloneDefaultWidgets();
		};

		const bounds = monitorBounds();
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
				const zoom = normalizeZoom(widget.zoom, DEFAULT_ZOOM);
				const [width, height] = computeWidgetDimensions(size, zoom, bounds);

				return {
					id: String(widget.id),
					type: String(widget.type),
					size,
					zoom,
					width,
					height,
					x: Number.isFinite(widget.x) ? widget.x : WIDGET_GAP,
					y: Number.isFinite(widget.y) ? widget.y : firstDesktopGridRow(),
					data: widget.data && typeof widget.data === 'object' ? widget.data : {},
				};
			});
	};

	_loadWidgets() {
		const serialized = this._settings.get_string(LAYOUT_KEY);
		try {
			return serialized ? this._parseWidgets(serialized) : cloneDefaultWidgets();
		} catch {
			return cloneDefaultWidgets();
		}
	};

	save() {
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

		if (!widgetModule || !this.canAdd(type)) return false;

		const bounds = monitorBounds();
		const index = this.widgets.length;
		const size = supportedWidgetSize(requestedSize ?? widgetModule.defaultSize, widgetModule);
		const zoom = DEFAULT_ZOOM;
		const [width, height] = computeWidgetDimensions(size, zoom, bounds);

		const widget = {
			id: `${type}-${GLib.uuid_string_random()}`,
			type,
			size,
			zoom,
			width,
			height,
			x: snap(32 + (index % 4) * 240),
			y: snap(96 + Math.floor(index / 4) * 250),
			data: {},
		};

		if (dropPoint) {
			const monitor = Main.layoutManager.primaryMonitor;
			const localX = dropPoint.x - (monitor?.x ?? 0) - width / 2;
			const localY = dropPoint.y - (monitor?.y ?? 0) - height / 2;
			const minY = firstDesktopGridRow();
			widget.x = clamp(snap(localX), WIDGET_GAP, Math.max(WIDGET_GAP, (monitor?.width ?? width) - width - WIDGET_GAP));
			widget.y = clamp(snap(localY), minY, Math.max(minY, (monitor?.height ?? height) - height - WIDGET_GAP));
		} else {
			const position = this.findOpenPosition(widget, this.widgets);
			widget.x = position.x;
			widget.y = position.y;
		};
		this.widgets.push(widget);

		this.save();
		return true;
	};

	clampWidget(widget) {
		const monitor = Main.layoutManager.primaryMonitor;
		if (!monitor) {
			return false;
		};

		const bounds = monitorBounds();
		const widgetModule = WIDGETS.get(widget.type);
		const size = supportedWidgetSize(widget.size, widgetModule);
		const zoom = normalizeZoom(widget.zoom, DEFAULT_ZOOM);
		const [width, height] = computeWidgetDimensions(size, zoom, bounds);
		const oldWidth = widget.width;
		const oldHeight = widget.height;
		const minY = firstDesktopGridRow();
		const x = clamp(snap(widget.x), WIDGET_GAP, Math.max(WIDGET_GAP, monitor.width - width - WIDGET_GAP));
		const y = clamp(snap(widget.y), minY, Math.max(minY, monitor.height - height - WIDGET_GAP));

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
		const [width, height] = sizeForWidget(widget);
		const rect = {x, y, width, height};

		return !blockingWidgets.some(other => other !== widget && rectsOverlap(rect, rectForWidget(other)));
	};

	findOpenPosition(widget, blockingWidgets = []) {
		const monitor = Main.layoutManager.primaryMonitor;

		if (!monitor) {
			return {x: widget.x, y: widget.y};
		};

		const [width, height] = sizeForWidget(widget);
		const minX = WIDGET_GAP;
		const minY = firstDesktopGridRow();
		const maxX = Math.max(minX, monitor.width - width - WIDGET_GAP);
		const maxY = Math.max(minY, monitor.height - height - WIDGET_GAP);
		const originX = clamp(snap(widget.x), minX, maxX);
		const originY = clamp(snap(widget.y), minY, maxY);
		const candidates = [];

		for (let y = minY; y <= maxY; y += GRID_SIZE) {
			for (let x = minX; x <= maxX; x += GRID_SIZE) {
				const snappedX = clamp(snap(x), minX, maxX);
				const snappedY = clamp(snap(y), minY, maxY);
				const distance = Math.abs(snappedX - originX) + Math.abs(snappedY - originY);
				candidates.push({x: snappedX, y: snappedY, distance});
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

	resolve(anchor = null, animate = false, save = false, onChanged = () => {}) {
		const orderedWidgets = anchor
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

			if (settled.some(other => rectsOverlap(rectForWidget(widget), rectForWidget(other)))) {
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
