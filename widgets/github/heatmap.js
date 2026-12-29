import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {VERTICAL, HORIZONTAL} from '../../compatibility.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {cornerSafePadding, widgetTypography} from '../../utils/widgetSize.js';
import {parseCssColor, cssColorToRgba} from '../../utils/colors.js';

const DAY_LABEL_ROWS = {1: 'Mon', 3: 'Wed', 5: 'Fri'};
const DAY_LABEL_ROWS_SHORT = {1: 'M', 3: 'W', 5: 'F'};
const GITHUB_DARK_GREENS = ['#39d353', '#26a641', '#006d32', '#0e4429'];
const GITHUB_LIGHT_GREENS = ['#216e39', '#30a14e', '#40c463', '#9be9a8'];
const MAX_WEEKS = 53;

export const EMPTY_CELL_COLOR = '#454545';

const monthNames = () => [
	_('Jan'), _('Feb'), _('Mar'), _('Apr'), _('May'), _('Jun'),
	_('Jul'), _('Aug'), _('Sep'), _('Oct'), _('Nov'), _('Dec'),
];

const translateDayRows = rows => {
	const labels = {
		Mon: _('Mon'),
		Wed: _('Wed'),
		Fri: _('Fri'),
		M: _('M'),
		W: _('W'),
		F: _('F'),
	};
	return Object.fromEntries(Object.entries(rows).map(([day, label]) => [day, labels[label] ?? label]));
};

export function contributionLevel(count) {
	if (count >= 10) return 4;
	if (count >= 6) return 3;
	if (count >= 3) return 2;
	if (count >= 1) return 1;
	return 0;
};

export function formatCount(n) {
	if (n >= 10000) return `${(n / 1000).toFixed(0)}k`;
	if (n >= 1000) return `${(n / 1000).toFixed(1).replace('.0', '')}k`;
	return String(n);
};

export function computeStats(byDate) {
	const today = GLib.DateTime.new_now_local();
	const todayKey = today.format('%Y-%m-%d');
	const todayCount = byDate.get(todayKey) ?? 0;

	let currentStreak = 0;
	let longestStreak = 0;
	let tempStreak = 0;

	const checkDate = GLib.DateTime.new_now_local();
	for (let i = 0; i < 365; i++) {
		const key = checkDate.add_days(-i).format('%Y-%m-%d');
		if ((byDate.get(key) ?? 0) > 0) {
			tempStreak++;
			if (tempStreak > longestStreak) longestStreak = tempStreak;
			if (i === 0 || currentStreak === i) currentStreak = tempStreak;
		} else {
			tempStreak = 0;
		};
	};

	return {todayCount, currentStreak, longestStreak};
};

