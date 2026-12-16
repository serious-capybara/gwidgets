import {
	MIN_WIDGET_DIMENSION,
	RATIO_VALUES,
} from '../utils/widgetSize.js';

export const SNAP_GRID_COUNT = 3;

function clamp(value, min, max) {
	return Math.max(min, Math.min(max, value));
}

function snapCoordinate(value, minVal, maxVal, step = 20) {
	if (maxVal <= minVal) return minVal;
	const grid = Math.max(1, step);
	if (value >= maxVal - grid / 2) return maxVal;
	return clamp(minVal + Math.round((value - minVal) / grid) * grid, minVal, maxVal);
}

function rectsOverlapGap(a, b, gap) {
	return a.x < b.x + b.width + gap &&
		a.x + a.width + gap > b.x &&
		a.y < b.y + b.height + gap &&
		a.y + a.height + gap > b.y;
}

function rectDistance1D(a0, a1, b0, b1) {
	if (a1 < b0) return b0 - a1;
	if (b1 < a0) return a0 - b1;
	return 0;
}

export function detectEdgePins(rect, minX, maxRight, minY, maxBottom, tol = 10) {
	const left = rect.x <= minX + tol;
	const right = !left && rect.x + rect.width >= maxRight - tol;
	const top = rect.y <= minY + tol;
	const bottom = !top && rect.y + rect.height >= maxBottom - tol;
	return {left, right, top, bottom};
}

function extentScale1D(fixedEdge, growDir, targetExtent, obstStart, obstEnd, gap) {
	if (growDir > 0) {
		if (fixedEdge >= obstEnd + gap) return Infinity;
		if (fixedEdge < obstStart - gap) return (obstStart - gap - fixedEdge) / targetExtent;
		return -Infinity;
	}
	if (fixedEdge <= obstStart - gap) return Infinity;
	if (fixedEdge > obstEnd + gap) return (fixedEdge - (obstEnd + gap)) / targetExtent;
	return -Infinity;
}

function fitFromAnchor({
	ax,
	ay,
	growDirX,
	growDirY,
	targetW,
	targetH,
	rw,
	rh,
	others,
	bounds,
	gap,
}) {
	const {minX, maxRight, minY, maxBottom} = bounds;
	const monLimitX = growDirX > 0 ? (maxRight - ax) / targetW : (ax - minX) / targetW;
	const monLimitY = growDirY > 0 ? (maxBottom - ay) / targetH : (ay - minY) / targetH;
	let scale = Math.min(1, monLimitX, monLimitY);
	if (scale <= 0 || !Number.isFinite(scale)) {
		return null;
	}

	for (const other of others) {
		const lx = extentScale1D(ax, growDirX, targetW, other.x, other.x + other.width, gap);
		const ly = extentScale1D(ay, growDirY, targetH, other.y, other.y + other.height, gap);
		const obsScale = Math.max(lx, ly);
		if (obsScale < scale) {
			scale = obsScale;
			if (scale <= 0) {
				return null;
			}
		}
	}

	const maxH = Math.floor(targetH * scale);
	const maxW = Math.floor(targetW * scale);
	let h = maxH;
	let w = Math.round(h * (rw / rh));
	if (w > maxW) {
		w = maxW;
		h = Math.round(w * (rh / rw));
	}
	while (h >= MIN_WIDGET_DIMENSION && w >= MIN_WIDGET_DIMENSION) {
		const x = growDirX > 0 ? Math.round(ax) : Math.round(ax - w);
		const y = growDirY > 0 ? Math.round(ay) : Math.round(ay - h);
		const candidate = {x, y, width: w, height: h};
		const validBounds = x >= minX && x + w <= maxRight && y >= minY && y + h <= maxBottom;
		if (validBounds && !others.some(o => rectsOverlapGap(candidate, o, gap))) {
			return {...candidate, fullFit: w === targetW && h === targetH};
		}
		h -= 1;
		w = Math.round(h * (rw / rh));
	}
	return null;
}

