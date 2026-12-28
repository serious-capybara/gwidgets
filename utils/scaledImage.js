import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

const MAX_CONTENT_CACHE_ENTRIES = 24;
const contentCache = new Map();
const inFlightLoads = new Map();
let sharedLoadCancellable = null;

function getSharedCancellable() {
	if (!sharedLoadCancellable || sharedLoadCancellable.is_cancelled()) {
		sharedLoadCancellable = new Gio.Cancellable();
	}
	return sharedLoadCancellable;
}

function cacheSet(key, value) {
	if (contentCache.has(key)) {
		contentCache.delete(key);
	} else if (contentCache.size >= MAX_CONTENT_CACHE_ENTRIES) {
		const oldest = contentCache.keys().next().value;
		if (oldest !== undefined) contentCache.delete(oldest);
	}
	contentCache.set(key, value);
}

function queryStampAsync(file, cancellable) {
	return new Promise(resolve => {
		file.query_info_async(
			'time::modified,time::modified-usec,standard::size',
			Gio.FileQueryInfoFlags.NONE,
			GLib.PRIORITY_DEFAULT,
			cancellable,
			(source, res) => {
				try {
					const info = source.query_info_finish(res);
					const sec = info.get_attribute_uint64('time::modified');
					const usec = info.get_attribute_uint32('time::modified-usec');
					const size = info.get_size();
					resolve(`${sec}:${usec}:${size}`);
				} catch {
					resolve(null);
				}
			}
		);
	});
}

function getFileInfoAsync(path, cancellable) {
	return new Promise(resolve => {
		GdkPixbuf.Pixbuf.get_file_info_async(path, cancellable, (_obj, res) => {
			try {
				const [, width, height] = GdkPixbuf.Pixbuf.get_file_info_finish(res);
				resolve(width > 0 && height > 0 ? {width, height} : null);
			} catch {
				resolve(null);
			}
		});
	});
}

function readFileStreamAsync(file, cancellable) {
	return new Promise(resolve => {
		file.read_async(GLib.PRIORITY_DEFAULT, cancellable, (source, res) => {
			try {
				resolve(source.read_finish(res));
			} catch {
				resolve(null);
			}
		});
	});
}

function loadPixbufFromStreamAtScaleAsync(stream, width, height, cancellable) {
	return new Promise(resolve => {
		GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, width, height, true, cancellable, (_obj, res) => {
			try {
				resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(res));
			} catch {
				resolve(null);
			}
		});
	});
}

export function imageContentFromPixbuf(pixbuf, targetWidth, targetHeight) {
	const oriented = pixbuf.apply_embedded_orientation() ?? pixbuf;
	const pw = oriented.get_width();
	const ph = oriented.get_height();
	if (pw <= 0 || ph <= 0) return null;

	let cropW = pw;
	let cropH = ph;
	const targetAspect = targetWidth / Math.max(1, targetHeight);
	const pixAspect = pw / ph;

	if (pixAspect > targetAspect) {
		cropW = Math.max(1, Math.round(ph * targetAspect));
	} else if (pixAspect < targetAspect) {
		cropH = Math.max(1, Math.round(pw / targetAspect));
	}

	const cropX = Math.max(0, Math.floor((pw - cropW) / 2));
	const cropY = Math.max(0, Math.floor((ph - cropH) / 2));
	const clippedW = Math.min(cropW, pw - cropX);
	const clippedH = Math.min(cropH, ph - cropY);

	const finalPixbuf = (clippedW !== pw || clippedH !== ph)
		? oriented.new_subpixbuf(cropX, cropY, clippedW, clippedH)
		: oriented;

	const content = new St.ImageContent({
		preferred_width: Math.max(1, Math.round(targetWidth)),
		preferred_height: Math.max(1, Math.round(targetHeight)),
	});
	const format = finalPixbuf.get_has_alpha()
		? Cogl.PixelFormat.RGBA_8888
		: Cogl.PixelFormat.RGB_888;
	const bytes = finalPixbuf.read_pixel_bytes();
	const args = [bytes, format, finalPixbuf.get_width(), finalPixbuf.get_height(), finalPixbuf.get_rowstride()];

	if (content.set_bytes.length >= 6) {
		const coglContext = global.backend?.get_cogl_context?.()
			?? global.context?.get_backend?.()?.get_cogl_context?.()
			?? global.stage?.get_context?.()?.get_backend?.()?.get_cogl_context?.()
			?? global.stage?.context?.get_backend?.()?.get_cogl_context?.();
		if (!coglContext) return null;
		content.set_bytes(coglContext, ...args);
	} else {
		content.set_bytes(...args);
	}
	return content;
}

