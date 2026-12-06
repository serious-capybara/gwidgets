import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {warn} from '../../logger.js';

const LRCLIB_URL = 'https://lrclib.net/api/get';
const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search';
const USER_AGENT = 'gWidgets-GNOME-Extension/1.0 (https://github.com/serious-capybara/gwidgets)';
const LYRICS_CACHE_LIMIT = 64;
const LYRICS_CACHE = new Map();
const EMPTY_ENTRY = {synced: false, lines: []};
const LEADING_STAMPS = /^(?:\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/;
const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const OFFSET_TAG = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i;
const WORD_STAMP_RE = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const NOISE_SUFFIX_RE = /\s*[\(\[](?:official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|lyrics?|audio|visualizer|hd|4k|explicit|clean|live|remaster(?:ed)?(?:\s*\d{4})?|feat\.?[^\)\]]*|ft\.?[^\)\]]*)[\)\]]/gi;
const HYPHEN_NOISE_RE = /\s*-\s*(?:remaster(?:ed)?(?:\s*\d{4})?|single\s*version|radio\s*edit|album\s*version)\s*$/i;

export function lyricsKey(artist, title) {
	return `${String(artist ?? '').trim().toLowerCase()}\n${String(title ?? '').trim().toLowerCase()}`;
};

function storeLyrics(key, entry) {
	if (LYRICS_CACHE.size >= LYRICS_CACHE_LIMIT && !LYRICS_CACHE.has(key)) {
		LYRICS_CACHE.delete(LYRICS_CACHE.keys().next().value);
	};

	LYRICS_CACHE.set(key, entry);
};

function parseStampMs(minStr, secStr, fracStr) {
	const fraction = fracStr ? Number(fracStr.padEnd(3, '0').slice(0, 3)) : 0;
	return (Number(minStr) * 60 + Number(secStr)) * 1000 + fraction;
};

const WORD_STAMP_TEST_RE = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/;
const WORD_GROUP_SPAN_FALLBACK_MS = 280;

function primaryArtistName(artist) {
	const raw = String(artist ?? '').trim();
	if (!raw) return '';
	const parts = raw.split(/\s*(?:\/|;|,|&|\b(?:feat\.?|ft\.?|featuring|with|x)\b)\s*/i);
	return (parts[0] ?? '').replace(/\s+/g, ' ').trim();
};

function normalizeTrackQuery(artist, title) {
	let cleanArtist = String(artist ?? '').replace(/\s*-\s*Topic$/i, '').replace(/\s+/g, ' ').trim();
	let cleanTitle = String(title ?? '')
		.replace(NOISE_SUFFIX_RE, '')
		.replace(HYPHEN_NOISE_RE, '')
		.replace(/\s+/g, ' ')
		.trim();

	if (!cleanArtist && cleanTitle.includes(' - ')) {
		const [head, ...rest] = cleanTitle.split(' - ');
		if (head.trim() && rest.join(' - ').trim()) {
			cleanArtist = head.trim();
			cleanTitle = rest.join(' - ').trim();
		};
	};

	return {
		artist: cleanArtist,
		title: cleanTitle || String(title ?? '').trim(),
	};
};

function parseYamlScalar(raw) {
	const value = String(raw ?? '').trim();
	if (!value || value === 'null' || value === '~') return '';
	if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
		return value.slice(1, -1).replace(/''/g, "'");
	};
	if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
		return value.slice(1, -1)
			.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
			.replace(/\\n/g, '\n')
			.replace(/\\r/g, '\r')
			.replace(/\\t/g, '\t')
			.replace(/\\"/g, '"')
			.replace(/\\\\/g, '\\');
	};
	return value;
};

