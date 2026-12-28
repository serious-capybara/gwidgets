import Gio from 'gi://Gio';

const MAX_CACHE_ENTRIES = 256;
const appInfoCache = new Map();
let gioUnixModule = null;
let gioUnixPromise = null;

export async function ensureGioUnix() {
	if (gioUnixModule) return gioUnixModule;
	if (!gioUnixPromise) {
		gioUnixPromise = import('gi://GioUnix')
			.then(mod => {
				gioUnixModule = mod.default ?? mod;
				return gioUnixModule;
			})
			.catch(() => null);
	}
	return gioUnixPromise;
}

export function resolveDesktopAppInfo(appKey) {
	if (!appKey) return null;
	ensureGioUnix();
	if (!appKey) return null;
	if (appInfoCache.has(appKey)) {
		return appInfoCache.get(appKey);
	}
	let info = null;
	try {
		const AppInfoClass = gioUnixModule?.DesktopAppInfo?.new ? gioUnixModule.DesktopAppInfo : Gio.DesktopAppInfo;
		info = AppInfoClass?.new ? AppInfoClass.new(appKey) : null;
	} catch {
		info = null;
	}
	if (appInfoCache.size >= MAX_CACHE_ENTRIES) {
		const oldest = appInfoCache.keys().next().value;
		if (oldest !== undefined) appInfoCache.delete(oldest);
	}
	appInfoCache.set(appKey, info);
	return info;
}

export function cleanupDesktopAppInfoCache() {
	appInfoCache.clear();
}