async function decodeAndUploadAsync(file, path, reqW, reqH, sharedCancellable) {
	const info = await getFileInfoAsync(path, sharedCancellable);
	if (!info || sharedCancellable.is_cancelled()) return null;

	const coverScale = Math.max(reqW / info.width, reqH / info.height);
	const rotScale = Math.max(reqW / info.height, reqH / info.width);
	const scale = Math.min(1, Math.max(coverScale, rotScale));
	const loadW = Math.max(1, Math.round(info.width * scale));
	const loadH = Math.max(1, Math.round(info.height * scale));

	const stream = await readFileStreamAsync(file, sharedCancellable);
	if (!stream || sharedCancellable.is_cancelled()) return null;

	try {
		const pixbuf = await loadPixbufFromStreamAtScaleAsync(stream, loadW, loadH, sharedCancellable);
		if (!pixbuf || sharedCancellable.is_cancelled()) return null;
		return imageContentFromPixbuf(pixbuf, reqW, reqH);
	} catch {
		return null;
	} finally {
		try {
			stream.close_async(GLib.PRIORITY_LOW, null, null);
		} catch {
		}
	}
}

export async function loadScaledImageContentAsync(uriOrPath, targetWidth, targetHeight, cancellable = null) {
	if (!uriOrPath || targetWidth <= 0 || targetHeight <= 0 || cancellable?.is_cancelled()) {
		return null;
	}
	const lower = uriOrPath.toLowerCase();
	if (lower.startsWith('http://') || lower.startsWith('https://') || lower.endsWith('.gif')) {
		return null;
	}

	const file = uriOrPath.startsWith('file://')
		? Gio.File.new_for_uri(uriOrPath)
		: Gio.File.new_for_path(uriOrPath);
	const path = file.get_path();
	if (!path) return null;

	const scaleFactor = St.ThemeContext.get_for_stage(global.stage)?.scale_factor ?? 1;
	const reqW = Math.max(1, Math.round(targetWidth * scaleFactor));
	const reqH = Math.max(1, Math.round(targetHeight * scaleFactor));
	const cacheKey = `${path}|${reqW}x${reqH}`;

	const sharedCancellable = getSharedCancellable();
	const stamp = await queryStampAsync(file, cancellable);
	if (cancellable?.is_cancelled()) return null;

	if (stamp !== null) {
		const cached = contentCache.get(cacheKey);
		if (cached && cached.stamp === stamp) {
			cacheSet(cacheKey, cached);
			return cached.content;
		}
	}

	const flightKey = `${cacheKey}|${stamp ?? ''}`;
	let pending = inFlightLoads.get(flightKey);
	if (!pending) {
		pending = decodeAndUploadAsync(file, path, reqW, reqH, sharedCancellable)
			.then(content => {
				if (inFlightLoads.get(flightKey) === pending) {
					inFlightLoads.delete(flightKey);
				}
				if (content && stamp !== null && !sharedCancellable.is_cancelled()) {
					cacheSet(cacheKey, {stamp, content});
				}
				return content;
			})
			.catch(() => {
				if (inFlightLoads.get(flightKey) === pending) {
					inFlightLoads.delete(flightKey);
				}
				return null;
			});
		inFlightLoads.set(flightKey, pending);
	}

	const content = await pending;
	if (cancellable?.is_cancelled()) return null;
	return content;
}

export function clearScaledImageCache() {
	sharedLoadCancellable?.cancel();
	sharedLoadCancellable = null;
	inFlightLoads.clear();
	contentCache.clear();
}