function solveGridGeometry({
	contentW,
	matrixBudget,
	minCell,
	capMax,
	cellGap,
	dayLabelMode,
	rawDayFont,
	dayLabelRatio,
}) {
	const estDayWidth = (mode, cellSize) => {
		if (mode === 'none') return 0;
		const f = Math.min(rawDayFont, Math.max(7, cellSize));
		return Math.min(Math.floor(contentW * 0.18), Math.ceil(f * (mode === 'short' ? 1.25 : 2.35)));
	};

	const baseDayW = estDayWidth(dayLabelMode, capMax);
	const effectiveMode = (dayLabelMode !== 'none' && baseDayW < 10) ? 'none' : dayLabelMode;
	const initDayGap = effectiveMode === 'none' ? 0 : Math.max(3, Math.min(6, Math.round(capMax * 0.35)));
	const availGridW = Math.max(24, contentW - (effectiveMode === 'none' ? 0 : baseDayW + initDayGap));
	const minWeeks = availGridW < 70 ? 5
		: availGridW < 110 ? 8
			: availGridW < 160 ? 10
				: availGridW < 260 ? 14
					: 20;

	const maxByH = Math.floor((matrixBudget - 6 * cellGap) / 7);
	const maxByW = Math.floor((availGridW - (minWeeks - 1) * cellGap) / minWeeks);
	const topCandidate = Math.max(minCell, Math.min(capMax, maxByH, maxByW));

	let best = null;
	for (let c = topCandidate; c >= Math.max(minCell, topCandidate - 2); c--) {
		const gridH = 7 * c + 6 * cellGap;
		if (best && gridH < Math.floor(matrixBudget * 0.84)) break;
		const weeks = Math.max(minWeeks, Math.min(MAX_WEEKS, Math.floor((availGridW + cellGap) / (c + cellGap))));
		const gridW = weeks * c + (weeks - 1) * cellGap;
		const score = 0.55 * Math.min(1, gridW / availGridW) + 0.45 * Math.min(1, gridH / Math.max(1, matrixBudget));
		if (!best || score > best.score) {
			best = {cellSize: c, score};
		};
	};

	const cellSize = best ? best.cellSize : minCell;
	const dayFont = Math.min(rawDayFont, Math.max(7, cellSize));
	const finalDayW = effectiveMode === 'none'
		? 0
		: Math.min(Math.floor(contentW * 0.18), Math.ceil(dayFont * dayLabelRatio));
	const dayMode = finalDayW < 10 ? 'none' : effectiveMode;
	const dayGap = dayMode === 'none' ? 0 : Math.max(3, Math.min(6, Math.round(cellSize * 0.35)));
	const dayLabelsWidth = dayMode === 'none' ? 0 : finalDayW;
	const gutterW = dayLabelsWidth > 0 ? dayLabelsWidth + dayGap : 0;
	const gridAvailW = Math.max(24, contentW - gutterW);
	const weeks = Math.max(4, Math.min(MAX_WEEKS, Math.floor((gridAvailW + cellGap) / (cellSize + cellGap))));
	const gridW = weeks * cellSize + (weeks - 1) * cellGap;
	const gridH = 7 * cellSize + 6 * cellGap;

	return {cellSize, weeks, dayMode, dayFont, dayLabelsWidth, dayGap, gutterW, gridW, gridH};
};

