import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {VERTICAL, HORIZONTAL} from '../../compatibility.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {cornerSafePadding, widgetTypography} from '../../utils/widgetSize.js';
import {parseCssColor, cssColorToRgba} from '../../utils/colors.js';

const DAY_LABEL_ROWS = {1: 'Mon', 3: 'Wed', 5: 'Fri'};
const DAY_LABEL_ROWS_MINI = {1: 'M', 3: 'W', 5: 'F'};
const WIDGET_PADDING = 16;
const GITHUB_GREEN_COLORS = ['#39d353', '#26a641', '#006d32', '#0e4429'];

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

export function computeGithubLayout(refW, refH, theme, useGreen) {
	const textColor = theme.text;
	const accentHex = theme.accent || '#3584e4';
	const levelColors = useGreen
		? GITHUB_GREEN_COLORS
		: [
			cssColorToRgba(accentHex, 1.0),
			cssColorToRgba(accentHex, 0.75),
			cssColorToRgba(accentHex, 0.50),
			cssColorToRgba(accentHex, 0.25),
		];

	const singlePad = Number.isFinite(theme?.padding)
		? theme.padding
		: cornerSafePadding(refW, refH, theme?.radius ?? 26, theme?.stroke !== false);
	const pad = singlePad * 2 + (theme?.stroke !== false ? 2 : 0);
	const contentW = Math.max(48, refW - pad);
	const contentH = Math.max(48, refH - pad);
	const isTiny = refW < 115 || refH < 125;
	const isMini = isTiny || refW < 200;
	const isLarge = refW >= 340 && refH >= 285;
	const isWide = refW / Math.max(1, refH) >= 1.85;
	const minSide = Math.min(refW, refH);
	const typo = widgetTypography(refW, refH, theme);
	const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

	const layout = isTiny
		? {
			avatar: clamp(Math.round(minSide * 0.17), 16, 22),
			username: Math.min(typo.title, 14),
			badge: typo.caption,
			label: typo.caption,
			entryWidth: clamp(Math.round(contentW * 0.62), 36, Math.max(36, contentW - 28)),
			footer: 0, month: 0, spacing: 3, gap: 1, daysW: 0,
			footerFont: 0, statFont: typo.body, statValueFont: typo.subheading, dayRows: {},
			maxWeeks: isWide ? 28 : 16,
		}
		: isMini
			? {
				avatar: clamp(Math.round(24 * typo.scale), 22, 32),
				username: typo.title,
				badge: typo.caption,
				label: typo.caption,
				entryWidth: clamp(Math.round(contentW * 0.6), 72, Math.max(72, contentW - 36)),
				footer: 0, month: 0, spacing: 5, gap: 2, daysW: 24,
				footerFont: typo.caption, statFont: typo.body, statValueFont: typo.subheading,
				dayRows: translateDayRows(DAY_LABEL_ROWS_MINI), maxWeeks: 18,
			}
			: isLarge
				? {
					avatar: clamp(Math.round(30 * typo.scale), 30, 48),
					username: typo.title,
					badge: typo.caption,
					label: typo.caption,
					entryWidth: clamp(Math.round(minSide * 0.42), 140, Math.max(140, contentW - 56)),
					footer: clamp(Math.round(typo.caption * 1.15), 14, 22),
					month: typo.caption,
					spacing: 8, gap: 3,
					daysW: clamp(Math.round(minSide * 0.07), 28, 44),
					footerFont: typo.caption,
					statFont: typo.body,
					statValueFont: typo.subheading,
					dayRows: translateDayRows(DAY_LABEL_ROWS), maxWeeks: 30,
				}
				: {
					avatar: clamp(Math.round(26 * typo.scale), 24, 34),
					username: typo.title,
					badge: typo.caption,
					label: typo.caption,
					entryWidth: clamp(Math.round(contentW * 0.55), 100, Math.max(100, contentW - 44)),
					footer: typo.caption,
					month: typo.caption,
					spacing: 6, gap: 2, daysW: 28,
					footerFont: typo.caption, statFont: typo.body, statValueFont: typo.subheading,
					dayRows: translateDayRows(DAY_LABEL_ROWS), maxWeeks: isWide ? 40 : 24,
				};

	const cellGap = layout.gap;
	const dayLabelsWidth = layout.daysW;
	const showStats = isLarge;
	const showFooter = !isMini && refH >= 155;
	const monthBottomMargin = isMini ? 0 : 4;
	const childCount = 2 + (showStats ? 1 : 0) + (showFooter ? 1 : 0);
	const mainGaps = Math.max(0, childCount - 1) * layout.spacing;
	const statRowPadV = Math.max(4, Math.round(typo.scale * 5));
	const statRowH = Math.max(16, Math.ceil(Math.max(layout.statFont, layout.statValueFont) * 1.35) + statRowPadV * 2);
	const statsBudget = showStats ? (statRowH * 3 + 16) : 0;
	const headerH = Math.max(layout.avatar, Math.ceil(layout.username * 1.3));
	const monthH = layout.month > 0 ? Math.ceil(layout.month * 1.3) : 0;
	const footerH = showFooter ? Math.max(layout.footer, Math.ceil(layout.footerFont * 1.3)) : 0;
	const matrixBudget = Math.max(28, contentH - headerH - monthH - footerH -
		monthBottomMargin - mainGaps - statsBudget);
	const matrixBodyGap = isTiny ? 0 : isMini ? 6 : 0;
	const availableGridWidth = Math.max(28, contentW - dayLabelsWidth - matrixBodyGap);
	const narrowCellCap = availableGridWidth < 130 ? Math.max(5, Math.floor((availableGridWidth - 9 * cellGap) / 10)) : 16;
	const cellMax = isLarge ? 20 : narrowCellCap;
	const cellSize = Math.max(3, Math.min(cellMax, Math.floor((matrixBudget - 6 * cellGap) / 7)));
	const weeks = Math.max(4, Math.min(layout.maxWeeks,
		Math.floor((availableGridWidth + cellGap) / (cellSize + cellGap))));

	return {
		textColor,
		accentHex,
		levelColors,
		contentW,
		isTiny,
		isMini,
		isLarge,
		typo,
		layout,
		statRowPadV,
		cellSize,
		cellGap,
		dayLabelsWidth,
		monthBottomMargin,
		weeks,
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
	bgColor,
	emptyCellColor = EMPTY_CELL_COLOR,
	ownerActor,
}) {
	const {
		textColor, levelColors, contentW, isMini, isLarge,
		layout, cellSize, cellGap, dayLabelsWidth, monthBottomMargin, weeks,
	} = metrics;

	const matrixBox = new St.BoxLayout({
		...VERTICAL,
		x_expand: true,
		y_expand: !isLarge,
	});
	const monthLabelsRow = new St.Widget({x_align: Clutter.ActorAlign.START});
	const matrixBody = new St.BoxLayout({
		...HORIZONTAL,
		x_align: Clutter.ActorAlign.FILL,
		x_expand: true,
		y_expand: !isLarge,
		style: `spacing: ${isMini ? 6 : 0}px;`,
	});
	const dayLabelsColumn = new St.BoxLayout({
		...VERTICAL,
		style: `width: ${dayLabelsWidth}px;`,
	});
	const gridCanvas = new St.DrawingArea({
		x_expand: false,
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
		const radius = isMini ? 1.2 : 2.5;
		for (const cell of cells) {
			if (cell.x + size > cw || cell.y + size > ch) continue;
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
		if (isMini) return;
		const pitch = cellSize + cellGap;
		monthLabelsRow.destroy_all_children();
		const monthH = Math.ceil(layout.month * 1.3);
		monthLabelsRow.style = `margin-left: ${dayLabelsWidth}px; height: ${monthH}px; margin-bottom: ${monthBottomMargin}px;`;

		let curMonth = -1;
		let lastLabelEnd = -50;
		const estimatedLabelWidth = Math.max(24, Math.round(layout.month * 2.5));
		const minLabelSpacing = Math.max(16, Math.round(layout.month * 1.6));

		for (let w = 0; w < weeksToRender; w++) {
			const weekStartUnix = startUnix + w * 7 * 86400;
			for (let d = 0; d < 7; d++) {
				const dt = GLib.DateTime.new_from_unix_local(weekStartUnix + d * 86400);
				const month = dt.get_month() - 1;
				if (month === curMonth) continue;

				const xPos = w * pitch;
				if (xPos < lastLabelEnd + minLabelSpacing) continue;
				if (dayLabelsWidth + xPos + estimatedLabelWidth > contentW) break;

				curMonth = month;
				const lbl = new St.Label({
					style_class: 'widget-github-secondary',
					text: monthNames()[month],
					x_align: Clutter.ActorAlign.START,
					y_align: Clutter.ActorAlign.CENTER,
					style: `font-size: ${layout.month}px; color: ${textColor};`,
				});
				lbl.translation_x = xPos;
				monthLabelsRow.add_child(lbl);
				lastLabelEnd = xPos + estimatedLabelWidth;
				break;
			};
		};
	};

	const renderDayLabels = () => {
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
					style_class: 'widget-github-secondary',
					text: layout.dayRows[row],
					y_align: Clutter.ActorAlign.CENTER,
					style: `font-size: ${layout.label}px; color: ${textColor};`,
				});
				const clutterText = lbl.get_clutter_text();
				if (clutterText) clutterText.ellipsize = Pango.EllipsizeMode.NONE;
				slot.add_child(lbl);
			};
			dayLabelsColumn.add_child(slot);
		};
	};

	const renderMatrix = byDate => {
		const dataKey = `${cellSize}|${cellGap}|${weeks}|${useGreen}|${contentW}`;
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
				color: level === 0 ? emptyCellColor : levelColors[4 - level],
			});
		};

		geometry.size = cellSize;
		geometry.gap = cellGap;
		geometry.dataKey = dataKey;
		geometry.cells = cells;

		gridCanvas.set_width(Math.max(1, weeks * (cellSize + cellGap) - cellGap));
		gridCanvas.set_height(Math.max(1, 7 * (cellSize + cellGap) - cellGap));
		gridCanvas.queue_repaint();
	};

	const destroy = () => {
		gridCanvas.disconnectObject(ownerActor);
		geometry.cells = [];
		parsedColorCache.clear();
	};

	return {actor: matrixBox, renderMatrix, destroy};
};

