import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {surfaceStyle, watchSettings} from '../../utils/widget.js';
import {SUPPORTED_RATIOS, cornerSafePadding, widgetTypography} from '../../utils/widgetSize.js';
import {VERTICAL, HORIZONTAL, setScrollViewChild} from '../../compatibility.js';
import {
	getDataDir,
	loadJsonFromFileAsync,
	safeStorageId,
	saveJsonToFileAsync,
} from '../../utils/storage.js';
import {getSharedHttpSession} from '../../utils/http.js';
import {parseCssColor} from '../../utils/colors.js';
import {
	REFRESH_SECONDS,
	REFRESH_MS,
	configuredSymbols,
	validCachedQuote,
	missingSymbols,
	formatValue,
	formatChange,
	previewQuotesForSymbols,
	fetchYahooQuotes,
	clearStocksCache,
} from './quotes.js';

export const type = 'stocks';
export const label = 'Stocks';
export const stylesheet = 'widgets/stocks/stylesheet.css';
export const defaultSize = '4:3';
export const supportedSizes = SUPPORTED_RATIOS;

export function cleanup() {
	clearStocksCache();
};

function clamp(value, minimum, maximum) {
	return Math.max(minimum, Math.min(maximum, value));
};

function setEllipsize(labelWidget) {
	labelWidget.clutter_text.ellipsize = Pango.EllipsizeMode.END;
	labelWidget.clutter_text.single_line_mode = true;
};

function colorComponents(cssColor) {
	const parsed = parseCssColor(cssColor);
	return [parsed.r, parsed.g, parsed.b, parsed.a ?? 1];
};

function createSparkline(width, height, color, strokeWidth = 2) {
	const drawingArea = new St.DrawingArea({
		style_class: 'widget-stocks-sparkline',
		x_expand: false,
		y_align: Clutter.ActorAlign.CENTER,
	});

	drawingArea.set_size(width, height);
	drawingArea._stockValues = [];
	drawingArea._stockColor = colorComponents(color);
	drawingArea._strokeWidth = strokeWidth;
	drawingArea.connectObject('repaint', area => {
		const context = area.get_context();
		const [surfaceWidth, surfaceHeight] = area.get_surface_size();
		const values = Array.isArray(area._stockValues) ? area._stockValues.filter(Number.isFinite) : [];

		if (values.length > 1 && surfaceWidth > 2 && surfaceHeight > 2) {
			const minimum = Math.min(...values);
			const maximum = Math.max(...values);
			const range = maximum - minimum || 1;
			const inset = Math.max(1.5, (area._strokeWidth ?? 2) * 0.8);

			context.setSourceRGBA(...area._stockColor);
			context.setLineWidth(area._strokeWidth ?? 2);
			context.setLineJoin(1);
			context.setLineCap(1);

			values.forEach((value, index) => {
				const x = inset + index / (values.length - 1) * (surfaceWidth - inset * 2);
				const y = inset + (maximum - value) / range * (surfaceHeight - inset * 2);

				if (index === 0) {
					context.moveTo(x, y);
				} else {
					context.lineTo(x, y);
				};
			});
			context.stroke();
		};

		context.$dispose();
	}, drawingArea);

	return drawingArea;
};