export function computeGithubLayout(refW, refH, theme, useGreen, options = {}) {
	const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
	const isDark = theme?.dark !== false;
	const textColor = theme?.text ?? (isDark ? '#ffffff' : '#241f31');
	const mutedColor = theme?.muted ?? cssColorToRgba(textColor, isDark ? 0.65 : 0.62);
	const accentHex = theme?.accent || '#3584e4';
	const greenPalette = isDark ? GITHUB_DARK_GREENS : GITHUB_LIGHT_GREENS;
	const levelColors = useGreen
		? greenPalette
		: [
			cssColorToRgba(accentHex, 1.0),
			cssColorToRgba(accentHex, 0.76),
			cssColorToRgba(accentHex, 0.52),
			cssColorToRgba(accentHex, 0.28),
		];
	const emptyCellColor = isDark
		? (theme?.blur ? cssColorToRgba(textColor, 0.16) : '#393b40')
		: cssColorToRgba(textColor, theme?.blur ? 0.14 : 0.10);

	const singlePad = Number.isFinite(theme?.padding)
		? theme.padding
		: cornerSafePadding(refW, refH, theme?.radius ?? 26, theme?.stroke !== false);
	const borderInset = theme?.stroke !== false ? 1 : 0;
	const contentW = Math.max(48, refW - (singlePad + borderInset) * 2);
	const contentH = Math.max(48, refH - (singlePad + borderInset) * 2);
	const typo = widgetTypography(refW, refH, theme);
	const minSide = Math.min(refW, refH);
	const isTiny = contentW < 95 || contentH < 105;
	const isLarge = contentW >= 290 && contentH >= 245;

	const hasRemoveOverlay = Boolean(options?.editMode && !options?.isPreview);
	const topInset = singlePad + borderInset;
	const editRightReserve = hasRemoveOverlay ? Math.max(0, 50 - topInset) : 0;
	const editBottomY = hasRemoveOverlay ? Math.max(0, 44 - topInset) : 0;

	const stackedHeader = contentW < 215 && (contentH >= 105 || contentW < 105);
	const headerGap = isTiny ? 5 : (contentW < 190 ? 6 : 8);
	const maxHeaderTextH = Math.max(22, Math.floor(contentH * (stackedHeader ? 0.30 : 0.22)));
	const usernameFont = clamp(
		typo.title,
		9,
		stackedHeader
			? clamp(Math.floor(maxHeaderTextH * 0.42), 9, Math.min(26, Math.max(10, Math.floor(contentW * 0.16))))
			: clamp(Math.floor(maxHeaderTextH * 0.70), 9, Math.min(26, Math.max(10, Math.floor(contentW * 0.14))))
	);
	const badgeFont = clamp(
		typo.caption,
		8,
		clamp(Math.floor(Math.min(usernameFont * 0.90, contentH * 0.13, contentW * 0.12)), 8, 18)
	);
	const monthFont = clamp(typo.caption, 8, Math.min(16, Math.max(8, Math.floor(contentH * 0.08))));
	const footerFont = clamp(typo.caption, 8, Math.min(16, Math.max(8, Math.floor(contentH * 0.08))));
	const statFont = clamp(typo.body, 9, Math.min(20, Math.max(9, Math.floor(contentH * 0.075), Math.floor(contentW * 0.08))));
	const statValueFont = clamp(typo.subheading, 9, Math.min(22, Math.max(9, Math.floor(contentH * 0.085), Math.floor(contentW * 0.09))));
	const rawDayFont = clamp(typo.caption, 7, Math.min(14, Math.max(7, Math.floor(contentW * 0.07))));

	const usernameLineH = Math.ceil(usernameFont * 1.18);
	const badgeLineH = Math.ceil(badgeFont * 1.18);
	const avatarMax = stackedHeader ? clamp(usernameLineH + badgeLineH + 2, 18, 34) : clamp(Math.round(usernameLineH * 1.45), 18, 42);
	const avatar = clamp(Math.round(minSide * (isLarge ? 0.12 : 0.145)), 16, avatarMax);
	const headerH = stackedHeader
		? Math.max(avatar, usernameLineH + badgeLineH + 2)
		: Math.max(avatar, usernameLineH);
	const row2EditReserve = stackedHeader && hasRemoveOverlay && (usernameLineH + 2 < editBottomY)
		? editRightReserve
		: 0;
	const minInlineUserW = Math.min(72, Math.round(contentW * 0.34));
	const badgeAvailW = stackedHeader
		? Math.max(20, contentW - avatar - headerGap - row2EditReserve)
		: Math.max(20, contentW - avatar - headerGap * 2 - editRightReserve - minInlineUserW);

	const sectionSpacing = isTiny ? 4 : isLarge ? 8 : clamp(Math.round(contentH * 0.032), 5, 8);
	const cellGap = isTiny ? 1 : (isLarge ? 3 : 2);
	const minCell = isTiny ? 4 : 5;
	const capMax = isTiny ? 10 : contentW < 180 ? 13 : (isLarge ? 22 : 16);
	const minGridH = 7 * minCell + 6 * cellGap;

	let showFooter = contentH >= 105;
	let showMonth = contentH >= 105;
	const footerHFor = enabled => (enabled ? Math.ceil(footerFont * 1.2) : 0);
	const monthBottomMargin = 3;
	const monthHFor = enabled => (enabled ? Math.ceil(monthFont * 1.2) + monthBottomMargin : 0);

	const statRowPadV = clamp(Math.round(typo.scale * 5), 4, 9);
	const statRowH = Math.max(18, Math.ceil(Math.max(statFont, statValueFont) * 1.2) + statRowPadV * 2);
	const fullStatsH = statRowH * 3 + 12 + 2;
	const stripPadV = clamp(Math.round(contentH * 0.018), 3, 6);
	const stripStatsH = Math.ceil(statFont * 1.2) + Math.ceil(statValueFont * 1.2) + stripPadV * 2 + 2;

	const calcBudget = (hasMonth, hasFooter, statsH) => {
		const children = 2 + (statsH > 0 ? 1 : 0) + (hasFooter ? 1 : 0);
		const gaps = (children - 1) * sectionSpacing;
		return contentH - headerH - monthHFor(hasMonth) - footerHFor(hasFooter) - gaps - statsH;
	};

	let statsMode = 'none';
	if (contentH >= 105) {
		const budgetRows = calcBudget(showMonth, showFooter, fullStatsH);
		const cellIfRows = Math.floor((budgetRows - 6 * cellGap) / 7);
		const budgetStrip = calcBudget(showMonth, showFooter, stripStatsH);
		const cellIfStrip = Math.floor((budgetStrip - 6 * cellGap) / 7);
		if (contentW >= 180 && cellIfRows >= 11) {
			statsMode = 'rows';
		} else if (contentW >= 120 && cellIfStrip >= 9) {
			statsMode = 'strip';
		};
	};

	let activeStatsH = statsMode === 'rows' ? fullStatsH : statsMode === 'strip' ? stripStatsH : 0;
	let matrixBudget = calcBudget(showMonth, showFooter, activeStatsH);
	if (matrixBudget < minGridH && statsMode !== 'none') {
		statsMode = 'none';
		activeStatsH = 0;
		matrixBudget = calcBudget(showMonth, showFooter, 0);
	};
	if (matrixBudget < minGridH && showFooter) {
		showFooter = false;
		matrixBudget = calcBudget(showMonth, false, 0);
	};
	if (matrixBudget < minGridH && showMonth) {
		showMonth = false;
		matrixBudget = calcBudget(false, showFooter, 0);
	};
	matrixBudget = Math.max(minGridH, matrixBudget);

	const initialDayMode = (contentW < 95 || contentH < 95)
		? 'none'
		: contentW < 210
			? 'short'
			: 'full';
	const grid = solveGridGeometry({
		contentW,
		matrixBudget,
		minCell,
		capMax,
		cellGap,
		dayLabelMode: initialDayMode,
		rawDayFont,
		dayLabelRatio: initialDayMode === 'short' ? 1.25 : 2.35,
	});

	if (grid.weeks < 6 && showMonth) {
		showMonth = false;
	};

	let legendMode = 'none';
	if (showFooter) {
		const legendCellSize = clamp(Math.round(footerFont * 0.82), 5, 11);
		const compactLegendW = legendCellSize * 5 + 12 + 8;
		const fullLegendW = compactLegendW + Math.ceil(footerFont * 5.2);
		const minStatusW = Math.ceil(footerFont * 4.8);
		if (contentW - fullLegendW >= minStatusW) {
			legendMode = 'full';
		} else if (contentW - compactLegendW >= Math.ceil(footerFont * 4.2)) {
			legendMode = 'compact';
		};
	};

	const dayRows = grid.dayMode === 'short'
		? translateDayRows(DAY_LABEL_ROWS_SHORT)
		: grid.dayMode === 'full'
			? translateDayRows(DAY_LABEL_ROWS)
			: {};

	return {
		textColor,
		mutedColor,
		accentHex,
		levelColors,
		emptyCellColor,
		contentW,
		contentH,
		isTiny,
		isLarge,
		isMini: contentW < 200 || isTiny,
		stackedHeader,
		showMonth,
		showFooter,
		statsMode,
		legendMode,
		typo,
		layout: {
			avatar,
			headerGap,
			username: usernameFont,
			badge: badgeFont,
			badgeAvailW,
			editRightReserve,
			row2EditReserve,
			entryWidth: contentW,
			month: monthFont,
			footer: footerFont,
			footerFont,
			label: grid.dayFont,
			spacing: sectionSpacing,
			gap: cellGap,
			daysW: grid.dayLabelsWidth,
			dayGap: grid.dayGap,
			statFont,
			statValueFont,
			dayRows,
			maxWeeks: grid.weeks,
		},
		statRowPadV,
		stripPadV,
		cellSize: grid.cellSize,
		cellGap,
		dayLabelsWidth: grid.dayLabelsWidth,
		dayGap: grid.dayGap,
		gridW: grid.gridW,
		gridH: grid.gridH,
		totalMatrixW: grid.gutterW + grid.gridW,
		monthBottomMargin: showMonth ? monthBottomMargin : 0,
		weeks: grid.weeks,
	};
};