function uniqueAnchors(candidates) {
	const seen = new Set();
	const out = [];
	for (const c of candidates) {
		const key = `${Math.round(c.edge)}:${c.dir}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(c);
	}
	return out;
}

export function compensateResizeBox({
	origRect,
	targetW,
	targetH,
	ratioKey,
	others,
	bounds,
	gap,
	allowShift = true,
}) {
	const [rw, rh] = RATIO_VALUES[ratioKey] ?? [1, 1];
	const {minX, maxRight, minY, maxBottom} = bounds;
	const pins = detectEdgePins(origRect, minX, maxRight, minY, maxBottom);
	const origRight = origRect.x + origRect.width;
	const origBottom = origRect.y + origRect.height;

	const primaryX = pins.right
		? {edge: maxRight, dir: -1}
		: {edge: pins.left ? minX : clamp(origRect.x, minX, maxRight), dir: 1};
	const primaryY = pins.bottom
		? {edge: maxBottom, dir: -1}
		: {edge: pins.top ? minY : clamp(origRect.y, minY, maxBottom), dir: 1};

	const primaryFit = fitFromAnchor({
		ax: primaryX.edge,
		ay: primaryY.edge,
		growDirX: primaryX.dir,
		growDirY: primaryY.dir,
		targetW,
		targetH,
		rw,
		rh,
		others,
		bounds,
		gap,
	});
	if (primaryFit?.fullFit || !allowShift) {
		return primaryFit;
	}

	const xAnchors = [primaryX];
	const yAnchors = [primaryY];

	xAnchors.push({edge: clamp(origRight, minX, maxRight), dir: -1});
	yAnchors.push({edge: clamp(origBottom, minY, maxBottom), dir: -1});

	for (const o of others) {
		const yOver = origRect.y < o.y + o.height + gap && origBottom + gap > o.y;
		if (yOver) {
			if (o.x - gap > minX && o.x >= origRect.x) {
				xAnchors.push({edge: o.x - gap, dir: -1});
			}
			if (o.x + o.width + gap < maxRight && o.x + o.width <= origRight) {
				xAnchors.push({edge: o.x + o.width + gap, dir: 1});
			}
		}
		const xOver = origRect.x < o.x + o.width + gap && origRight + gap > o.x;
		if (xOver) {
			if (o.y - gap > minY && o.y >= origRect.y) {
				yAnchors.push({edge: o.y - gap, dir: -1});
			}
			if (o.y + o.height + gap < maxBottom && o.y + o.height <= origBottom) {
				yAnchors.push({edge: o.y + o.height + gap, dir: 1});
			}
		}
	}

	let best = primaryFit;
	let bestArea = best ? best.width * best.height : -1;
	let bestShift = best ? Math.abs(best.x - origRect.x) + Math.abs(best.y - origRect.y) : Infinity;

	const ux = uniqueAnchors(xAnchors);
	const uy = uniqueAnchors(yAnchors);
	for (const xc of ux) {
		for (const yc of uy) {
			const fit = fitFromAnchor({
				ax: xc.edge,
				ay: yc.edge,
				growDirX: xc.dir,
				growDirY: yc.dir,
				targetW,
				targetH,
				rw,
				rh,
				others,
				bounds,
				gap,
			});
			if (!fit || !rectsOverlapGap(fit, origRect, 0)) continue;
			const area = fit.width * fit.height;
			const shift = Math.abs(fit.x - origRect.x) + Math.abs(fit.y - origRect.y);
			if (area > bestArea || (area === bestArea && shift < bestShift)) {
				best = fit;
				bestArea = area;
				bestShift = shift;
			}
		}
	}

	return best;
}

function mergeContiguousIntervals(intervals, maxGap) {
	if (intervals.length === 0) return [];
	const sorted = [...intervals].sort((a, b) => a.start - b.start);
	const merged = [{start: sorted[0].start, end: sorted[0].end, count: 1}];
	for (let i = 1; i < sorted.length; i++) {
		const cur = sorted[i];
		const last = merged[merged.length - 1];
		if (cur.start - last.end <= maxGap) {
			last.end = Math.max(last.end, cur.end);
			last.count += 1;
		} else {
			merged.push({start: cur.start, end: cur.end, count: 1});
		}
	}
	return merged;
}

function rectFitsCleanly(rect, others, bounds, gap) {
	if (rect.width < MIN_WIDGET_DIMENSION || rect.height < MIN_WIDGET_DIMENSION) return false;
	if (rect.x < bounds.minX || rect.x + rect.width > bounds.maxRight) return false;
	if (rect.y < bounds.minY || rect.y + rect.height > bounds.maxBottom) return false;
	return !others.some(o => rectsOverlapGap(rect, o, gap));
}

export function findAdjacentSpanMatch({
	rect,
	others,
	bounds,
	gap,
	gridSize = 20,
	allowWidthMatch = true,
	allowHeightMatch = true,
	multiRowOnlyForWidth = false,
	multiColumnOnlyForHeight = false,
	requireFlushOppositeEdge = false,
}) {
	if (!others || others.length === 0) return null;
	const snapPx = SNAP_GRID_COUNT * gridSize;
	const adjSepMax = requireFlushOppositeEdge ? gap + 4 : gap + 24;
	const rowMergeGap = gap + 16;

	let out = {...rect};
	let changed = false;

	if (allowWidthMatch) {
		const above = [];
		const below = [];
		const curRight = out.x + out.width;
		let hasLeftSibling = false;
		let hasRightSibling = false;

		for (const o of others) {
			const hOverlap = o.x < curRight + snapPx && o.x + o.width > out.x - snapPx;
			if (hOverlap) {
				const distAbove = out.y - (o.y + o.height);
				if (distAbove >= -4 && distAbove <= adjSepMax) {
					above.push({start: o.x, end: o.x + o.width});
				}
				const distBelow = o.y - (out.y + out.height);
				if (distBelow >= -4 && distBelow <= adjSepMax) {
					below.push({start: o.x, end: o.x + o.width});
				}
			}
			const sameRow = o.y < out.y + out.height && o.y + o.height > out.y;
			if (sameRow) {
				const dRightSib = o.x - curRight;
				if (dRightSib >= 0 && dRightSib <= gap + 8) hasRightSibling = true;
				const dLeftSib = out.x - (o.x + o.width);
				if (dLeftSib >= 0 && dLeftSib <= gap + 8) hasLeftSibling = true;
			}
		}

		const widthCandidates = [];
		for (const side of [above, below]) {
			const runs = mergeContiguousIntervals(side, rowMergeGap);
			for (const run of runs) {
				if (run.end <= out.x - snapPx || run.start >= curRight + snapPx) continue;
				if (multiRowOnlyForWidth && run.count < 2) continue;

				const dLeft = Math.abs(out.x - run.start);
				const dRight = Math.abs(curRight - run.end);
				const minEdgeDiff = Math.min(dLeft, dRight);
				if (requireFlushOppositeEdge && minEdgeDiff > 4) continue;

				if (!hasLeftSibling && !hasRightSibling && dLeft <= snapPx && dRight <= snapPx && (dLeft > 0 || dRight > 0)) {
					widthCandidates.push({
						x: run.start,
						width: run.end - run.start,
						cost: dLeft + dRight,
						priority: run.count > 1 ? 0 : 1,
					});
				} else {
					if (hasRightSibling && !hasLeftSibling && dLeft > 0 && dLeft <= snapPx && run.start < out.x) {
						widthCandidates.push({
							x: run.start,
							width: curRight - run.start,
							cost: dLeft,
							priority: 1,
						});
					}
					if (hasLeftSibling && !hasRightSibling && dRight > 0 && dRight <= snapPx && run.end > curRight) {
						widthCandidates.push({
							x: out.x,
							width: run.end - out.x,
							cost: dRight,
							priority: 1,
						});
					}
				}
			}
		}

		widthCandidates.sort((a, b) => (a.priority - b.priority) || (a.cost - b.cost));
		for (const cand of widthCandidates) {
			const candidateRect = {...out, x: cand.x, width: cand.width};
			if (rectFitsCleanly(candidateRect, others, bounds, gap)) {
				out = candidateRect;
				changed = true;
				break;
			}
		}
	}

	if (allowHeightMatch) {
		const leftCols = [];
		const rightCols = [];
		const curBottom = out.y + out.height;
		let hasTopSibling = false;
		let hasBottomSibling = false;

		for (const o of others) {
			const vOverlap = o.y < curBottom + snapPx && o.y + o.height > out.y - snapPx;
			if (vOverlap) {
				const distLeft = out.x - (o.x + o.width);
				if (distLeft >= -4 && distLeft <= adjSepMax) {
					leftCols.push({start: o.y, end: o.y + o.height});
				}
				const distRight = o.x - (out.x + out.width);
				if (distRight >= -4 && distRight <= adjSepMax) {
					rightCols.push({start: o.y, end: o.y + o.height});
				}
			}
			const sameCol = o.x < out.x + out.width && o.x + o.width > out.x;
			if (sameCol) {
				const dBottomSib = o.y - curBottom;
				if (dBottomSib >= 0 && dBottomSib <= gap + 8) hasBottomSibling = true;
				const dTopSib = out.y - (o.y + o.height);
				if (dTopSib >= 0 && dTopSib <= gap + 8) hasTopSibling = true;
			}
		}

		const heightCandidates = [];
		for (const side of [leftCols, rightCols]) {
			const runs = mergeContiguousIntervals(side, rowMergeGap);
			for (const run of runs) {
				if (run.end <= out.y - snapPx || run.start >= curBottom + snapPx) continue;
				if (multiColumnOnlyForHeight && run.count < 2) continue;

				const dTop = Math.abs(out.y - run.start);
				const dBottom = Math.abs(curBottom - run.end);
				const minEdgeDiff = Math.min(dTop, dBottom);
				if (requireFlushOppositeEdge && minEdgeDiff > 4) continue;

				if (!hasTopSibling && !hasBottomSibling && dTop <= snapPx && dBottom <= snapPx && (dTop > 0 || dBottom > 0)) {
					heightCandidates.push({
						y: run.start,
						height: run.end - run.start,
						cost: dTop + dBottom,
						priority: run.count > 1 ? 0 : 1,
					});
				} else {
					if (hasBottomSibling && !hasTopSibling && dTop > 0 && dTop <= snapPx && run.start < out.y) {
						heightCandidates.push({
							y: run.start,
							height: curBottom - run.start,
							cost: dTop,
							priority: 1,
						});
					}
					if (hasTopSibling && !hasBottomSibling && dBottom > 0 && dBottom <= snapPx && run.end > curBottom) {
						heightCandidates.push({
							y: out.y,
							height: run.end - out.y,
							cost: dBottom,
							priority: 1,
						});
					}
				}
			}
		}

		heightCandidates.sort((a, b) => (a.priority - b.priority) || (a.cost - b.cost));
		for (const cand of heightCandidates) {
			const candidateRect = {...out, y: cand.y, height: cand.height};
			if (rectFitsCleanly(candidateRect, others, bounds, gap)) {
				out = candidateRect;
				changed = true;
				break;
			}
		}
	}

	return changed ? out : null;
}

export function findResizeSnapTarget({
	origRect,
	targetW,
	targetH,
	ratioKey,
	others,
	bounds,
	gap,
	gridSize = 20,
}) {
	if (!others || others.length === 0) return null;
	const [rw, rh] = RATIO_VALUES[ratioKey] ?? [1, 1];
	const snapPx = SNAP_GRID_COUNT * gridSize;
	const {minX, maxRight, minY, maxBottom} = bounds;
	const pins = detectEdgePins(origRect, minX, maxRight, minY, maxBottom);
	const anchorLeft = pins.right ? null : (pins.left ? minX : origRect.x);
	const anchorTop = pins.bottom ? null : (pins.top ? minY : origRect.y);
	const candidates = [];

	const addHeightCandidate = (h, priority, refY = null) => {
		const height = Math.round(h);
		const delta = Math.abs(height - targetH);
		if (height < MIN_WIDGET_DIMENSION || delta > snapPx) return;
		const width = Math.max(MIN_WIDGET_DIMENSION, Math.round(height * (rw / rh)));
		candidates.push({width, height, delta, priority, snapY: refY});
	};

	const addWidthCandidate = (w, priority, refX = null) => {
		const width = Math.round(w);
		const delta = Math.abs(width - targetW);
		if (width < MIN_WIDGET_DIMENSION || delta > snapPx) return;
		const height = Math.max(MIN_WIDGET_DIMENSION, Math.round(width * (rh / rw)));
		candidates.push({width, height, delta, priority, snapX: refX});
	};

	for (const o of others) {
		const hGap = rectDistance1D(origRect.x, origRect.x + origRect.width, o.x, o.x + o.width);
		const vGap = rectDistance1D(origRect.y, origRect.y + origRect.height, o.y, o.y + o.height);
		const closeX = hGap <= snapPx * 2;
		const closeY = vGap <= snapPx * 2;

		if (closeY || hGap <= gridSize) {
			const alignY = !pins.bottom && Math.abs(origRect.y - o.y) <= 16 ? o.y : null;
			addHeightCandidate(o.height, vGap === 0 ? 0 : 1, alignY);
		}
		if (closeX || vGap <= gridSize) {
			const alignX = !pins.right && Math.abs(origRect.x - o.x) <= 16 ? o.x : null;
			addWidthCandidate(o.width, hGap === 0 ? 0 : 1, alignX);
		}
	}

	if (anchorTop !== null) {
		for (const o of others) {
			const hGap = rectDistance1D(origRect.x, origRect.x + origRect.width, o.x, o.x + o.width);
			if (hGap > snapPx * 2) continue;
			const spanBottom = o.y + o.height;
			if (spanBottom > anchorTop + MIN_WIDGET_DIMENSION) {
				addHeightCandidate(spanBottom - anchorTop, 0);
			}
		}
	} else if (pins.bottom) {
		for (const o of others) {
			const hGap = rectDistance1D(origRect.x, origRect.x + origRect.width, o.x, o.x + o.width);
			if (hGap > snapPx * 2) continue;
			if (maxBottom - o.y > MIN_WIDGET_DIMENSION) {
				addHeightCandidate(maxBottom - o.y, 0);
			}
		}
	}

	if (anchorLeft !== null) {
		for (const o of others) {
			const vGap = rectDistance1D(origRect.y, origRect.y + origRect.height, o.y, o.y + o.height);
			if (vGap > snapPx * 2) continue;
			const spanRight = o.x + o.width;
			if (spanRight > anchorLeft + MIN_WIDGET_DIMENSION) {
				addWidthCandidate(spanRight - anchorLeft, 0);
			}
		}
	} else if (pins.right) {
		for (const o of others) {
			const vGap = rectDistance1D(origRect.y, origRect.y + origRect.height, o.y, o.y + o.height);
			if (vGap > snapPx * 2) continue;
			if (maxRight - o.x > MIN_WIDGET_DIMENSION) {
				addWidthCandidate(maxRight - o.x, 0);
			}
		}
	}

	if (candidates.length === 0) return null;
	candidates.sort((a, b) => (a.delta - b.delta) || (a.priority - b.priority));

	for (const cand of candidates) {
		const snappedOrig = {
			...origRect,
			...(cand.snapX !== undefined && cand.snapX !== null ? {x: cand.snapX} : {}),
			...(cand.snapY !== undefined && cand.snapY !== null ? {y: cand.snapY} : {}),
		};
		const fitted = compensateResizeBox({
			origRect: snappedOrig,
			targetW: cand.width,
			targetH: cand.height,
			ratioKey,
			others,
			bounds,
			gap,
			allowShift: false,
		});
		if (fitted && fitted.fullFit) {
			return fitted;
		}
	}

	return null;
}

export function snapPositionToNeighbors({
	rawX,
	rawY,
	width,
	height,
	others,
	bounds,
	gap,
	gridStep,
	gridSize = 20,
}) {
	const {minX, maxRight, minY, maxBottom} = bounds;
	const maxX = Math.max(minX, maxRight - width);
	const maxY = Math.max(minY, maxBottom - height);
	const snapTol = SNAP_GRID_COUNT * gridSize;
	const farTol = Math.min(14, gridSize);

	let x = snapCoordinate(rawX, minX, maxX, gridStep);
	let y = snapCoordinate(rawY, minY, maxY, gridStep);
	let bestDx = snapTol + 1;
	let bestDy = snapTol + 1;
	let bestXCollides = false;
	let bestYCollides = false;

	for (const o of others) {
		const vGap = rectDistance1D(rawY, rawY + height, o.y, o.y + o.height);
		const hGap = rectDistance1D(rawX, rawX + width, o.x, o.x + o.width);
		const xTol = vGap <= snapTol ? snapTol : farTol;
		const yTol = hGap <= snapTol ? snapTol : farTol;

		const xTargets = vGap === 0 || vGap <= snapTol
			? [o.x + o.width + gap, o.x - width - gap, o.x, o.x + o.width - width]
			: [o.x, o.x + o.width - width];

		for (const tx of xTargets) {
			const clamped = clamp(tx, minX, maxX);
			const dist = Math.abs(rawX - clamped);
			if (dist > xTol) continue;
			const rect = {x: clamped, y: rawY, width, height};
			const collides = others.some(other => rectsOverlapGap(rect, other, gap));
			if ((!collides && bestXCollides) || (collides === bestXCollides && dist < bestDx)) {
				bestDx = dist;
				x = clamped;
				bestXCollides = collides;
			}
		}

		const yTargets = hGap === 0 || hGap <= snapTol
			? [o.y + o.height + gap, o.y - height - gap, o.y, o.y + o.height - height]
			: [o.y, o.y + o.height - height];

		for (const ty of yTargets) {
			const clamped = clamp(ty, minY, maxY);
			const dist = Math.abs(rawY - clamped);
			if (dist > yTol) continue;
			const rect = {x: rawX, y: clamped, width, height};
			const collides = others.some(other => rectsOverlapGap(rect, other, gap));
			if ((!collides && bestYCollides) || (collides === bestYCollides && dist < bestDy)) {
				bestDy = dist;
				y = clamped;
				bestYCollides = collides;
			}
		}
	}

	const snappedRect = {x, y, width, height};
	if (others.some(o => rectsOverlapGap(snappedRect, o, gap))) {
		const gridRect = {x: snapCoordinate(rawX, minX, maxX, gridStep), y, width, height};
		if (!others.some(o => rectsOverlapGap(gridRect, o, gap))) {
			return {x: gridRect.x, y};
		}
		const altRect = {x, y: snapCoordinate(rawY, minY, maxY, gridStep), width, height};
		if (!others.some(o => rectsOverlapGap(altRect, o, gap))) {
			return {x, y: altRect.y};
		}
	}

	return {x, y};
}
