import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';
import {getSharedHttpSession} from '../../utils/http.js';
import {loadScaledImageContentAsync, imageContentFromPixbuf} from '../../utils/scaledImage.js';

const MAX_URI_LENGTH = 4096, MAX_DATA_URI_LENGTH = 2 * 1024 * 1024, MAX_ARTWORK_BYTES = 8 * 1024 * 1024;
const FILE_DEBOUNCE_MS = 120, FILE_VERIFY_DELAYS_MS = [250, 650];
const {CREATED, CHANGED, CHANGES_DONE_HINT, ATTRIBUTE_CHANGED} = Gio.FileMonitorEvent;
const MONITOR_EVENTS = new Set([CREATED, CHANGED, CHANGES_DONE_HINT, ATTRIBUTE_CHANGED]);

let cacheSeq = 0, activeRemote = null, inFlightRemote = null;

export function safeArtworkUri(value) {
	if (typeof value !== 'string') return null;
	const raw = value.trim();
	if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return null;
	if (raw.slice(0, 5).toLowerCase() === 'data:') {
		if (raw.length > MAX_DATA_URI_LENGTH) return null;
		const match = raw.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i);
		return match ? `data:image/${match[1].toLowerCase()};base64,${match[2]}` : null;
	}
	if (raw.length > MAX_URI_LENGTH) return null;
	let parsed;
	try { parsed = GLib.Uri.parse(raw, GLib.UriFlags.NONE); } catch { return null; }
	const scheme = parsed.get_scheme()?.toLowerCase();
	const host = parsed.get_host();
	if (scheme === 'http' || scheme === 'https') {
		if (!/^https?:\/\//i.test(raw) || !host) return null;
	} else if (scheme === 'file') {
		const path = parsed.get_path();
		if (!raw.toLowerCase().startsWith('file://') || (host && host !== 'localhost') || !path?.startsWith('/') || path.length <= 1) return null;
	} else return null;
	const normalized = parsed.to_string();
	return normalized.length <= MAX_URI_LENGTH ? normalized : null;
}

function decodeBytesToContent(bytes, reqW, reqH) {
	if (!bytes || bytes.get_size() === 0 || bytes.get_size() > MAX_ARTWORK_BYTES) return null;
	const loader = new GdkPixbuf.PixbufLoader();
	let closed = false;
	const sizeSigId = loader.connect('size-prepared', (_l, origW, origH) => {
		if (origW <= 0 || origH <= 0) return;
		// Account for EXIF orientation applied later by imageContentFromPixbuf.
		const scale = Math.min(1, Math.max(reqW / origW, reqH / origH, reqW / origH, reqH / origW));
		loader.set_size(Math.max(1, Math.round(origW * scale)), Math.max(1, Math.round(origH * scale)));
	});
	try {
		loader.write_bytes(bytes); loader.close(); closed = true;
		const pixbuf = loader.get_pixbuf();
		return pixbuf ? imageContentFromPixbuf(pixbuf, reqW, reqH) : null;
	} catch { return null; } finally {
		loader.disconnect(sizeSigId);
		if (!closed) { try { loader.close(); } catch {} }
	}
}

async function awaitRemoteEntry(entry, cancellable) {
	if (cancellable?.is_cancelled()) return null;
	const token = Symbol();
	entry.waiters.add(token);
	let cancelSigId = 0;
	try {
		return await new Promise(resolve => {
			let settled = false;
			const finish = value => { if (!settled) { settled = true; resolve(value); } };
			if (cancellable) {
				cancelSigId = cancellable.connect(() => {
					entry.waiters.delete(token);
					if (entry.waiters.size === 0) { entry.fetchCancellable.cancel(); if (inFlightRemote === entry) inFlightRemote = null; }
					finish(null);
				});
			}
			entry.promise.then(finish, () => finish(null));
		});
	} finally {
		if (cancelSigId && cancellable) cancellable.disconnect(cancelSigId);
		entry.waiters.delete(token);
	}
}

function startRemoteFetch(safeUri, cacheKey, seq) {
	const fetchCancellable = new Gio.Cancellable();
	const msg = Soup.Message.new('GET', safeUri);
	if (!msg) return null;
	const entry = {seq, cacheKey, uri: safeUri, fetchCancellable, waiters: new Set(), promise: null};
	let headersSigId = msg.connect('got-headers', () => {
		const status = msg.get_status();
		if (status >= 200 && status < 300 && (msg.get_response_headers()?.get_content_length?.() ?? 0) > MAX_ARTWORK_BYTES) fetchCancellable.cancel();
	});
	const detach = () => { if (headersSigId) { msg.disconnect(headersSigId); headersSigId = 0; } };
	entry.promise = new Promise(resolve => {
		try {
			getSharedHttpSession().send_and_read_async(msg, GLib.PRIORITY_DEFAULT, fetchCancellable, (session, res) => {
				detach();
				let resultBytes = null;
				try {
					const bytes = session.send_and_read_finish(res);
					const status = msg.get_status();
					if (seq === cacheSeq && !fetchCancellable.is_cancelled() && status >= 200 && status < 300 &&
						bytes?.get_size() > 0 && bytes.get_size() <= MAX_ARTWORK_BYTES) resultBytes = bytes;
				} catch { resultBytes = null; }
				if (inFlightRemote === entry) {
					inFlightRemote = null;
					if (resultBytes && seq === cacheSeq) activeRemote = {cacheKey, uri: safeUri, bytes: resultBytes};
				}
				resolve(resultBytes);
			});
		} catch { detach(); if (inFlightRemote === entry) inFlightRemote = null; resolve(null); }
	});
	inFlightRemote = entry;
	return entry;
}

