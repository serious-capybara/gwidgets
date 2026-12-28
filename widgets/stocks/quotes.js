import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

export const DEFAULT_SYMBOLS = ['^GSPC', '^IXIC', 'AAPL'];
export const REFRESH_SECONDS = 5 * 60;
export const REFRESH_MS = REFRESH_SECONDS * 1000;
export const HTTP_OK = 200;
export const MAX_SYMBOLS = 8;

const decoder = new TextDecoder('utf-8');

export function configuredSymbols(settings) {
	let values = DEFAULT_SYMBOLS;

	try {
		const configured = settings?.get_strv('stocks-symbols') ?? [];
		if (configured.length > 0) {
			values = configured;
		};
	} catch (_error) {
	};

	const unique = [];
	const seen = new Set();

	for (const value of values) {
		const symbol = String(value ?? '').trim().toUpperCase();
		if (!symbol || symbol.length > 32 || seen.has(symbol)) continue;

		seen.add(symbol);
		unique.push(symbol);
		if (unique.length === MAX_SYMBOLS) break;
	};

	return unique.length > 0 ? unique : [...DEFAULT_SYMBOLS];
};

function numberOrNull(value) {
	if (value === null || value === undefined || value === '') return null;
	const number = Number(value);
	return Number.isFinite(number) ? number : null;
};

export function parseQuote(payload, requestedSymbol) {
	const result = payload?.chart?.result?.[0];
	const meta = result?.meta;
	const rawCloses = result?.indicators?.quote?.[0]?.close;

	if (!meta || !Array.isArray(rawCloses)) {
		throw new Error('Yahoo response did not contain chart data');
	};

	const closes = rawCloses.map(numberOrNull).filter(value => value !== null);
	const value = numberOrNull(meta.regularMarketPrice) ?? closes.at(-1) ?? null;
	const previousClose = numberOrNull(meta.chartPreviousClose) ??
		numberOrNull(meta.previousClose) ??
		(closes.length > 1 ? closes.at(-2) : null);

	if (value === null) {
		throw new Error('Yahoo response did not contain a current value');
	};

	if (closes.length === 0 || closes.at(-1) !== value) {
		closes.push(value);
	};

	const change = previousClose === null ? null : value - previousClose;
	const changePercent = previousClose === null || previousClose === 0
		? null
		: change / previousClose * 100;

	return {
		symbol: String(meta.symbol || requestedSymbol),
		name: String(meta.shortName || meta.longName || meta.symbol || requestedSymbol),
		value,
		change,
		changePercent,
		closes: closes.slice(-30),
	};
};

export function validCachedQuote(value) {
	return value && typeof value.symbol === 'string' && typeof value.name === 'string' &&
		Number.isFinite(value.value) && Array.isArray(value.closes);
};

export function missingSymbols(symbols, quotesMap) {
	return symbols.filter(symbol => !quotesMap.has(symbol));
};

export function formatValue(value) {
	if (!Number.isFinite(value)) return '—';
	const magnitude = Math.abs(value);
	const maximumFractionDigits = magnitude >= 100 ? 2 : magnitude >= 1 ? 2 : 4;

	return new Intl.NumberFormat(undefined, {
		maximumFractionDigits,
		minimumFractionDigits: magnitude >= 1000 ? 0 : 2,
	}).format(value);
};

export function formatChange(change, percent, compact = false) {
	if (!Number.isFinite(change) || !Number.isFinite(percent)) return '—';
	const sign = change > 0 ? '+' : change < 0 ? '−' : '';
	const pctText = `${sign}${Math.abs(percent).toFixed(2)}%`;
	if (compact) return pctText;
	const absolute = formatValue(Math.abs(change));
	return `${sign}${absolute}  ${pctText}`;
};