function traceRoundedRect(ctx, x, y, w, h, radius) {
	ctx.newSubPath();
	ctx.arc(x + radius, y + radius, radius, Math.PI, 1.5 * Math.PI);
	ctx.arc(x + w - radius, y + radius, radius, 1.5 * Math.PI, 2 * Math.PI);
	ctx.arc(x + w - radius, y + h - radius, radius, 2 * Math.PI, 2.5 * Math.PI);
	ctx.arc(x + radius, y + h - radius, radius, 2.5 * Math.PI, 3 * Math.PI);
	ctx.closePath();
};

export function createHeatmapView({
	metrics,
	useGreen,
	emptyCellColor,
	ownerActor,
}) {
	const {
		textColor, mutedColor, levelColors, showMonth, statsMode,
		layout, cellSize, cellGap, dayLabelsWidth, dayGap, gridW, gridH,
		totalMatrixW, monthBottomMargin, weeks,
	} = metrics;
	const cellEmptyColor = emptyCellColor ?? metrics.emptyCellColor ?? EMPTY_CELL_COLOR;

	const matrixBox = new St.BoxLayout({
		...VERTICAL,
		width: totalMatrixW,
		x_expand: true,
		y_expand: statsMode === 'none',
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
	});
	const monthLabelsRow = new St.Widget({
		width: gridW,
		visible: showMonth,
		x_align: Clutter.ActorAlign.START,
	});
	const matrixBody = new St.BoxLayout({
		...HORIZONTAL,
		width: totalMatrixW,
		x_align: Clutter.ActorAlign.START,
		x_expand: false,
		y_expand: false,
		style: `spacing: ${dayLabelsWidth > 0 ? dayGap : 0}px;`,
	});
	const dayLabelsColumn = new St.BoxLayout({
		...VERTICAL,
		visible: dayLabelsWidth > 0,
		style: `width: ${dayLabelsWidth}px;`,
	});
	const gridCanvas = new St.DrawingArea({
		width: gridW,
		height: gridH,
		x_expand: false,
		y_expand: false,
	});

	matrixBody.add_child(dayLabelsColumn);
	matrixBody.add_child(gridCanvas);
	matrixBox.add_child(monthLabelsRow);
	matrixBox.add_child(matrixBody);

	const geometry = {size: 0, gap: 0, dataKey: '', cells: []};
	const parsedColorCache = new Map();

	gridCanvas.connectObject('repaint', canvas => {
		const {size, cells} = geometry;
		if (size <= 0) return;
		const ctx = canvas.get_context();
		const [cw, ch] = canvas.get_surface_size();
		const radius = Math.max(1, Math.min(2.8, size * 0.22));
		for (const cell of cells) {
			if (cell.x + size > cw + 0.5 || cell.y + size > ch + 0.5) continue;
			let c = parsedColorCache.get(cell.color);
			if (!c) {
				c = parseCssColor(cell.color);
				if (parsedColorCache.size >= 32) parsedColorCache.clear();
				parsedColorCache.set(cell.color, c);
			};
			ctx.setSourceRGBA(c.r, c.g, c.b, c.a !== undefined ? c.a : 1);
			traceRoundedRect(ctx, cell.x, cell.y, size, size, radius);
			ctx.fill();
		};
		ctx.$dispose();
	}, ownerActor);

	const renderMonthLabels = (weeksToRender, startUnix) => {
		if (!showMonth) return;
		const pitch = cellSize + cellGap;
		const gutterW = dayLabelsWidth > 0 ? dayLabelsWidth + dayGap : 0;
		monthLabelsRow.destroy_all_children();
		const monthH = Math.ceil(layout.month * 1.2);
		monthLabelsRow.style = `margin-left: ${gutterW}px; height: ${monthH}px; margin-bottom: ${monthBottomMargin}px;`;

		let curMonth = -1;
		let lastLabelEnd = -50;
		const estimatedLabelWidth = Math.max(20, Math.round(layout.month * 2.1));
		const minLabelSpacing = Math.max(14, Math.round(layout.month * 1.4));

		for (let w = 0; w < weeksToRender; w++) {
			const weekStartUnix = startUnix + w * 7 * 86400;
			for (let d = 0; d < 7; d++) {
				const dt = GLib.DateTime.new_from_unix_local(weekStartUnix + d * 86400);
				const month = dt.get_month() - 1;
				if (month === curMonth) continue;

				const xPos = w * pitch;
				if (xPos < lastLabelEnd + minLabelSpacing) continue;
				if (xPos + estimatedLabelWidth > gridW) break;

				curMonth = month;
				const lbl = new St.Label({
					style_class: 'widget-github-secondary',
					text: monthNames()[month],
					x_align: Clutter.ActorAlign.START,
					y_align: Clutter.ActorAlign.CENTER,
					style: `font-size: ${layout.month}px; color: ${mutedColor};`,
				});
				lbl.translation_x = xPos;
				monthLabelsRow.add_child(lbl);
				lastLabelEnd = xPos + estimatedLabelWidth;
				break;
			};
		};
	};

	const renderDayLabels = () => {
		if (dayLabelsWidth <= 0) return;
		dayLabelsColumn.destroy_all_children();
		dayLabelsColumn.style = `width: ${dayLabelsWidth}px; spacing: ${cellGap}px;`;
		for (let row = 0; row < 7; row++) {
			const slot = new St.Widget({
				layout_manager: new Clutter.BinLayout(),
				width: dayLabelsWidth,
				height: cellSize,
			});
			if (layout.dayRows[row]) {
				const lbl = new St.Label({
					style_class: 'widget-github-day-label',
					text: layout.dayRows[row],
					x_align: Clutter.ActorAlign.END,
					y_align: Clutter.ActorAlign.CENTER,
					style: `font-size: ${layout.label}px; line-height: 1em; color: ${mutedColor};`,
				});
				const clutterText = lbl.get_clutter_text();
				if (clutterText) clutterText.ellipsize = Pango.EllipsizeMode.NONE;
				slot.add_child(lbl);
			};
			dayLabelsColumn.add_child(slot);
		};
	};

	const renderMatrix = byDate => {
		const dataKey = `${cellSize}|${cellGap}|${weeks}|${useGreen}|${gridW}`;
		if (dataKey === geometry.dataKey && !byDate) return;
		const map = byDate || new Map();

		renderDayLabels();
		const today = GLib.DateTime.new_now_local();
		const daysInGrid = weeks * 7;
		const gridEnd = today.add_days(6 - (today.get_day_of_week() % 7));
		const alignedStart = gridEnd.add_days(-(daysInGrid - 1));

		renderMonthLabels(weeks + 1, alignedStart.to_unix());

		const cells = [];
		for (let i = 0; i < daysInGrid; i++) {
			const date = alignedStart.add_days(i);
			if (date.compare(today) > 0) break;
			const level = contributionLevel(map.get(date.format('%Y-%m-%d')) ?? 0);
			cells.push({
				x: Math.floor(i / 7) * (cellSize + cellGap),
				y: (date.get_day_of_week() % 7) * (cellSize + cellGap),
				color: level === 0 ? cellEmptyColor : levelColors[4 - level],
			});
		};

		geometry.size = cellSize;
		geometry.gap = cellGap;
		geometry.dataKey = dataKey;
		geometry.cells = cells;

		gridCanvas.set_width(Math.max(1, gridW));
		gridCanvas.set_height(Math.max(1, gridH));
		gridCanvas.queue_repaint();
	};

	const destroy = () => {
		gridCanvas.disconnectObject(ownerActor);
		geometry.cells = [];
		parsedColorCache.clear();
	};

	return {actor: matrixBox, renderMatrix, destroy};
};