export function parseLyricsfile(source, durationMs = 0) {
	if (typeof source !== 'string' || !source.includes('lines:')) return [];

	const rawLines = [];
	let inLines = false;
	let inWords = false;
	let currentLine = null;
	let currentWord = null;

	const flushWord = () => {
		if (currentLine && currentWord && Number.isFinite(currentWord.startMs)) {
			currentLine.words.push(currentWord);
		};
		currentWord = null;
	};

	const flushLine = () => {
		flushWord();
		if (currentLine && Number.isFinite(currentLine.timeMs)) {
			rawLines.push(currentLine);
		};
		currentLine = null;
		inWords = false;
	};

	for (const raw of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
		if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
		const indent = raw.length - raw.trimStart().length;
		const trimmed = raw.trim();

		if (!inLines) {
			if (indent === 0 && /^lines:\s*$/.test(trimmed)) {
				inLines = true;
			};
			continue;
		};

		if (indent === 0 && !trimmed.startsWith('-')) {
			break;
		};

		if (inWords && indent >= 2 && trimmed.startsWith('- ')) {
			flushWord();
			const rest = trimmed.slice(2).trim();
			currentWord = {text: '', startMs: NaN, endMs: null};
			const kv = rest.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
			if (kv) {
				if (kv[1] === 'text') currentWord.text = parseYamlScalar(kv[2]);
				else if (kv[1] === 'start_ms') currentWord.startMs = Number(kv[2]);
				else if (kv[1] === 'end_ms') currentWord.endMs = Number(kv[2]);
			};
			continue;
		};

		if (trimmed.startsWith('- ') && (!inWords || indent <= 1)) {
			flushLine();
			inWords = false;
			currentLine = {text: '', timeMs: NaN, endMs: null, words: [], hasWords: false};
			const rest = trimmed.slice(2).trim();
			const kv = rest.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
			if (kv) {
				if (kv[1] === 'text') currentLine.text = parseYamlScalar(kv[2]);
				else if (kv[1] === 'start_ms') currentLine.timeMs = Number(kv[2]);
				else if (kv[1] === 'end_ms') currentLine.endMs = Number(kv[2]);
			};
			continue;
		};

		const kv = trimmed.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
		if (!kv || !currentLine) continue;

		const [, key, val] = kv;
		if (inWords && currentWord && indent >= 4) {
			if (key === 'text') currentWord.text = parseYamlScalar(val);
			else if (key === 'start_ms') currentWord.startMs = Number(val);
			else if (key === 'end_ms') currentWord.endMs = Number(val);
			continue;
		};

		inWords = false;
		if (key === 'words' && val === '') {
			inWords = true;
		} else if (key === 'text') {
			currentLine.text = parseYamlScalar(val);
		} else if (key === 'start_ms') {
			currentLine.timeMs = Number(val);
		} else if (key === 'end_ms') {
			currentLine.endMs = Number(val);
		};
	};
	flushLine();

	if (rawLines.length === 0) return [];
	rawLines.sort((a, b) => a.timeMs - b.timeMs);

	const fallbackQueue = [];
	const resolved = rawLines.map((line, i) => {
		const nextLineStart = i + 1 < rawLines.length
			? rawLines[i + 1].timeMs
			: (durationMs > line.timeMs ? Math.min(durationMs, line.timeMs + 6500) : line.timeMs + 4200);
		const lineEndMs = Number.isFinite(line.endMs) && line.endMs > line.timeMs ? line.endMs : null;

		if (line.words.length > 0) {
			const words = line.words.map((w, idx) => {
				const startMs = Math.max(0, Math.round(w.startMs));
				const nextWordStart = idx + 1 < line.words.length ? Math.round(line.words[idx + 1].startMs) : null;
				let endMs = Number.isFinite(w.endMs) ? Math.round(w.endMs) : null;
				if (endMs === null || endMs <= startMs) {
					if (nextWordStart !== null && nextWordStart > startMs) {
						endMs = nextWordStart;
					} else if (lineEndMs !== null && lineEndMs > startMs) {
						endMs = lineEndMs;
					} else {
						endMs = Math.min(nextLineStart, startMs + WORD_GROUP_SPAN_FALLBACK_MS);
					};
				};
				return {
					text: String(w.text ?? ''),
					startMs,
					endMs: Math.max(startMs + 85, endMs),
				};
			}).filter(w => w.text.length > 0);
			const cleanText = line.text.trim() || words.map(w => w.text).join('').trim() || '\u266a';
			return {
				timeMs: Math.max(0, Math.round(line.timeMs)),
				endMs: lineEndMs,
				text: cleanText,
				words,
				wordJoiner: '',
				hasExplicitWords: true,
			};
		};

		const entry = {
			timeMs: Math.max(0, Math.round(line.timeMs)),
			endMs: lineEndMs,
			text: line.text.trim() || '\u266a',
			words: null,
			wordJoiner: ' ',
			hasExplicitWords: false,
		};
		fallbackQueue.push(entry);
		return entry;
	});

	if (fallbackQueue.length > 0) {
		attachWordTimings(resolved, durationMs);
	};

	return resolved;
};

