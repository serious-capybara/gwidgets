const MAX_SAVED_PROFILES = 24;

function clampValue(value, min, max) {
	return Math.max(min, Math.min(max, value));
}

function overlap1D(a0, a1, b0, b1) {
	return a0 < b1 && a1 > b0;
}

/**
 * Return a stable profile key for the current monitor dimensions.
 * @param {{monitorWidth?: number, monitorHeight?: number}} bounds
 * @returns {string}
 */
export function monitorProfileKey(bounds) {
	const width = Math.max(1, Math.round(bounds?.monitorWidth ?? 1920));
	const height = Math.max(1, Math.round(bounds?.monitorHeight ?? 1080));
	return `${width}x${height}`;
}

/**
 * Normalize a persisted per-geometry positions map.
 * @param {unknown} rawPositions
 * @returns {Record<string, {x: number, y: number}>}
 */
export function normalizePositions(rawPositions) {
	if (!rawPositions || typeof rawPositions !== 'object' || Array.isArray(rawPositions)) {
		return {};
	}
	const result = {};
	const entries = Object.entries(rawPositions);
	for (const [key, pos] of entries) {
		if (!/^\d+x\d+$/.test(key) || !pos || typeof pos !== 'object') {
			continue;
		}
		if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
			continue;
		}
		result[key] = {x: Math.round(pos.x), y: Math.round(pos.y)};
		if (Object.keys(result).length >= MAX_SAVED_PROFILES) {
			break;
		}
	}
	return result;
}

/**
 * Normalize a widget's anchor snapshot (position + bounds where it was explicitly placed).
 * @param {unknown} rawAnchor
 * @param {{x: number, y: number, width: number, height: number, monitorWidth: number, monitorHeight: number, panelHeight: number, margin: number}} fallback
 * @returns {{x: number, y: number, width: number, height: number, monitorWidth: number, monitorHeight: number, panelHeight: number, margin: number}}
 */
export function normalizeAnchor(rawAnchor, fallback) {
	const src = rawAnchor && typeof rawAnchor === 'object' ? rawAnchor : {};
	const positive = (val, fb) => Number.isFinite(val) && val > 0 ? Math.round(val) : Math.round(fb);
	const nonNeg = (val, fb) => Number.isFinite(val) && val >= 0 ? Math.round(val) : Math.round(fb);
	return {
		x: Number.isFinite(src.x) ? Math.round(src.x) : Math.round(fallback.x),
		y: Number.isFinite(src.y) ? Math.round(src.y) : Math.round(fallback.y),
		width: positive(src.width, fallback.width),
		height: positive(src.height, fallback.height),
		monitorWidth: positive(src.monitorWidth, fallback.monitorWidth),
		monitorHeight: positive(src.monitorHeight, fallback.monitorHeight),
		panelHeight: nonNeg(src.panelHeight, fallback.panelHeight),
		margin: nonNeg(src.margin, fallback.margin),
	};
}

/**
 * Record the widget's explicit position for the current monitor profile and update its anchor.
 * @param {object} widget
 * @param {{monitorWidth: number, monitorHeight: number, panelHeight: number, gap: number}} bounds
 */
export function recordWidgetProfile(widget, bounds) {
	if (!widget || !bounds) return;
	const key = monitorProfileKey(bounds);
	if (!widget.positions || typeof widget.positions !== 'object') {
		widget.positions = {};
	}
	// Refresh key order (LRU) and cap total persisted profiles per widget.
	if (Object.hasOwn(widget.positions, key)) {
		delete widget.positions[key];
	} else {
		const keys = Object.keys(widget.positions);
		if (keys.length >= MAX_SAVED_PROFILES) {
			delete widget.positions[keys[0]];
		}
	}
	widget.positions[key] = {x: Math.round(widget.x), y: Math.round(widget.y)};
	widget.anchor = {
		x: Math.round(widget.x),
		y: Math.round(widget.y),
		width: Math.max(1, Math.round(widget.width)),
		height: Math.max(1, Math.round(widget.height)),
		monitorWidth: Math.max(1, Math.round(bounds.monitorWidth)),
		monitorHeight: Math.max(1, Math.round(bounds.monitorHeight)),
		panelHeight: Math.max(0, Math.round(bounds.panelHeight)),
		margin: Math.max(0, Math.round(bounds.gap)),
	};
}