export function createStatsView(metrics) {
	const {textColor, accentHex, typo, layout, statRowPadV = 6} = metrics;
	const statsBox = new St.BoxLayout({
		...VERTICAL,
		x_expand: true,
		style_class: 'widget-github-stats',
	});

	const renderStats = ({todayCount, currentStreak, longestStreak}) => {
		statsBox.destroy_all_children();
		const accentRgb = parseCssColor(accentHex);
		const accentBytes = `${Math.round(accentRgb.r * 255)},${Math.round(accentRgb.g * 255)},${Math.round(accentRgb.b * 255)}`;
		const statPadH = Math.max(8, Math.round(statRowPadV * 2));
		const statBg = `background-color: rgba(${accentBytes},0.08); padding: ${statRowPadV}px ${statPadH}px;`;
		const statsData = [
			{icon: 'emoji-recent-symbolic', label: _('Today'), value: String(todayCount)},
			{icon: 'media-playlist-consecutive-symbolic', label: _('Current streak'), value: `${currentStreak}d`},
			{icon: 'starred-symbolic', label: _('Longest streak'), value: `${longestStreak}d`},
		];
		const statFont = layout.statFont || typo.body;
		const statValueFont = layout.statValueFont || typo.subheading;
		const statIconSize = Math.max(13, Math.round(statFont * 0.9));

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
				style: `color: ${textColor}; font-size: ${statFont}px;`,
			});
			statLabel.clutter_text.line_wrap = false;
			statLabel.clutter_text.single_line_mode = true;
			statLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
			row.add_child(statLabel);
			const valueLabel = new St.Label({
				style_class: 'widget-github-stat-value',
				text: stat.value,
				y_align: Clutter.ActorAlign.CENTER,
				style: `color: ${textColor}; font-size: ${statValueFont}px;`,
			});
			valueLabel.clutter_text.line_wrap = false;
			valueLabel.clutter_text.single_line_mode = true;
			row.add_child(valueLabel);
			statsBox.add_child(row);
		};
	};

	return {actor: statsBox, renderStats};
};
