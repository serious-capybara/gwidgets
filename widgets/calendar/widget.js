import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {surfaceStyle} from '../../utils/widget.js';
import {SUPPORTED_RATIOS, cornerSafePadding, widgetTypography} from '../../utils/widgetSize.js';
import {HORIZONTAL, VERTICAL, boxOrientation} from '../../compatibility.js';
import * as EventsWidget from '../events/widget.js';

export const type = 'calendar';
export const label = 'Calendar';
export const stylesheet = 'widgets/calendar/stylesheet.css';
export const appIds = ['org.gnome.Calendar.desktop'];
export const defaultSize = '1:1';
export const supportedSizes = SUPPORTED_RATIOS;


function clamp(value, minimum, maximum) {
	return Math.max(minimum, Math.min(maximum, value));
};

function formatMonth(date) {
	return date.toLocaleDateString(undefined, {
		month: 'long',
		year: 'numeric',
	});
};

function localeCalendarInfo() {
	const localeName = Intl.DateTimeFormat().resolvedOptions().locale;
	let weekend = new Set([0, 6]);

	try {
		const locale = new Intl.Locale(localeName);
		const info = typeof locale.getWeekInfo === 'function'
			? locale.getWeekInfo()
			: locale.weekInfo;

		if (info) {
			const localeWeekend = (info.weekend ?? []).map(day => Number(day) % 7);
			if (localeWeekend.length > 0) {
				weekend = new Set(localeWeekend);
			};

			if (Number.isFinite(Number(info.firstDay))) return {firstDay: Number(info.firstDay) % 7, weekend};
		};
	} catch (_error) {
	};

	const shellFirstDay = Number(Shell.util_get_week_start());

	return {
		firstDay: Number.isInteger(shellFirstDay) && shellFirstDay >= 0 && shellFirstDay <= 6
			? shellFirstDay
			: 1,
		weekend,
	};
};

function weekdayLabels(firstDay) {
	const referenceDate = new Date(2024, 0, 1);
	const referenceDay = referenceDate.getDay();
	const formatter = new Intl.DateTimeFormat(undefined, {weekday: 'narrow'});

	return Array.from({length: 7}, (_unused, column) => {
		const nativeDay = (firstDay + column) % 7;
		const date = new Date(referenceDate);

		date.setDate(referenceDate.getDate() + (nativeDay - referenceDay + 7) % 7);
		return {nativeDay, text: formatter.format(date)};
	});
};

function calendarCell(text, labelStyle, cellStyle, createLabel, width, height, highlightSize, labelClass = '') {
	const cell = new St.Bin({
		style_class: 'widget-calendar-cell',
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
		x_expand: false,
		y_expand: false,
	});
	const labelActor = createLabel(text, `widget-calendar-day ${labelClass}`.trim(), labelStyle);

	labelActor.x_expand = false;
	labelActor.x_align = Clutter.ActorAlign.CENTER;
	labelActor.y_align = Clutter.ActorAlign.CENTER;
	cell.set_size(width, height);

	if (cellStyle) {
		const highlight = new St.Bin({
			style_class: 'widget-calendar-today',
			style: cellStyle,
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
		});

		highlight.set_size(highlightSize, highlightSize);
		highlight.set_child(labelActor);
		cell.set_child(highlight);
	} else {
		cell.set_child(labelActor);
	};

	return cell;
};

function layoutForDimensions(contentWidth, contentHeight, weekCount, showMonth = true, theme = null, refWidth = contentWidth, refHeight = contentHeight) {
	const safeW = Math.max(84, contentWidth);
	const safeH = Math.max(76, contentHeight);
	const aspect = safeW / safeH;
	const compact = safeW < 155 || safeH < 130;
	const large = safeW >= 310 && safeH >= 310;
	const tall = aspect < 0.78;
	const rowCount = weekCount + 1;
	const gap = clamp(Math.round(Math.min(safeW / 95, safeH / 85)), 1, large ? 5 : 3);
	const typo = widgetTypography(refWidth, refHeight, theme);
	const monthFont = clamp(typo.title, 8, Math.max(10, Math.round(safeH / 7)));
	const monthHeight = showMonth ? Math.ceil(monthFont * 1.28) : 0;
	const gridHeight = Math.max(rowCount * 10, safeH - monthHeight - (showMonth ? gap : 0));
	const cellWidth = clamp(Math.floor((safeW - gap * 6) / 7), 10, 68);
	const cellHeight = clamp(Math.floor((gridHeight - gap * (rowCount - 1)) / rowCount), 10, tall ? 62 : 56);
	const glyphSize = Math.min(cellWidth, cellHeight);
	const dayFont = clamp(Math.min(typo.body, Math.floor(glyphSize * (compact ? 0.64 : 0.66))), 8, large ? 28 : 22);
	const weekdayFont = clamp(Math.min(typo.caption, dayFont - 1), 7, large ? 22 : 18);
	const highlightSize = clamp(Math.round(glyphSize * 0.94), 9, large ? 42 : 34);

	return {cellWidth, cellHeight, dayFont, weekdayFont, monthFont, gap, highlightSize};
};