function proportionalAxisPos(srcPos, srcSize, srcMinEdge, srcMaxEdge, dstSize, dstMinEdge, dstMaxEdge, edgeTol) {
	const srcMaxPos = Math.max(srcMinEdge, srcMaxEdge - srcSize);
	const dstMaxPos = Math.max(dstMinEdge, dstMaxEdge - dstSize);
	let fraction = srcMaxPos > srcMinEdge
		? clampValue((srcPos - srcMinEdge) / (srcMaxPos - srcMinEdge), 0, 1)
		: 0;
	if (srcPos - srcMinEdge <= edgeTol) {
		fraction = 0;
	} else if (srcMaxPos - srcPos <= edgeTol) {
		fraction = 1;
	}
	return Math.round(clampValue(dstMinEdge + fraction * (dstMaxPos - dstMinEdge), dstMinEdge, dstMaxPos));
}

function chainAxis(items, {
	posKey,
	sizeKey,
	crossPosKey,
	crossSizeKey,
	dstMinEdge,
	dstMaxEdge,
	srcMinEdgeFor,
	srcMaxEdgeFor,
	gap,
	highFirst,
}) {
	const placed = new Set();
	const edgeTol = 12;
	const gapTol = gap + 12;

	const runHighPass = () => {
		const highSorted = [...items].sort((a, b) => b.anchor[posKey] - a.anchor[posKey]);
		for (let i = 0; i < highSorted.length; i++) {
			const item = highSorted[i];
			if (placed.has(item)) continue;
			const a = item.anchor;
			const srcMax = srcMaxEdgeFor(a);
			const dstMaxPos = Math.max(dstMinEdge, dstMaxEdge - item[sizeKey]);
			if (srcMax - (a[posKey] + a[sizeKey]) <= edgeTol) {
				item[posKey] = dstMaxPos;
				placed.add(item);
				continue;
			}
			for (let j = i - 1; j >= 0; j--) {
				const neighbor = highSorted[j];
				if (!placed.has(neighbor)) continue;
				const b = neighbor.anchor;
				if (!overlap1D(a[crossPosKey], a[crossPosKey] + a[crossSizeKey], b[crossPosKey], b[crossPosKey] + b[crossSizeKey])) {
					continue;
				}
				const oldGap = b[posKey] - (a[posKey] + a[sizeKey]);
				if (oldGap >= -8 && oldGap <= gapTol) {
					const stepGap = oldGap <= gap + 2 ? gap : Math.round(oldGap);
					const target = neighbor[posKey] - item[sizeKey] - stepGap;
					if (target >= dstMinEdge) {
						item[posKey] = Math.min(dstMaxPos, target);
						placed.add(item);
						break;
					}
				}
			}
		}
	};

	const runLowPass = () => {
		const lowSorted = [...items].sort((a, b) => a.anchor[posKey] - b.anchor[posKey]);
		for (let i = 0; i < lowSorted.length; i++) {
			const item = lowSorted[i];
			if (placed.has(item)) continue;
			const a = item.anchor;
			const srcMin = srcMinEdgeFor(a);
			const dstMaxPos = Math.max(dstMinEdge, dstMaxEdge - item[sizeKey]);
			if (a[posKey] - srcMin <= edgeTol) {
				item[posKey] = dstMinEdge;
				placed.add(item);
				continue;
			}
			for (let j = i - 1; j >= 0; j--) {
				const neighbor = lowSorted[j];
				if (!placed.has(neighbor)) continue;
				const b = neighbor.anchor;
				if (!overlap1D(a[crossPosKey], a[crossPosKey] + a[crossSizeKey], b[crossPosKey], b[crossPosKey] + b[crossSizeKey])) {
					continue;
				}
				const oldGap = a[posKey] - (b[posKey] + b[sizeKey]);
				if (oldGap >= -8 && oldGap <= gapTol) {
					const stepGap = oldGap <= gap + 2 ? gap : Math.round(oldGap);
					const target = neighbor[posKey] + neighbor[sizeKey] + stepGap;
					if (target <= dstMaxPos) {
						item[posKey] = Math.max(dstMinEdge, target);
						placed.add(item);
						break;
					}
				}
			}
		}
	};

	if (highFirst) {
		runHighPass();
		runLowPass();
	} else {
		runLowPass();
		runHighPass();
	}
}