function extractEnhancedTokens(rawBody, offset) {
	const matches = [...rawBody.matchAll(WORD_STAMP_RE)];
	if (matches.length === 0) return null;

	const groups = [];
	for (let i = 0; i < matches.length; i++) {
		const m = matches[i];
		const startMs = Math.max(0, parseStampMs(m[1], m[2], m[3]) - offset);
		const sliceStart = m.index + m[0].length;
		const sliceEnd = i + 1 < matches.length ? matches[i + 1].index : rawBody.length;
		const chunk = rawBody.slice(sliceStart, sliceEnd).replace(/\s+/g, ' ').trim();
		if (!chunk) continue;

		const words = chunk.split(' ');
		groups.push({startMs, words});
	};

	return groups.length > 0 ? groups : null;
};

function attachWordTimings(lines, durationMs = 0) {
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (Array.isArray(line.words) && line.words.length > 0) continue;

		const nextTimeMs = i + 1 < lines.length
			? lines[i + 1].timeMs
			: (durationMs > line.timeMs ? Math.min(durationMs, line.timeMs + 6500) : line.timeMs + 4200);
		const gapMs = Math.max(320, nextTimeMs - line.timeMs);

		if (line.enhancedTokens) {
			const words = [];
			for (let gIdx = 0; gIdx < line.enhancedTokens.length; gIdx++) {
				const group = line.enhancedTokens[gIdx];
				const nextGroupStart = gIdx + 1 < line.enhancedTokens.length
					? line.enhancedTokens[gIdx + 1].startMs
					: Math.min(nextTimeMs, Math.max(group.startMs + WORD_GROUP_SPAN_FALLBACK_MS * group.words.length, line.timeMs + gapMs * 0.94));
				const spanMs = Math.max(85 * group.words.length, nextGroupStart - group.startMs);
				const step = spanMs / group.words.length;
				for (let wIdx = 0; wIdx < group.words.length; wIdx++) {
					const startMs = Math.round(group.startMs + step * wIdx);
					const endMs = Math.round(group.startMs + step * (wIdx + 1));
					words.push({
						text: group.words[wIdx],
						startMs,
						endMs: Math.max(startMs + 85, endMs),
					});
				};
			};
			delete line.enhancedTokens;
			line.words = words;
			continue;
		};

		const rawWords = line.text.trim().split(/\s+/).filter(Boolean);
		if (rawWords.length === 0) {
			line.words = [{text: '\u266a', startMs: line.timeMs, endMs: line.timeMs + Math.min(gapMs, 2400)}];
			continue;
		};

		const explicitEnd = Number.isFinite(line.endMs) && line.endMs > line.timeMs ? Math.min(nextTimeMs, line.endMs) : null;
		let vocalSpan;
		if (explicitEnd !== null) {
			vocalSpan = Math.max(240, explicitEnd - line.timeMs);
		} else {
			const estimatedVocalMs = Math.max(480, Math.min(9000, rawWords.length * 320 + line.text.length * 42));
			vocalSpan = gapMs <= 4800
				? Math.min(gapMs * 0.92, Math.max(estimatedVocalMs * 1.15, gapMs * 0.62))
				: Math.min(gapMs * 0.88, Math.max(estimatedVocalMs, Math.min(gapMs * 0.6, 5200)));
		};

		const weights = rawWords.map(w => Math.max(2, w.replace(/[^\p{L}\p{N}]/gu, '').length + 1));
		const totalWeight = weights.reduce((sum, w) => sum + w, 0) || rawWords.length;

		let cursor = line.timeMs;
		line.words = rawWords.map((word, idx) => {
			const dur = (vocalSpan * weights[idx]) / totalWeight;
			const startMs = cursor;
			cursor += dur;
			return {
				text: word,
				startMs: Math.round(startMs),
				endMs: Math.round(Math.max(startMs + 85, cursor)),
			};
		});
	};
};

