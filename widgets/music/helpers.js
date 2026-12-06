import GLib from 'gi://GLib';

export const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
export const PLAYER_PATH = '/org/mpris/MediaPlayer2';
export const DBUS_IFACE = 'org.freedesktop.DBus.Properties';
export const NO_TRACK_PATH = '/org/mpris/MediaPlayer2/TrackList/NoTrack';
export const BROWSER_MARKERS = ['chromium', 'chrome', 'brave', 'vivaldi', 'opera', 'edge', 'yandex', 'thorium', 'helium', 'firefox'];

export function monotonicUs() {
	return GLib.get_monotonic_time();
};

export function isBrowserName(name) {
	const lower = String(name ?? '').toLowerCase();
	return BROWSER_MARKERS.some(marker => lower.includes(marker));
};

export function isRemoteBridge(name) {
	const lower = String(name ?? '').toLowerCase();
	return lower.includes('gsconnect') || lower.includes('kdeconnect');
};

export function variantValue(value) {
	return value instanceof GLib.Variant ? value.deep_unpack() : value;
};

export function parseMetadata(metadata) {
	const md = variantValue(metadata) ?? {};
	let artist = variantValue(md['xesam:artist']);

	if (Array.isArray(artist)) {
		artist = artist.join(' / ');
	} else if (artist && typeof artist === 'object') {
		artist = String(artist);
	};

	const rawTrackId = variantValue(md['mpris:trackid']);

	return {
		title: variantValue(md['xesam:title']) ?? null,
		artist: typeof artist === 'string' && artist.length > 0 ? artist : null,
		artUrl: variantValue(md['mpris:artUrl']) ?? null,
		length: Math.max(0, Number(variantValue(md['mpris:length']) ?? 0)),
		trackId: typeof rawTrackId === 'string' && rawTrackId.length > 0 ? rawTrackId : null,
		asText: variantValue(md['xesam:asText']) ?? null,
	};
};

export function safeTrackObjectPath(trackId) {
	const candidate = typeof trackId === 'string' ? trackId.trim() : '';
	if (candidate && GLib.Variant.is_object_path(candidate)) {
		return candidate;
	};
	return NO_TRACK_PATH;
};

export function formatUs(us) {
	const ms = Math.max(0, Math.round((Number(us) || 0) / 1000));
	const minutes = Math.floor(ms / 60000);
	const seconds = Math.floor((ms % 60000) / 1000);

	return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

export function boundedPosition(position, length) {
	const value = Number(position);
	const safe = Number.isFinite(value) ? Math.max(0, value) : 0;

	return length > 0 ? Math.min(safe, length) : safe;
};

export function validPlayerPosition(value, current, length, status, trustZero = false) {
	if (!Number.isFinite(value) || value < 0) return false;
	if (trustZero) return true;

	return !(value < 500000 && current > 2000000 && status !== 'Stopped' &&
		(!length || current < length - 2000000));
};

/**
 * Filter stale/unchanged polled positions (e.g., remote bridges that cache Position)
 * while accepting genuine seeks and forward progress.
 */
export function resolvePolledPosition({
	value,
	current,
	length,
	status,
	lastRawPos,
	staleCount = 0,
	predicted,
	nowUs,
	trustZeroUntil,
	seekGuardUntil = 0,
	seekTarget = null,
	beforeSeek = null,
	remote,
	playing,
	rate,
	force,
}) {
	if (!force && nowUs < seekGuardUntil && beforeSeek !== null && seekTarget !== null &&
		Math.abs(seekTarget - beforeSeek) >= 1000000 &&
		Math.abs(value - beforeSeek) < 600000 && Math.abs(value - seekTarget) > 800000) {
		return {accepted: false, nextRawPos: lastRawPos, nextStaleCount: staleCount, position: current};
	};

	const sameAsLast = lastRawPos !== null && Math.abs(value - lastRawPos) < 50000;
	const nextStaleCount = sameAsLast ? staleCount + 1 : 0;
	if (sameAsLast && playing && current > value + 200000) {
		const allowCoarseSkip = !remote && value >= 250000 && (current - value) < 1050000 && nextStaleCount < 2;
		if (remote || allowCoarseSkip) {
			return {accepted: false, nextRawPos: value, nextStaleCount, position: current};
		};
	};

	const repeatedLocalZero = !remote && sameAsLast && playing && nextStaleCount >= 2 &&
		lastRawPos !== null && lastRawPos < 500000 && value < 500000;
	const trustZero = force || nowUs < trustZeroUntil || repeatedLocalZero;
	if (!validPlayerPosition(value, current, length, status, trustZero)) {
		return {accepted: false, nextRawPos: value, nextStaleCount, position: current};
	};

	const bounded = boundedPosition(value, length);
	const drift = Math.abs(bounded - predicted);
	if (!force && remote && playing && bounded < predicted && (predicted - bounded) < 2500000) {
		return {accepted: false, nextRawPos: value, nextStaleCount, position: current};
	};
	const minDriftUs = remote ? 180000 : 45000;
	const localStallRecovery = !remote && sameAsLast && playing && current > value + 200000;
	if (!force && playing && rate === 1 && drift < minDriftUs && !localStallRecovery) {
		return {accepted: false, nextRawPos: value, nextStaleCount, position: current};
	};

	return {accepted: true, nextRawPos: value, nextStaleCount, position: bounded};
};