/**
 * Restore saved positions for the target monitor bounds and proportionally project any unvisited widgets.
 * Does not mutate widget.positions or widget.anchor.
 * @param {Array<object>} widgets
 * @param {{monitorWidth: number, monitorHeight: number, panelHeight: number, gap: number}} bounds
 * @param {number} widgetGap
 * @param {(widget: object, bounds: object) => [number, number]} computeDims
 * @returns {{restored: Array<object>, projected: Array<object>}}
 */
export function projectWidgetsForBounds(widgets, bounds, widgetGap, computeDims) {
	const key = monitorProfileKey(bounds);
	const margin = bounds.gap;
	const dstMinX = margin;
	const dstMaxX = Math.max(margin, bounds.monitorWidth - margin);
	const dstMinY = bounds.panelHeight + margin;
	const dstMaxY = Math.max(dstMinY, bounds.monitorHeight - margin);

	const restored = [];
	const projectedItems = [];

	for (const widget of widgets) {
		const [width, height] = computeDims(widget, bounds);
		widget.width = width;
		widget.height = height;

		const saved = widget.positions?.[key];
		if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
			widget.x = clampValue(saved.x, dstMinX, Math.max(dstMinX, dstMaxX - width));
			widget.y = clampValue(saved.y, dstMinY, Math.max(dstMinY, dstMaxY - height));
			restored.push(widget);
			continue;
		}

		const anchor = normalizeAnchor(widget.anchor, {
			x: widget.x,
			y: widget.y,
			width,
			height,
			monitorWidth: bounds.monitorWidth,
			monitorHeight: bounds.monitorHeight,
			panelHeight: bounds.panelHeight,
			margin,
		});

		const propX = proportionalAxisPos(
			anchor.x, anchor.width, anchor.margin, anchor.monitorWidth - anchor.margin,
			width, dstMinX, dstMaxX, 12
		);
		const propY = proportionalAxisPos(
			anchor.y, anchor.height, anchor.panelHeight + anchor.margin, anchor.monitorHeight - anchor.margin,
			height, dstMinY, dstMaxY, 12
		);

		projectedItems.push({
			widget,
			anchor,
			width,
			height,
			x: propX,
			y: propY,
		});
	}

	if (projectedItems.length > 0) {
		chainAxis(projectedItems, {
			posKey: 'x',
			sizeKey: 'width',
			crossPosKey: 'y',
			crossSizeKey: 'height',
			dstMinEdge: dstMinX,
			dstMaxEdge: dstMaxX,
			srcMinEdgeFor: a => a.margin,
			srcMaxEdgeFor: a => Math.max(a.margin, a.monitorWidth - a.margin),
			gap: widgetGap,
			highFirst: true,
		});
		chainAxis(projectedItems, {
			posKey: 'y',
			sizeKey: 'height',
			crossPosKey: 'x',
			crossSizeKey: 'width',
			dstMinEdge: dstMinY,
			dstMaxEdge: dstMaxY,
			srcMinEdgeFor: a => a.panelHeight + a.margin,
			srcMaxEdgeFor: a => Math.max(a.panelHeight + a.margin, a.monitorHeight - a.margin),
			gap: widgetGap,
			highFirst: false,
		});

		for (const item of projectedItems) {
			item.widget.x = item.x;
			item.widget.y = item.y;
		}
	}

	return {
		restored,
		projected: projectedItems.map(item => item.widget),
	};
}