function singleLineLabel(labelWidget, align = Clutter.ActorAlign.START) {
	labelWidget.x_expand = false;
	labelWidget.x_align = align;
	labelWidget.clutter_text.line_wrap = false;
	labelWidget.clutter_text.single_line_mode = true;
	labelWidget.clutter_text.ellipsize = Pango.EllipsizeMode.END;
};

export function style(theme) {
	return surfaceStyle(theme);
};

export function render(context) {
	const {body, refresh, isPreview = false} = context;
	if (!isPreview) {
		watchCalendarDay(body, refresh);
	};
	renderCalendar(context);
};

function secondsUntilMidnight(now = new Date()) {
	const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
	return Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000));
};

function watchCalendarDay(body, refresh) {
	let renderedDate = new Date().toDateString();
	let timerId = 0;
	let sleepSubId = 0;
	let destroyed = false;

	const checkDate = (reschedule = false) => {
		if (destroyed) return;
		const today = new Date().toDateString();
		if (today !== renderedDate) {
			renderedDate = today;
			if (timerId) {
				GLib.Source.remove(timerId);
				timerId = 0;
			};
			refresh?.();
			return;
		};
		if (reschedule || !timerId) {
			scheduleMidnight();
		};
	};

	const scheduleMidnight = () => {
		if (destroyed) return;
		if (timerId) {
			GLib.Source.remove(timerId);
		};
		timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, secondsUntilMidnight(), () => {
			timerId = 0;
			checkDate(true);
			return GLib.SOURCE_REMOVE;
		});
	};

	scheduleMidnight();

	body.connectObject('notify::mapped', () => {
		if (body.mapped) {
			checkDate(false);
		};
	}, body);

	try {
		sleepSubId = Gio.DBus.system.signal_subscribe(
			'org.freedesktop.login1', 'org.freedesktop.login1.Manager', 'PrepareForSleep',
			'/org/freedesktop/login1', null, Gio.DBusSignalFlags.NONE,
			(_conn, _sender, _path, _iface, _signal, params) => {
				const [goingToSleep] = params.deep_unpack();
				if (!goingToSleep) {
					checkDate(true);
				};
			}
		);
	} catch {
		sleepSubId = 0;
	};

	body.connectObject('destroy', () => {
		destroyed = true;
		if (timerId) {
			GLib.Source.remove(timerId);
			timerId = 0;
		};
		if (sleepSubId) {
			try {
				Gio.DBus.system.signal_unsubscribe(sleepSubId);
			} catch {
				// System bus may already be unavailable during shutdown
			};
			sleepSubId = 0;
		};
	}, body);
};