export async function loadArtworkContentAsync(uri, width, height, cancellable = null, options = {}) {
	const safeUri = safeArtworkUri(uri);
	if (!safeUri || width <= 0 || height <= 0 || cancellable?.is_cancelled()) return null;
	const cacheKey = options?.cacheKey ?? null;
	if (activeRemote && (activeRemote.cacheKey !== cacheKey || activeRemote.uri !== safeUri)) activeRemote = null;
	if (inFlightRemote && (inFlightRemote.cacheKey !== cacheKey || inFlightRemote.uri !== safeUri)) {
		inFlightRemote.fetchCancellable.cancel();
		inFlightRemote = null;
	}
	if (safeUri.startsWith('file://')) return loadScaledImageContentAsync(safeUri, width, height, cancellable);
	const scaleFactor = globalThis.global?.stage
		? (St.ThemeContext.get_for_stage(globalThis.global.stage)?.scale_factor ?? 1)
		: 1;
	const reqW = Math.max(1, Math.round(width * scaleFactor)), reqH = Math.max(1, Math.round(height * scaleFactor));
	if (safeUri.startsWith('data:')) {
		const idx = safeUri.indexOf('base64,');
		let decoded;
		try { decoded = idx >= 0 ? GLib.base64_decode(safeUri.slice(idx + 7)) : null; } catch { return null; }
		if (!decoded?.length || decoded.length > MAX_ARTWORK_BYTES || cancellable?.is_cancelled()) return null;
		return decodeBytesToContent(GLib.Bytes.new(decoded), reqW, reqH);
	}
	const seq = cacheSeq;
	let bytes = (activeRemote?.cacheKey === cacheKey && activeRemote?.uri === safeUri) ? activeRemote.bytes : null;
	if (!bytes) {
		const entry = (inFlightRemote?.seq === seq && !inFlightRemote.fetchCancellable.is_cancelled())
			? inFlightRemote : startRemoteFetch(safeUri, cacheKey, seq);
		if (!entry) return null;
		bytes = await awaitRemoteEntry(entry, cancellable);
	}
	if (!bytes || seq !== cacheSeq || cancellable?.is_cancelled()) return null;
	return decodeBytesToContent(bytes, reqW, reqH);
}

export function clearArtworkCache() {
	cacheSeq++;
	activeRemote = null;
	if (inFlightRemote) { inFlightRemote.fetchCancellable.cancel(); inFlightRemote = null; }
}

function queryStampAsync(file, cancellable) {
	return new Promise(resolve => {
		file.query_info_async('time::modified,time::modified-usec,standard::size', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (source, res) => {
			try {
				const info = source.query_info_finish(res);
				resolve(`${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}:${info.get_size()}`);
			} catch { resolve(null); }
		});
	});
}

export function watchArtworkFile(uri, onChanged) {
	const safeUri = safeArtworkUri(uri);
	if (!safeUri?.startsWith('file://') || typeof onChanged !== 'function') return {destroy() {}};
	let destroyed = false, monitor = null, monitorSigId = 0, debounceId = 0, checkingDebounce = false, stampReady = false, lastStamp = null;
	const cancellable = new Gio.Cancellable();
	const file = Gio.File.new_for_uri(safeUri);
	const verifyTimers = new Set();
	const emitChange = stamp => {
		if (destroyed || cancellable.is_cancelled()) return;
		if (stamp !== undefined) { lastStamp = stamp; stampReady = true; }
		onChanged();
	};
	queryStampAsync(file, cancellable).then(stamp => { if (!destroyed && !stampReady) { lastStamp = stamp; stampReady = true; } });
	try {
		monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
		monitorSigId = monitor.connect('changed', (_mon, _f, _other, eventType) => {
			if (!MONITOR_EVENTS.has(eventType) || destroyed) return;
			if (debounceId) GLib.Source.remove(debounceId);
			debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FILE_DEBOUNCE_MS, () => {
				debounceId = 0;
				if (destroyed || cancellable.is_cancelled()) return GLib.SOURCE_REMOVE;
				checkingDebounce = true;
				queryStampAsync(file, cancellable).then(stamp => { checkingDebounce = false; emitChange(stamp); });
				return GLib.SOURCE_REMOVE;
			});
		});
	} catch { monitor = null; }
	for (const delayMs of FILE_VERIFY_DELAYS_MS) {
		const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
			verifyTimers.delete(id);
			if (destroyed || cancellable.is_cancelled() || debounceId || checkingDebounce) return GLib.SOURCE_REMOVE;
			queryStampAsync(file, cancellable).then(stamp => {
				if (!destroyed && !cancellable.is_cancelled() && !debounceId && !checkingDebounce &&
					stamp !== null && stampReady && stamp !== lastStamp) emitChange(stamp);
			});
			return GLib.SOURCE_REMOVE;
		});
		verifyTimers.add(id);
	}
	return {
		destroy() {
			if (destroyed) return;
			destroyed = true;
			cancellable.cancel();
			if (debounceId) { GLib.Source.remove(debounceId); debounceId = 0; }
			for (const id of verifyTimers) GLib.Source.remove(id);
			verifyTimers.clear();
			if (monitor) {
				if (monitorSigId) { monitor.disconnect(monitorSigId); monitorSigId = 0; }
				monitor.cancel(); monitor = null;
			}
		},
	};
}