export function layoutForDimensions(width, height, symbolCount, theme = null) {
	const tiny = width < 115 || height < 125;
	const singlePad = Number.isFinite(theme?.padding)
		? theme.padding
		: cornerSafePadding(width, height, theme?.radius ?? 26, theme?.stroke !== false);
	const pad = singlePad * 2 + (theme?.stroke !== false ? 2 : 0);
	const contentWidth = Math.max(56, width - pad);
	const contentHeight = Math.max(54, height - pad);
	const typo = widgetTypography(width, height, theme);
	const showStatus = !tiny;
	const contentSpacing = tiny ? 4 : 6;
	const columns = contentWidth >= 560 && symbolCount >= 4 ? 2 : 1;
	const columnGap = columns > 1 ? Math.max(12, Math.round(typo.scale * 16)) : 0;
	const colWidth = Math.floor((contentWidth - columnGap * (columns - 1)) / columns);
	const headerHeight = Math.max(16, Math.ceil(typo.title * 1.35));
	const statusHeight = showStatus ? Math.max(11, Math.ceil(typo.caption * 1.3)) : 0;
	const gapsTotal = contentSpacing * (showStatus ? 2 : 1);
	const availableRowsHeight = Math.max(24, contentHeight - headerHeight - statusHeight - gapsTotal);
	const rowCount = Math.max(1, Math.ceil(symbolCount / columns));
	const targetRowHeight = Math.max(22, Math.ceil(typo.subheading * 1.35) + Math.ceil(typo.caption * 1.3) + 6);
	const listGap = 2;
	const visibleRowsPerCol = clamp(Math.floor((availableRowsHeight + listGap) / (targetRowHeight + listGap)), 1, rowCount);
	const visibleRows = visibleRowsPerCol * columns;
	const rowHeight = Math.max(20, Math.floor((availableRowsHeight - Math.max(0, visibleRowsPerCol - 1) * listGap) / visibleRowsPerCol));
	const showSparkline = colWidth >= 145;
	const compact = colWidth < 220;
	const sparkWidth = showSparkline ? clamp(Math.round(colWidth * (compact ? 0.22 : 0.27)), 28, 150) : 0;
	const sparkHeight = clamp(Math.round(rowHeight * 0.45), 12, 34);
	const sparkStroke = clamp(rowHeight / 18, 1.5, 3);

	return {
		columns,
		columnGap,
		contentSpacing,
		visibleRowsPerCol,
		visibleRows,
		rowHeight,
		showSparkline,
		showStatus,
		compactChange: colWidth < 165,
		sparkWidth,
		sparkHeight,
		sparkStroke,
		titleFont: typo.title,
		statusFont: typo.caption,
		symbolFont: typo.subheading,
		nameFont: typo.caption,
		valueFont: typo.body,
		changeFont: typo.caption,
	};
};

export function style(theme) {
	return surfaceStyle(theme);
};