function parseSyncedLyrics(source, durationMs = 0) {
	const lines = [];
	let offset = 0;

	for (const raw of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
		const tag = raw.match(OFFSET_TAG);
		if (tag) {
			offset = Number(tag[1]);
			continue;
		};

		const lead = raw.match(LEADING_STAMPS);
		if (!lead) continue;

		const rawBody = raw.slice(lead[0].length);
		const enhanced = extractEnhancedTokens(rawBody, offset);
		const text = rawBody.replace(WORD_STAMP_RE, '').replace(/\s+/g, ' ').trim();

		for (const stamp of lead[0].matchAll(STAMP)) {
			const timeMs = Math.max(0, parseStampMs(stamp[1], stamp[2], stamp[3]) - offset);
			lines.push({
				timeMs,
				text: text || '\u266a',
				enhancedTokens: enhanced && lines.length === 0 ? enhanced : enhanced ? enhanced.map(t => ({...t})) : null,
			});
		};
	};

	lines.sort((a, b) => a.timeMs - b.timeMs);
	attachWordTimings(lines, durationMs);
	return lines;
};

function parsePlainLyrics(source) {
	const lines = [];

	for (const raw of source.trim().split(/\r?\n/)) {
		const text = raw.trim();
		if (text === '' && (lines.length === 0 || lines[lines.length - 1].text === '')) continue;
		lines.push({timeMs: null, text, words: null});
	};

	return lines;
};

export function parseEmbeddedLyrics(source, durationMs = 0) {
	if (typeof source !== 'string' || source.trim() === '') return EMPTY_ENTRY;
	const synced = parseSyncedLyrics(source, durationMs);
	if (synced.length > 0) return {synced: true, lines: synced};
	const plain = parsePlainLyrics(source);
	return plain.length > 0 ? {synced: false, lines: plain} : EMPTY_ENTRY;
};

function lyricsFromPayload(payload) {
	const durationMs = Number.isFinite(payload?.duration) ? Math.round(payload.duration * 1000) : 0;
	const rawSynced = typeof payload?.syncedLyrics === 'string' ? payload.syncedLyrics : '';
	const syncedHasEnhanced = WORD_STAMP_TEST_RE.test(rawSynced);
	const synced = rawSynced ? parseSyncedLyrics(rawSynced, durationMs) : [];
	const rich = typeof payload?.lyricsfile === 'string' ? parseLyricsfile(payload.lyricsfile, durationMs) : [];

	const richHasWordSync = rich.some(line => line.hasExplicitWords);
	if (rich.length > 0 && (richHasWordSync || (!syncedHasEnhanced && (payload?.hasWordSync || synced.length === 0 || rich.length >= Math.floor(synced.length * 0.8))))) {
		return {synced: true, lines: rich};
	};

	if (synced.length > 0) {
		return {synced: true, lines: synced};
	};

	const plain = typeof payload?.plainLyrics === 'string' ? parsePlainLyrics(payload.plainLyrics) : [];
	return {synced: false, lines: plain};
};

function parseLyricsText(text) {
	try {
		return lyricsFromPayload(JSON.parse(text));
	} catch (error) {
		warn('music-lyrics-parse', `Could not parse lyrics: ${error.message}`);
		return EMPTY_ENTRY;
	};
};

function hasWordTimingPayload(item) {
	return Boolean(item?.hasWordSync || (typeof item?.syncedLyrics === 'string' && WORD_STAMP_TEST_RE.test(item.syncedLyrics)));
};

function pickLyricsPayload(text, seconds) {
	let list = null;
	try {
		list = JSON.parse(text);
	} catch {
		return EMPTY_ENTRY;
	};

	if (!Array.isArray(list)) return EMPTY_ENTRY;

	const usable = list.filter(item =>
		(typeof item?.syncedLyrics === 'string' && item.syncedLyrics.trim() !== '')
		|| (typeof item?.lyricsfile === 'string' && item.lyricsfile.includes('lines:'))
		|| (typeof item?.plainLyrics === 'string' && item.plainLyrics.trim() !== ''));
	const distance = item => (seconds > 0 && Number.isFinite(item?.duration) ? Math.abs(item.duration - seconds) : 0);

	usable.sort((a, b) => {
		const hasSyncA = (typeof a?.syncedLyrics === 'string' && a.syncedLyrics.trim() !== '') || (typeof a?.lyricsfile === 'string' && a.lyricsfile.includes('lines:'));
		const hasSyncB = (typeof b?.syncedLyrics === 'string' && b.syncedLyrics.trim() !== '') || (typeof b?.lyricsfile === 'string' && b.lyricsfile.includes('lines:'));
		const syncedDiff = (hasSyncA ? 0 : 1) - (hasSyncB ? 0 : 1);
		if (syncedDiff !== 0) return syncedDiff;

		const distA = distance(a);
		const distB = distance(b);
		if (Math.abs(distA - distB) <= 2) {
			const wordDiff = (hasWordTimingPayload(a) ? 0 : 1) - (hasWordTimingPayload(b) ? 0 : 1);
			if (wordDiff !== 0) return wordDiff;
		};
		return distA - distB;
	});

	return usable.length > 0 ? lyricsFromPayload(usable[0]) : EMPTY_ENTRY;
};