function configureSingleLine(labelWidget, ellipsize = Pango.EllipsizeMode.END) {
	labelWidget.clutter_text.line_wrap = false;
	labelWidget.clutter_text.single_line_mode = true;
	labelWidget.clutter_text.ellipsize = ellipsize;
};

export function createStatsView(metrics) {
	const {
		textColor, mutedColor, accentHex, statsMode, contentW, layout,
		statRowPadV = 6, stripPadV = 4,
	} = metrics;
	if (statsMode === 'none') return null;

	const statsBox = new St.BoxLayout({
		...(statsMode === 'strip' ? HORIZONTAL : VERTICAL),
		x_expand: true,
		style_class: 'widget-github-stats',
		...(statsMode === 'strip' ? {style: 'spacing: 6px;'} : {}),
	});

	const renderStats = ({todayCount, currentStreak, longestStreak}) => {
		statsBox.destroy_all_children();
		const accentRgb = parseCssColor(accentHex);
		const accentBytes = `${Math.round(accentRgb.r * 255)},${Math.round(accentRgb.g * 255)},${Math.round(accentRgb.b * 255)}`;
		const chipBg = `background-color: rgba(${accentBytes}, 0.09);`;
		const statFont = layout.statFont;
		const statValueFont = layout.statValueFont;

		if (statsMode === 'strip') {
			const compactItems = contentW >= 180
				? [
					{label: _('Today'), value: String(todayCount)},
					{label: _('Streak'), value: `${currentStreak}d`},
					{label: _('Best'), value: `${longestStreak}d`},
				]
				: [
					{label: _('Today'), value: String(todayCount)},
					{label: _('Streak'), value: `${currentStreak}d`},
				];
			const stripPadH = Math.max(6, Math.round(stripPadV * 2));
			for (const item of compactItems) {
				const chip = new St.BoxLayout({
					...VERTICAL,
					x_expand: true,
					style_class: 'widget-github-stat-chip',
					style: `${chipBg} padding: ${stripPadV}px ${stripPadH}px;`,
				});
				const lbl = new St.Label({
					style_class: 'widget-github-stat-label',
					text: item.label,
					x_align: Clutter.ActorAlign.CENTER,
					style: `color: ${mutedColor}; font-size: ${statFont}px;`,
				});
				const val = new St.Label({
					style_class: 'widget-github-stat-value',
					text: item.value,
					x_align: Clutter.ActorAlign.CENTER,
					style: `color: ${textColor}; font-size: ${statValueFont}px;`,
				});
				configureSingleLine(lbl);
				configureSingleLine(val, Pango.EllipsizeMode.NONE);
				chip.add_child(lbl);
				chip.add_child(val);
				statsBox.add_child(chip);
			};
			return;
		};

		const statPadH = Math.max(8, Math.round(statRowPadV * 2));
		const statBg = `${chipBg} padding: ${statRowPadV}px ${statPadH}px;`;
		const statsData = [
			{icon: 'emoji-recent-symbolic', label: _('Today'), value: String(todayCount)},
			{icon: 'media-playlist-consecutive-symbolic', label: _('Current streak'), value: `${currentStreak}d`},
			{icon: 'starred-symbolic', label: _('Longest streak'), value: `${longestStreak}d`},
		];
		const statIconSize = Math.max(12, Math.round(statFont * 0.9));

		for (const stat of statsData) {
			const row = new St.BoxLayout({
				...HORIZONTAL,
				x_expand: true,
				style_class: 'widget-github-stat-row',
				style: statBg,
			});
			row.add_child(new St.Icon({
				icon_name: stat.icon,
				icon_size: statIconSize,
				style: `color: ${accentHex};`,
				y_align: Clutter.ActorAlign.CENTER,
			}));
			const statLabel = new St.Label({
				style_class: 'widget-github-stat-label',
				text: stat.label,
				x_expand: true,
				y_align: Clutter.ActorAlign.CENTER,
				style: `color: ${mutedColor}; font-size: ${statFont}px;`,
			});
			configureSingleLine(statLabel);
			row.add_child(statLabel);
			const valueLabel = new St.Label({
				style_class: 'widget-github-stat-value',
				text: stat.value,
				y_align: Clutter.ActorAlign.CENTER,
				style: `color: ${textColor}; font-size: ${statValueFont}px;`,
			});
			configureSingleLine(valueLabel, Pango.EllipsizeMode.NONE);
			row.add_child(valueLabel);
			statsBox.add_child(row);
		};
	};

	return {actor: statsBox, renderStats};
};