function renderCalendar({body, createLabel, theme, sizeForWidget, widget, isPreview = false}) {
	const now = new Date();
	const year = now.getFullYear();
	const month = now.getMonth();
	const today = now.getDate();
	const [widgetWidth, widgetHeight] = sizeForWidget ? sizeForWidget(widget) : [216, 216];
	const singlePad = Number.isFinite(theme?.padding)
		? theme.padding
		: cornerSafePadding(widgetWidth, widgetHeight, theme?.radius ?? 26, theme?.stroke !== false);
	const padTotal = singlePad * 2 + (theme?.stroke !== false ? 2 : 0);
	const contentWidth = Math.max(56, widgetWidth - padTotal);
	const contentHeight = Math.max(56, widgetHeight - padTotal);
	const typo = widgetTypography(widgetWidth, widgetHeight, theme);

	if (widgetWidth < 120 || widgetHeight < 130) {
		const wideMini = contentWidth / contentHeight >= 1.55;
		const card = new St.BoxLayout({
			...(wideMini ? HORIZONTAL : VERTICAL),
			x_expand: true,
			y_expand: true,
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
			style: `spacing: ${wideMini ? 10 : 2}px;`,
		});
		const dFont = clamp(Math.round(Math.min(contentWidth, contentHeight) * (wideMini ? 0.46 : 0.40) * Math.min(1.2, typo.scale)), 22, 54);
		const mFont = clamp(typo.subheading, 8, Math.max(10, Math.round(contentHeight * 0.16)));
		const monthText = now.toLocaleDateString(undefined, {month: 'short', weekday: 'short'}).toUpperCase();
		const mLabel = createLabel(monthText, 'widget-calendar-feature-weekday',
			`color: ${theme.accent}; font-size: ${mFont}px;`);
		singleLineLabel(mLabel, wideMini ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER);
		const dLabel = createLabel(String(today), 'widget-calendar-feature-date',
			`color: ${theme.text}; font-size: ${dFont}px; font-weight: 800;`);
		singleLineLabel(dLabel, Clutter.ActorAlign.CENTER);
		if (wideMini) {
			card.add_child(dLabel);
			const metaCol = new St.BoxLayout({...VERTICAL, y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 2px;'});
			metaCol.add_child(mLabel);
			const fullMonth = createLabel(formatMonth(now), 'widget-calendar-day',
				`color: ${theme.muted}; font-size: ${clamp(typo.body, 8, 16)}px;`);
			singleLineLabel(fullMonth, Clutter.ActorAlign.START);
			metaCol.add_child(fullMonth);
			card.add_child(metaCol);
		} else {
			card.add_child(mLabel);
			card.add_child(dLabel);
		};
		body.add_child(card);
		return;
	};

	const days = new Date(year, month + 1, 0).getDate();
	const {firstDay, weekend} = localeCalendarInfo();
	const start = (new Date(year, month, 1).getDay() - firstDay + 7) % 7;
	const weekCount = Math.ceil((start + days) / 7);
	const aspect = widgetWidth / Math.max(1, widgetHeight);
	const split = widgetWidth >= 340 && widgetHeight >= 150 && aspect >= 1.45;
	const mediumSplit = split && widgetHeight >= 175 && widgetWidth >= 420;
	const columnGap = 12;
	const sidebarWidth = split
		? mediumSplit
			? Math.floor((contentWidth - columnGap) / 2)
			: clamp(Math.round(contentWidth * 0.32), 100, Math.min(220, Math.floor(contentWidth * 0.42)))
		: 0;
	const gridWidth = split ? Math.max(84, contentWidth - sidebarWidth - columnGap) : contentWidth;
	const layout = layoutForDimensions(gridWidth, contentHeight, weekCount, !split || mediumSplit, theme, widgetWidth, widgetHeight);
	const weekendText = theme.dark ? 'rgba(255, 255, 255, 0.55)' : '#787680';
	const monthLabel = createLabel(
		mediumSplit ? now.toLocaleDateString(undefined, {month: 'long'}) : formatMonth(now),
		'widget-calendar-month',
		`color: ${theme.text}; font-size: ${layout.monthFont}px;`);
	singleLineLabel(monthLabel, Clutter.ActorAlign.START);
	monthLabel.set_style(`${monthLabel.style} max-width: ${split && !mediumSplit ? sidebarWidth : gridWidth}px;`);

	const content = new St.BoxLayout({
		...boxOrientation(!split),
		style_class: `widget-calendar-content${mediumSplit ? ' widget-calendar-content-medium-split' : split ? ' widget-calendar-content-split' : ''}`,
		x_align: Clutter.ActorAlign.FILL,
		y_align: mediumSplit ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
		x_expand: true,
		y_expand: true,
		...(!split ? {style: `spacing: ${layout.gap}px;`} : {}),
	});
	const grid = new St.BoxLayout({
		...VERTICAL,
		style_class: 'widget-calendar-grid',
		x_align: mediumSplit ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER,
		...(mediumSplit ? {width: gridWidth} : {}),
		style: `spacing: ${layout.gap}px;`,
	});
	const weekdays = weekdayLabels(firstDay);
	const weekdayRow = new St.BoxLayout({
		style_class: 'widget-calendar-row',
		style: `spacing: ${layout.gap}px;`,
	});
	let day = 1;

	if (split) {
		const dateColumn = new St.BoxLayout({
			...VERTICAL,
			width: sidebarWidth,
			y_align: mediumSplit ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
			y_expand: mediumSplit,
			style_class: 'widget-calendar-date-column',
		});
		const weekdayFont = clamp(typo.subheading, 9, Math.max(12, Math.round(contentHeight * 0.12)));
		const weekday = createLabel(now.toLocaleDateString(undefined, {weekday: 'long'}),
			'widget-calendar-feature-weekday',
			`color: ${theme.muted}; font-size: ${weekdayFont}px;`);
		singleLineLabel(weekday, Clutter.ActorAlign.START);
		weekday.set_style(`${weekday.style} max-width: ${sidebarWidth}px;`);
		dateColumn.add_child(weekday);

		const weekdayH = Math.ceil(weekdayFont * 1.35);
		const maxDateFont = mediumSplit
			? Math.max(28, Math.floor((contentHeight - weekdayH - 56) / 1.2))
			: Math.max(28, Math.floor((contentHeight - weekdayH - Math.ceil(layout.monthFont * 1.35) - 8) / 1.2));
		const dateFont = clamp(Math.round(widgetHeight * 0.27 * Math.min(1.2, typo.scale)), 28, Math.min(128, maxDateFont));
		const date = createLabel(String(today), 'widget-calendar-feature-date',
			`color: ${theme.text}; font-size: ${dateFont}px; line-height: 1.05em;`);
		singleLineLabel(date, Clutter.ActorAlign.START);
		dateColumn.add_child(date);
		if (mediumSplit) {
			const dateH = Math.ceil(dateFont * 1.15);
			const eventsHeight = clamp(contentHeight - weekdayH - dateH - 10, 44, Math.max(48, Math.round(contentHeight * 0.48)));
			dateColumn.add_child(new St.Widget({y_expand: true}));
			const eventsBody = new St.BoxLayout({
				...VERTICAL,
				style_class: 'widget-calendar-events',
				width: sidebarWidth,
				height: eventsHeight,
				x_expand: true,
				clip_to_allocation: true,
			});
			dateColumn.add_child(eventsBody);
			EventsWidget.render({
				body: eventsBody,
				widget,
				theme,
				sizeForWidget: () => [sidebarWidth, eventsHeight],
				compact: true,
				isPreview,
			});
		} else {
			dateColumn.add_child(monthLabel);
		};
		content.add_child(dateColumn);
		if (mediumSplit) {
			grid.add_child(monthLabel);
		} else {
			content.add_child(new St.Widget({x_expand: true}));
			grid.x_align = Clutter.ActorAlign.END;
		};
	} else {
		content.add_child(monthLabel);
	};

	for (const weekday of weekdays) {
		const color = weekend.has(weekday.nativeDay) ? weekendText : theme.text;

		weekdayRow.add_child(calendarCell(
			weekday.text,
			`color: ${color}; font-size: ${layout.weekdayFont}px;`,
			null,
			createLabel,
			layout.cellWidth,
			layout.cellHeight,
			layout.highlightSize,
			'widget-calendar-weekday'));
	};
	if (mediumSplit || !split) {
		content.connectObject('notify::mapped', () => {
			if (!content.mapped) return;
			const firstWeekday = weekdayRow.get_first_child()?.get_child();
			if (!firstWeekday) return;
			const [, weekdayWidth] = firstWeekday.get_preferred_width(-1);
			const gridOrigin = !split ? Math.max(0, Math.round((contentWidth - (layout.cellWidth * 7 + layout.gap * 6)) / 2)) : 0;
			const monthIndent = gridOrigin + Math.max(0, Math.round((layout.cellWidth - weekdayWidth) / 2));
			monthLabel.style = `color: ${theme.text}; font-size: ${layout.monthFont}px; max-width: ${Math.max(40, gridWidth - monthIndent)}px; margin-left: ${monthIndent}px;`;
		}, content);
	};
	grid.add_child(weekdayRow);

	for (let rowIndex = 0; rowIndex < weekCount; rowIndex++) {
		const row = new St.BoxLayout({
			style_class: 'widget-calendar-row',
			style: `spacing: ${layout.gap}px;`,
		});

		for (let column = 0; column < 7; column++) {
			if ((rowIndex === 0 && column < start) || day > days) {
				row.add_child(calendarCell(
					'', '', null, createLabel,
					layout.cellWidth, layout.cellHeight, layout.highlightSize));
				continue;
			};

			const nativeDay = (firstDay + column) % 7;
			const isToday = day === today;
			const labelStyle = isToday
				? `font-size: ${layout.dayFont}px;`
				: `color: ${weekend.has(nativeDay) ? weekendText : theme.text}; font-size: ${layout.dayFont}px;`;
			const cellStyle = isToday
				? `background-color: ${theme.accent};`
				: null;

			row.add_child(calendarCell(
				String(day),
				labelStyle,
				cellStyle,
				createLabel,
				layout.cellWidth,
				layout.cellHeight,
				layout.highlightSize));
			day++;
		};

		grid.add_child(row);
	};

	content.add_child(grid);
	body.add_child(content);
};