export function previewQuotesForSymbols(symbols) {
	const samples = [
		{name: 'S&P 500', value: 5984.2, change: 38.05, changePercent: 0.64, closes: [5910, 5935, 5928, 5960, 5984.2]},
		{name: 'NASDAQ', value: 19430.5, change: 177.12, changePercent: 0.92, closes: [19150, 19220, 19280, 19360, 19430.5]},
		{name: 'Apple Inc.', value: 234.15, change: -0.82, changePercent: -0.35, closes: [236.2, 235.8, 234.9, 234.5, 234.15]},
	];
	const quotes = new Map();
	symbols.forEach((symbol, index) => {
		const sample = samples[index % samples.length];
		quotes.set(symbol, {symbol, ...sample});
	});
	return quotes;
};

const COALESCE_TTL_MS = 5000;
const MAX_COALESCE_ENTRIES = 8;
const inFlightBatches = new Map();
const recentBatches = new Map();

export function clearStocksCache() {
	for (const batch of inFlightBatches.values()) batch.cancellable.cancel();
	inFlightBatches.clear();
	recentBatches.clear();
};

export function fetchYahooQuotes({session, symbols, cancellable, isValid, onDone}) {
	if (symbols.length === 0) {
		if (isValid()) onDone(new Map(), new Set(), 0);
		return;
	};

	const key = symbols.join(',');
	const now = Date.now();
	const recent = recentBatches.get(key);
	if (recent && now - recent.savedAt < COALESCE_TTL_MS) {
		queueMicrotask(() => {
			if (!cancellable?.is_cancelled() && isValid()) {
				onDone(new Map(recent.received), new Set(recent.failed), recent.failures);
			};
		});
		return;
	};

	let batch = inFlightBatches.get(key);
	if (batch) {
		const waiter = {cancellable, isValid, onDone};
		batch.waiters.push(waiter);
		if (cancellable) {
			waiter.cancelId = cancellable.connect(() => {
				if (batch.waiters.every(w => w.cancellable?.is_cancelled())) {
					batch.cancellable.cancel();
				};
			});
		};
		return;
	};

	const batchCancellable = new Gio.Cancellable();
	const received = new Map();
	const failed = new Set();
	let remaining = symbols.length;
	let failures = 0;

	const firstWaiter = {cancellable, isValid, onDone};
	batch = {cancellable: batchCancellable, waiters: [firstWaiter]};
	if (cancellable) {
		firstWaiter.cancelId = cancellable.connect(() => {
			if (batch.waiters.every(w => w.cancellable?.is_cancelled())) {
				batch.cancellable.cancel();
			};
		});
	};
	inFlightBatches.set(key, batch);

	const finalizeBatch = () => {
		if (inFlightBatches.get(key) === batch) inFlightBatches.delete(key);
		if (received.size > 0 && failures === 0) {
			if (recentBatches.size >= MAX_COALESCE_ENTRIES) {
				recentBatches.delete(recentBatches.keys().next().value);
			};
			recentBatches.set(key, {savedAt: Date.now(), received: new Map(received), failed: new Set(failed), failures});
		};
		for (const waiter of batch.waiters) {
			if (waiter.cancelId && waiter.cancellable) waiter.cancellable.disconnect(waiter.cancelId);
			if (!waiter.cancellable?.is_cancelled() && waiter.isValid()) {
				waiter.onDone(new Map(received), new Set(failed), failures);
			};
		};
	};

	for (const symbol of symbols) {
		const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1mo`;
		const message = Soup.Message.new('GET', url);
		message.get_request_headers().append('User-Agent', 'GNOME-Shell-Stocks-Widget/1.0');

		session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, batchCancellable, (source, result) => {
			try {
				const bytes = source.send_and_read_finish(result);
				if (batchCancellable.is_cancelled()) return;
				if (message.get_status() !== HTTP_OK) {
					throw new Error(`HTTP ${message.get_status()}`);
				};
				const payload = JSON.parse(decoder.decode(bytes.get_data()));
				received.set(symbol, parseQuote(payload, symbol));
			} catch (error) {
				const cancelled = error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
				if (!cancelled) {
					failures++;
					failed.add(symbol);
				};
			} finally {
				remaining--;
				if (remaining === 0) finalizeBatch();
			};
		});
	};
};
