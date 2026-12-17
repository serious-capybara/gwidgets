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

function fallbackTitleFromUrl(rawUrl) {
	const value = typeof rawUrl === 'string' ? rawUrl.trim() : '';
	if (!value) return null;
	const clean = value.split(/[?#]/)[0];
	const segment = clean.split('/').pop() ?? '';
	if (!segment) return null;
	try {
		const decoded = decodeURIComponent(segment);
		const stripped = decoded.replace(/\.[a-z0-9]{1,8}$/i, '').trim();
		return stripped || decoded;
	} catch {
		return segment.replace(/\.[a-z0-9]{1,8}$/i, '').trim() || segment;
	};
};

/**
 * Determine whether an unattached or background MPRIS PropertiesChanged event
 * should trigger player selection reconsideration.
 */
export function shouldReconsiderOnSignal({changed, sender, currentName, currentSender, isPlaying}) {
	if (!changed || typeof changed !== 'object') return false;
	if (currentName && currentSender && sender && sender === currentSender) return false;

	const statusChanged = changed.PlaybackStatus !== undefined;
	const metaChanged = changed.Metadata !== undefined;
	if (!statusChanged && !metaChanged) return false;

	if (!currentName) return true;

	const status = statusChanged ? variantValue(changed.PlaybackStatus) : null;
	if (status === 'Playing') return true;
	return !isPlaying && metaChanged;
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
	const rawTitle = variantValue(md['xesam:title']);
	const title = (typeof rawTitle === 'string' && rawTitle.trim().length > 0)
		? rawTitle
		: fallbackTitleFromUrl(variantValue(md['xesam:url']));

	return {
		title: title ?? null,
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
	trackSwitchGuardUntil = 0,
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

	const atFullEnd = length > 10000000 && value >= length - 250000;
	if (nowUs < trackSwitchGuardUntil && playing &&
		(value > 15000000 || (length > 10000000 && value >= length - 2000000) || value - predicted > 10000000)) {
		return {accepted: false, nextRawPos: lastRawPos, nextStaleCount: staleCount, position: current};
	};

	const sameAsLast = lastRawPos !== null && Math.abs(value - lastRawPos) < 50000;
	const nextStaleCount = sameAsLast ? staleCount + 1 : 0;

	if (!remote && playing && atFullEnd && current < length - 10000000) {
		const isConfirming = !force && (lastRawPos === null || !sameAsLast);
		if (sameAsLast || isConfirming) {
			return {accepted: false, nextRawPos: value, nextStaleCount, position: current};
		};
	};

	const largeReset = !remote && current - value > 10000000 && nextStaleCount >= 1;
	if (sameAsLast && playing && current > value + 200000 && !largeReset) {
		return {accepted: false, nextRawPos: value, nextStaleCount, position: current};
	};

	const trustZero = force || nowUs < trustZeroUntil || largeReset;
	if (!validPlayerPosition(value, current, length, status, trustZero)) {
		return {accepted: false, nextRawPos: value, nextStaleCount, position: current};
	};

	const bounded = boundedPosition(value, length);
	const drift = Math.abs(bounded - predicted);
	if (!force && remote && playing && bounded < predicted && (predicted - bounded) < 2500000) {
		return {accepted: false, nextRawPos: value, nextStaleCount, position: current};
	};
	const minDriftUs = remote ? 180000 : 45000;
	if (!force && playing && rate === 1 && drift < minDriftUs) {
		return {accepted: false, nextRawPos: value, nextStaleCount, position: current};
	};

	return {accepted: true, nextRawPos: value, nextStaleCount, position: bounded};
};