export function lyricIndexAt(lines, ms) {
	let low = 0;
	let high = lines.length - 1;
	let found = -1;

	while (low <= high) {
		const mid = (low + high) >> 1;
		if (lines[mid].timeMs <= ms) {
			found = mid;
			low = mid + 1;
		} else {
			high = mid - 1;
		};
	};

	return found;
};

export class LyricsProvider {
	constructor() {
		this._session = new Soup.Session({user_agent: USER_AGENT, timeout: 15, idle_timeout: 15});
		this._cancellable = null;
		this._generation = 0;
	};

	cached(artist, title) {
		return LYRICS_CACHE.get(lyricsKey(artist, title));
	};

	cancel() {
		this._generation++;
		this._cancellable?.cancel();
		this._cancellable = null;
	};

	destroy() {
		this.cancel();
		this._session.abort();
	};

	async _queryPair(artist, title, seconds, cancellable, stale) {
		const query = `artist_name=${encodeURIComponent(artist ?? '')}&track_name=${encodeURIComponent(title)}`;
		const getUrl = `${LRCLIB_URL}?${query}${seconds > 0 ? `&duration=${seconds}` : ''}`;
		const searchUrl = `${LRCLIB_SEARCH_URL}?${query}`;
		let entry = EMPTY_ENTRY;
		let reliable = false;

		const direct = await this._request(getUrl, cancellable);
		if (stale()) return {entry: null, reliable: false};

		if (direct?.status === 200) {
			entry = parseLyricsText(direct.text);
			reliable = true;
		} else if (direct?.status === 404) {
			reliable = true;
		};

		if (entry.lines.length === 0) {
			const search = await this._request(searchUrl, cancellable);
			if (stale()) return {entry: null, reliable: false};
			reliable = search?.status === 200;
			if (reliable) {
				entry = pickLyricsPayload(search.text, seconds);
			};
		};

		return {entry, reliable};
	};

	async fetch(artist, title, seconds) {
		this.cancel();

		const generation = this._generation;
		const cancellable = new Gio.Cancellable();
		const stale = () => generation !== this._generation;
		let entry = EMPTY_ENTRY;
		let reliable = false;

		this._cancellable = cancellable;

		try {
			const cleaned = normalizeTrackQuery(artist, title);
			const primary = primaryArtistName(cleaned.artist);
			const rawArtist = String(artist ?? '').trim();
			const rawTitle = String(title ?? '').trim();
			const candidates = [{artist: rawArtist, title: rawTitle}];
			const addCandidate = (candArtist, candTitle) => {
				if (!candTitle) return;
				if (!candidates.some(c => c.artist === candArtist && c.title === candTitle)) {
					candidates.push({artist: candArtist, title: candTitle});
				};
			};
			addCandidate(cleaned.artist, cleaned.title);
			if (primary) addCandidate(primary, cleaned.title);

			for (const cand of candidates) {
				const res = await this._queryPair(cand.artist, cand.title, seconds, cancellable, stale);
				if (stale()) return null;
				reliable = reliable || res.reliable;
				if (res.entry && (res.entry.synced || (entry.lines.length === 0 && res.entry.lines.length > 0))) {
					entry = res.entry;
				};
				if (entry.synced) break;
			};
		} catch (error) {
			if (stale()) return null;
			warn('music-lyrics-fetch', `Could not fetch lyrics: ${error.message}`);
		};

		this._cancellable = null;

		if (reliable) {
			storeLyrics(lyricsKey(artist, title), entry);
		};

		return entry;
	};

	_request(url, cancellable) {
		return new Promise(resolve => {
			const message = Soup.Message.new('GET', url);

			this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (session, result) => {
				try {
					const bytes = session.send_and_read_finish(result);
					const text = new TextDecoder().decode(bytes.get_data() ?? new Uint8Array());
					resolve({status: message.get_status(), text});
				} catch {
					resolve(null);
				};
			});
		});
	};
};