export function render({body, createLabel, settings, sizeForWidget, theme, widget, refresh, isPreview = false}) {
	if (!isPreview) {
		watchSettings(body, settings, ['stocks-symbols'], refresh);
	};
	const symbols = configuredSymbols(settings);
	const [widgetWidth, widgetHeight] = sizeForWidget ? sizeForWidget(widget) : [394, 190];
	const layout = layoutForDimensions(widgetWidth, widgetHeight, symbols.length, theme);
	const risingColor = '#33d17a';
	const fallingColor = '#f66151';
	const flatColor = theme.muted;
	const cachePath = GLib.build_filenamev([
		getDataDir('stocks'),
		`stocks-${safeStorageId(widget?.id)}.json`,
	]);
	const state = {
		cancellable: new Gio.Cancellable(),
		generation: 0,
		quotes: new Map(),
		timerId: 0,
		deferredRefresh: false,
		nextFetchAtMs: 0,
	};
	let session = isPreview ? null : getSharedHttpSession();
	const rows = new Map();
	const content = new St.BoxLayout({
		...VERTICAL,
		style_class: 'widget-stocks-content',
		style: `spacing: ${layout.contentSpacing}px;`,
		x_expand: true,
		y_expand: true,
	});
	const header = new St.BoxLayout({
		...HORIZONTAL,
		style_class: 'widget-stocks-header',
		x_expand: true,
	});
	const title = createLabel(
		label,
		'widget-stocks-title',
		`color: ${theme.text}; font-size: ${layout.titleFont}px;`);
	const status = createLabel(
		'Loading…',
		'widget-stocks-status',
		`color: ${theme.muted}; font-size: ${layout.statusFont}px;`);
	const scrollable = symbols.length > layout.visibleRows;
	const list = new St.BoxLayout({
		...VERTICAL,
		style_class: 'widget-stocks-list',
		x_expand: true,
		y_expand: !scrollable,
	});

	body.set_clip_to_allocation(true);
	setEllipsize(title);
	setEllipsize(status);
	header.add_child(title);
	content.add_child(header);
	if (scrollable) {
		const scrollView = new St.ScrollView({
			style_class: 'vfade',
			enable_mouse_scrolling: true,
			x_expand: true,
			y_expand: true,
		});
		scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.EXTERNAL);
		setScrollViewChild(scrollView, list);
		content.add_child(scrollView);
	} else {
		content.add_child(list);
	};
	if (layout.showStatus) {
		content.add_child(status);
	};
	body.add_child(content);

	const createStockRow = symbol => {
		const row = new St.BoxLayout({
			...HORIZONTAL,
			style_class: 'widget-stocks-row',
			x_expand: true,
			y_expand: !scrollable,
			...(scrollable ? {height: layout.rowHeight} : {}),
			y_align: Clutter.ActorAlign.CENTER,
		});
		const identity = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget-stocks-identity',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		const symbolLabel = createLabel(
			symbol,
			'widget-stocks-symbol',
			`color: ${theme.text}; font-size: ${layout.symbolFont}px;`);
		const nameLabel = createLabel(
			'Waiting for quote',
			'widget-stocks-name',
			`color: ${theme.muted}; font-size: ${layout.nameFont}px;`);
		const sparkline = layout.showSparkline
			? createSparkline(layout.sparkWidth, layout.sparkHeight, flatColor, layout.sparkStroke)
			: null;
		const valueBox = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget-stocks-value-box',
			x_expand: false,
			x_align: Clutter.ActorAlign.END,
			y_align: Clutter.ActorAlign.CENTER,
		});
		const valueLabel = createLabel(
			'—',
			'widget-stocks-value',
			`color: ${theme.text}; font-size: ${layout.valueFont}px;`);
		const changeLabel = createLabel(
			'—',
			'widget-stocks-change',
			`color: ${flatColor}; font-size: ${layout.changeFont}px;`);

		setEllipsize(symbolLabel);
		setEllipsize(nameLabel);
		setEllipsize(valueLabel);
		setEllipsize(changeLabel);
		identity.add_child(symbolLabel);
		identity.add_child(nameLabel);
		valueLabel.x_expand = false;
		changeLabel.x_expand = false;
		valueLabel.x_align = Clutter.ActorAlign.END;
		changeLabel.x_align = Clutter.ActorAlign.END;
		valueBox.add_child(valueLabel);
		valueBox.add_child(changeLabel);
		row.add_child(identity);
		if (sparkline) {
			row.add_child(sparkline);
		};
		row.add_child(valueBox);
		rows.set(symbol, {changeLabel, nameLabel, sparkline, symbolLabel, valueLabel});
		return row;
	};

	if (layout.columns > 1) {
		for (let i = 0; i < symbols.length; i += layout.columns) {
			const gridRow = new St.BoxLayout({
				...HORIZONTAL,
				x_expand: true,
				y_expand: !scrollable,
				style: `spacing: ${layout.columnGap}px;`,
			});
			for (let col = 0; col < layout.columns; col++) {
				const sym = symbols[i + col];
				if (sym) {
					gridRow.add_child(createStockRow(sym));
				} else {
					gridRow.add_child(new St.Widget({x_expand: true}));
				};
			};
			list.add_child(gridRow);
		};
	} else {
		for (const symbol of symbols) {
			list.add_child(createStockRow(symbol));
		};
	};

	function active() {
		return !state.cancellable.is_cancelled() && content.get_parent() === body;
	};

	function trendColor(quote) {
		if (!Number.isFinite(quote?.change) || quote.change === 0) return flatColor;
		return quote.change > 0 ? risingColor : fallingColor;
	};

	function updateRows(failedSymbols = null) {
		for (const [configuredSymbol, actors] of rows) {
			const quote = state.quotes.get(configuredSymbol);
			if (!quote) {
				if (failedSymbols?.has(configuredSymbol)) {
					actors.nameLabel.text = 'Quote unavailable';
				};
				continue;
			};

			const color = trendColor(quote);
			actors.symbolLabel.text = quote.symbol;
			actors.nameLabel.text = quote.name;
			actors.valueLabel.text = formatValue(quote.value);
			actors.changeLabel.text = formatChange(quote.change, quote.changePercent, layout.compactChange);
			const nextStyle = `color: ${color}; font-size: ${layout.changeFont}px;`;
			if (actors.lastStyle !== nextStyle) {
				actors.lastStyle = nextStyle;
				actors.changeLabel.style = nextStyle;
			};
			if (actors.sparkline) {
				actors.sparkline._stockValues = quote.closes;
				actors.sparkline._stockColor = colorComponents(color);
				actors.sparkline.queue_repaint();
			};
		};
	};

	function setStatus(text) {
		status.text = text;
	};

	function scheduleRefresh(delaySeconds = REFRESH_SECONDS) {
		if (state.timerId) {
			GLib.Source.remove(state.timerId);
			state.timerId = 0;
		};
		const safeDelay = Math.max(1, Math.ceil(delaySeconds));
		state.nextFetchAtMs = Date.now() + safeDelay * 1000;
		if (!content.mapped) {
			state.deferredRefresh = true;
			return;
		};

		state.timerId = GLib.timeout_add_seconds(
			GLib.PRIORITY_DEFAULT,
			safeDelay,
			() => {
				state.timerId = 0;
				if (!active()) return GLib.SOURCE_REMOVE;
				if (!content.mapped) {
					state.deferredRefresh = true;
					return GLib.SOURCE_REMOVE;
				};
				fetchQuotes(symbols);
				return GLib.SOURCE_REMOVE;
			});
	};

	function finishFetch(generation, received, failed, failures, preservedUpdatedAt = null) {
		if (!active() || generation !== state.generation) return;

		for (const [symbol, quote] of received) {
			state.quotes.set(symbol, quote);
		};
		updateRows(failed);

		const savedAt = preservedUpdatedAt ?? Date.now();
		if (received.size > 0) {
			saveJsonToFileAsync(cachePath, {
				updatedAt: savedAt,
				quotes: Object.fromEntries(state.quotes),
			}, state.cancellable);
			setStatus(failures > 0
				? 'Updated partially'
				: `Updated ${new Date(Date.now()).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})}`);
		} else if (preservedUpdatedAt !== null && state.quotes.size > 0) {
			setStatus('Some quotes unavailable');
		} else {
			setStatus(state.quotes.size > 0 ? 'Offline — showing cached data' : 'Offline — quotes unavailable');
		};

		const nextDelay = preservedUpdatedAt !== null
			? Math.max(5, (REFRESH_MS - Math.max(0, Date.now() - preservedUpdatedAt)) / 1000)
			: REFRESH_SECONDS;
		scheduleRefresh(nextDelay);
	};

	function fetchQuotes(targetSymbols = symbols, preservedUpdatedAt = null) {
		if (!active() || !session) return;

		const generation = ++state.generation;
		setStatus(state.quotes.size > 0 ? 'Refreshing…' : 'Loading quotes…');
		fetchYahooQuotes({
			session,
			symbols: targetSymbols,
			cancellable: state.cancellable,
			isValid: () => active() && generation === state.generation,
			onDone: (received, failed, failures) =>
				finishFetch(generation, received, failed, failures, preservedUpdatedAt),
		});
	};

	content.connectObject('notify::mapped', () => {
		if (!active()) return;
		if (content.mapped) {
			if (state.deferredRefresh || (state.nextFetchAtMs > 0 && Date.now() >= state.nextFetchAtMs)) {
				state.deferredRefresh = false;
				fetchQuotes(symbols);
			} else if (!state.timerId && state.nextFetchAtMs > 0) {
				scheduleRefresh((state.nextFetchAtMs - Date.now()) / 1000);
			};
		} else if (state.timerId) {
			GLib.Source.remove(state.timerId);
			state.timerId = 0;
			state.deferredRefresh = true;
		};
	}, content);

	content.connectObject('destroy', () => {
		state.generation++;
		if (state.timerId) {
			GLib.Source.remove(state.timerId);
			state.timerId = 0;
		};
		state.cancellable.cancel();
		session = null;
		rows.clear();
		state.quotes.clear();
	}, content);

	if (isPreview) {
		for (const [symbol, quote] of previewQuotesForSymbols(symbols)) {
			state.quotes.set(symbol, quote);
		};
		updateRows();
		setStatus('Market preview');
		return;
	};

	loadJsonFromFileAsync(cachePath, cached => {
		if (!active()) return;

		const cachedQuotes = cached?.quotes && typeof cached.quotes === 'object'
			? cached.quotes
			: {};

		for (const symbol of symbols) {
			if (validCachedQuote(cachedQuotes[symbol])) {
				state.quotes.set(symbol, cachedQuotes[symbol]);
			};
		};
		updateRows();

		const updatedAt = Number(cached?.updatedAt);
		const age = Number.isFinite(updatedAt) ? Date.now() - updatedAt : REFRESH_MS;
		const missing = missingSymbols(symbols, state.quotes);

		if (state.quotes.size === 0 || age >= REFRESH_MS) {
			fetchQuotes(symbols);
		} else if (missing.length > 0) {
			fetchQuotes(missing, updatedAt);
		} else {
			setStatus('Cached — refresh scheduled');
			scheduleRefresh((REFRESH_MS - Math.max(0, age)) / 1000);
		};
	}, state.cancellable);
};
