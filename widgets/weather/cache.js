import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {getDataDir, loadJsonFromFileAsync, saveJsonToFileAsync} from '../../utils/storage.js';

export const DEFAULT_CACHE_DAYS = 4;
export const MAX_PAST_SLOT_AGE_MS = 6 * 60 * 60 * 1000;
export const DAILY_REFRESH_HOUR = 8;
export const DAILY_REFRESH_MINUTE = 0;
export const DAILY_REFRESH_SECOND = 5;

const DAY_MS = 24 * 60 * 60 * 1000;
const LOGIN1_BUS_NAME = 'org.freedesktop.login1';
const LOGIN1_MANAGER_IFACE = 'org.freedesktop.login1.Manager';
const LOGIN1_OBJECT_PATH = '/org/freedesktop/login1';

/**
 * Parse an ISO timestamp string returned by weather providers into UTC epoch milliseconds.
 * Naive strings (`YYYY-MM-DDTHH:MM` or `YYYY-MM-DD`) are interpreted using `utcOffsetSec`.
 *
 * @param {string} isoString
 * @param {number} [utcOffsetSec=0]
 * @returns {number|null}
 */
export function parseCityIsoToMs(isoString, utcOffsetSec = 0) {
	if (typeof isoString !== 'string')
		return null;
	const trimmed = isoString.trim();
	if (!trimmed)
		return null;

	const naiveMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
	if (naiveMatch) {
		const year = Number(naiveMatch[1]);
		const month = Number(naiveMatch[2]);
		const day = Number(naiveMatch[3]);
		const hour = Number(naiveMatch[4] ?? 0);
		const minute = Number(naiveMatch[5] ?? 0);
		const second = Number(naiveMatch[6] ?? 0);
		const offset = Number.isFinite(utcOffsetSec) ? utcOffsetSec : 0;
		return Date.UTC(year, month - 1, day, hour, minute, second) - offset * 1000;
	}

	const parsed = Date.parse(trimmed);
	return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Format a UTC epoch timestamp into a city-local `YYYY-MM-DD` key.
 *
 * @param {number} utcMs
 * @param {number} [utcOffsetSec=0]
 * @returns {string}
 */
export function cityDateKey(utcMs, utcOffsetSec = 0) {
	const offset = Number.isFinite(utcOffsetSec) ? utcOffsetSec : 0;
	const shifted = new Date(utcMs + offset * 1000);
	const y = shifted.getUTCFullYear();
	const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
	const d = String(shifted.getUTCDate()).padStart(2, '0');
	return `${y}-${m}-${d}`;
}

/**
 * Compute seconds remaining until the next local 08:00:05 AM trigger.
 *
 * @param {GLib.DateTime} [nowDateTime]
 * @returns {number}
 */
export function secondsUntilNext8Am(nowDateTime = GLib.DateTime.new_now_local()) {
	const tz = nowDateTime.get_timezone();
	let target = GLib.DateTime.new(
		tz,
		nowDateTime.get_year(),
		nowDateTime.get_month(),
		nowDateTime.get_day_of_month(),
		DAILY_REFRESH_HOUR,
		DAILY_REFRESH_MINUTE,
		DAILY_REFRESH_SECOND
	);
	if (target.difference(nowDateTime) <= 0)
		target = target.add_days(1);

	const diffSeconds = Math.ceil(target.difference(nowDateTime) / 1_000_000);
	return Math.max(1, diffSeconds);
}

/**
 * Compute seconds remaining until the next local `:00:05` hour boundary.
 *
 * @param {GLib.DateTime} [nowDateTime]
 * @returns {number}
 */
export function secondsUntilNextHour(nowDateTime = GLib.DateTime.new_now_local()) {
	const tz = nowDateTime.get_timezone();
	let target = GLib.DateTime.new(
		tz,
		nowDateTime.get_year(),
		nowDateTime.get_month(),
		nowDateTime.get_day_of_month(),
		nowDateTime.get_hour(),
		0,
		DAILY_REFRESH_SECOND
	);
	if (target.difference(nowDateTime) <= 0)
		target = target.add_hours(1);

	const diffSeconds = Math.ceil(target.difference(nowDateTime) / 1_000_000);
	return Math.max(1, diffSeconds);
}

/**
 * Return epoch milliseconds for today's local 08:00:00 if already reached, else yesterday's 08:00:00.
 *
 * @param {GLib.DateTime} [nowDateTime]
 * @returns {number}
 */
export function mostRecent8AmMs(nowDateTime = GLib.DateTime.new_now_local()) {
	const tz = nowDateTime.get_timezone();
	let scheduled = GLib.DateTime.new(
		tz,
		nowDateTime.get_year(),
		nowDateTime.get_month(),
		nowDateTime.get_day_of_month(),
		DAILY_REFRESH_HOUR,
		DAILY_REFRESH_MINUTE,
		0
	);
	if (scheduled.difference(nowDateTime) > 0)
		scheduled = scheduled.add_days(-1);

	return Math.round(scheduled.to_unix() * 1000);
}

/**
 * Determine whether a scheduled daily ~8:00 AM refresh is still owed.
 *
 * @param {number} updatedAtMs
 * @param {GLib.DateTime} [nowDateTime]
 * @returns {boolean}
 */
export function shouldCatchUpDailyRefresh(updatedAtMs, nowDateTime = GLib.DateTime.new_now_local()) {
	if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0)
		return true;

	const nowMs = Math.round(nowDateTime.to_unix() * 1000);
	const boundaryMs = mostRecent8AmMs(nowDateTime);
	return updatedAtMs < boundaryMs || (nowMs - updatedAtMs) >= DAY_MS;
}

/**
 * Drop expired hourly slots (keeping at most 1 active slot <= nowMs within MAX_PAST_SLOT_AGE_MS),
 * trim far-future entries beyond `maxDays`, and drop past daily entries before today.
 *
 * @param {object} cache
 * @param {number} [nowMs=Date.now()]
 * @param {number} [maxDays=DEFAULT_CACHE_DAYS]
 * @returns {object}
 */
export function pruneWeatherCache(cache, nowMs = Date.now(), maxDays = DEFAULT_CACHE_DAYS) {
	const raw = cache && typeof cache === 'object' ? cache : {};
	const utcOffsetSeconds = Number.isFinite(raw.utcOffsetSeconds) ? raw.utcOffsetSeconds : 0;
	const maxFutureMs = nowMs + maxDays * DAY_MS;
	const todayKey = cityDateKey(nowMs, utcOffsetSeconds);
	const maxDailyKey = cityDateKey(nowMs + (maxDays + 2) * DAY_MS, utcOffsetSeconds);

	const rawHourly = Array.isArray(raw.hourly) ? raw.hourly : [];
	const byTimestamp = new Map();
	for (const entry of rawHourly) {
		if (!entry || !Number.isFinite(entry.tsMs))
			continue;
		if (entry.tsMs > maxFutureMs)
			continue;
		byTimestamp.set(entry.tsMs, entry);
	}

	const sortedHourly = Array.from(byTimestamp.values()).sort((a, b) => a.tsMs - b.tsMs);
	let activePastEntry = null;
	const futureHourly = [];

	for (const entry of sortedHourly) {
		if (entry.tsMs <= nowMs) {
			activePastEntry = entry;
		} else {
			futureHourly.push(entry);
		}
	}

	const prunedHourly = [];
	if (activePastEntry && (nowMs - activePastEntry.tsMs) <= MAX_PAST_SLOT_AGE_MS)
		prunedHourly.push(activePastEntry);
	prunedHourly.push(...futureHourly);

	const rawDaily = Array.isArray(raw.daily) ? raw.daily : [];
	const byDate = new Map();
	for (const dayEntry of rawDaily) {
		if (!dayEntry || typeof dayEntry.date !== 'string')
			continue;
		if (dayEntry.date < todayKey || dayEntry.date > maxDailyKey)
			continue;
		byDate.set(dayEntry.date, dayEntry);
	}
	const prunedDaily = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));

	return {
		version: 1,
		key: typeof raw.key === 'string' ? raw.key : '',
		locationName: typeof raw.locationName === 'string' ? raw.locationName : '',
		utcOffsetSeconds,
		updatedAtMs: Number.isFinite(raw.updatedAtMs) ? raw.updatedAtMs : 0,
		hourly: prunedHourly,
		daily: prunedDaily,
	};
}

/**
 * Resolve the current hourly slot and remaining future multi-day entries from a cache object.
 *
 * @param {object} cache
 * @param {number} [nowMs=Date.now()]
 * @param {number} [maxDays=DEFAULT_CACHE_DAYS]
 * @returns {object|null}
 */
export function resolveWeatherFromCache(cache, nowMs = Date.now(), maxDays = DEFAULT_CACHE_DAYS) {
	if (!cache || typeof cache !== 'object')
		return null;

	const pruned = pruneWeatherCache(cache, nowMs, maxDays);
	let activeHour = null;

	for (const entry of pruned.hourly) {
		if (entry.tsMs <= nowMs && (nowMs - entry.tsMs) <= MAX_PAST_SLOT_AGE_MS)
			activeHour = entry;
	}
	if (!activeHour && pruned.hourly.length > 0 && (pruned.hourly[0].tsMs - nowMs) <= MAX_PAST_SLOT_AGE_MS)
		activeHour = pruned.hourly[0];

	if (!activeHour && pruned.daily.length === 0)
		return null;

	return {
		pruned,
		activeHour,
		daily: pruned.daily,
		updatedAtMs: pruned.updatedAtMs,
		utcOffsetSeconds: pruned.utcOffsetSeconds,
		locationName: pruned.locationName,
		key: pruned.key,
	};
}

/**
 * Manages one fixed pruned JSON cache file per weather provider under the extension's data directory.
 */
export class WeatherCacheStore {
	constructor(fileName) {
		this._dirPath = getDataDir('weather');
		this._filePath = GLib.build_filenamev([this._dirPath, fileName]);
	}

	get filePath() {
		return this._filePath;
	}

	/**
	 * Load cached entries asynchronously, prune expired slots, and purge mismatched/empty files.
	 *
	 * @param {string} expectedKey
	 * @param {Gio.Cancellable|null} [cancellable=null]
	 * @returns {Promise<object|null>}
	 */
	load(expectedKey, cancellable = null) {
		return new Promise(resolve => {
			loadJsonFromFileAsync(this._filePath, data => {
				if (cancellable?.is_cancelled()) {
					resolve(null);
					return;
				}
				if (!data || typeof data !== 'object') {
					resolve(null);
					return;
				}
				if (expectedKey && data.key !== expectedKey) {
					this.deleteFile();
					resolve(null);
					return;
				}

				const rawHourlyCount = Array.isArray(data.hourly) ? data.hourly.length : 0;
				const rawDailyCount = Array.isArray(data.daily) ? data.daily.length : 0;
				const pruned = pruneWeatherCache(data, Date.now());

				if (pruned.hourly.length === 0 && pruned.daily.length === 0) {
					this.deleteFile();
					resolve(null);
					return;
				}

				if (pruned.hourly.length !== rawHourlyCount || pruned.daily.length !== rawDailyCount)
					this.save(pruned);

				resolve(pruned);
			}, cancellable);
		});
	}

	/**
	 * Prune old entries and persist the cache asynchronously, or delete the file if empty.
	 *
	 * @param {object} cache
	 * @param {Gio.Cancellable|null} [cancellable=null]
	 */
	save(cache, cancellable = null) {
		if (!cache || typeof cache !== 'object')
			return;
		const pruned = pruneWeatherCache(cache, Date.now());
		if (pruned.hourly.length === 0 && pruned.daily.length === 0) {
			this.deleteFile();
			return;
		}
		saveJsonToFileAsync(this._filePath, pruned, cancellable);
	}

	/**
	 * Delete the cache file asynchronously so stale city/expired data leaves no leftovers.
	 */
	deleteFile() {
		try {
			const file = Gio.File.new_for_path(this._filePath);
			file.delete_async(GLib.PRIORITY_DEFAULT, null, (target, res) => {
				try {
					target.delete_finish(res);
				} catch (_error) {
					// Ignore missing cache file on cleanup.
				}
			});
		} catch (_error) {
			// Ignore cleanup failures.
		}
	}
}

/**
 * Lightweight event-driven scheduler for daily ~8:00 AM weather pre-fetch,
 * top-of-hour offline slot advancement, resume-from-sleep wakeups, and reconnect catch-ups.
 */
export class WeatherRefreshScheduler {
	constructor({onDailyRefresh, onHourTick, onWake, onNetworkAvailable} = {}) {
		this._onDailyRefresh = onDailyRefresh ?? null;
		this._onHourTick = onHourTick ?? null;
		this._onWake = onWake ?? null;
		this._onNetworkAvailable = onNetworkAvailable ?? null;

		this._dailyTimerId = 0;
		this._hourTimerId = 0;
		this._sleepSubId = 0;
		this._networkMonitor = null;
		this._networkSignalId = 0;
		this._started = false;
	}

	start() {
		if (this._started)
			return;
		this._started = true;
		this._scheduleDaily8Am();
		this._scheduleNextHour();
		this._bindSleepMonitor();
		this._bindNetworkMonitor();
	}

	_scheduleDaily8Am() {
		if (this._dailyTimerId) {
			GLib.source_remove(this._dailyTimerId);
			this._dailyTimerId = 0;
		}
		if (!this._started)
			return;

		const delaySeconds = secondsUntilNext8Am();
		this._dailyTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delaySeconds, () => {
			this._dailyTimerId = 0;
			if (!this._started)
				return GLib.SOURCE_REMOVE;
			this._scheduleDaily8Am();
			this._onDailyRefresh?.();
			return GLib.SOURCE_REMOVE;
		});
	}

	_scheduleNextHour() {
		if (this._hourTimerId) {
			GLib.source_remove(this._hourTimerId);
			this._hourTimerId = 0;
		}
		if (!this._started)
			return;

		const delaySeconds = secondsUntilNextHour();
		this._hourTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delaySeconds, () => {
			this._hourTimerId = 0;
			if (!this._started)
				return GLib.SOURCE_REMOVE;
			this._scheduleNextHour();
			this._onHourTick?.();
			return GLib.SOURCE_REMOVE;
		});
	}

	_bindSleepMonitor() {
		try {
			this._sleepSubId = Gio.DBus.system.signal_subscribe(
				LOGIN1_BUS_NAME,
				LOGIN1_MANAGER_IFACE,
				'PrepareForSleep',
				LOGIN1_OBJECT_PATH,
				null,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, _path, _iface, _signal, params) => {
					if (!this._started)
						return;
					const [aboutToSuspend] = params.deepUnpack();
					if (aboutToSuspend)
						return;
					this._scheduleDaily8Am();
					this._scheduleNextHour();
					this._onWake?.();
				}
			);
		} catch (_error) {
			this._sleepSubId = 0;
		}
	}

	_bindNetworkMonitor() {
		try {
			this._networkMonitor = Gio.NetworkMonitor.get_default();
			if (!this._networkMonitor)
				return;
			this._networkSignalId = this._networkMonitor.connect('network-changed', (_mon, available) => {
				if (this._started && available)
					this._onNetworkAvailable?.();
			});
		} catch (_error) {
			this._networkMonitor = null;
			this._networkSignalId = 0;
		}
	}

	stop() {
		this._started = false;
		if (this._dailyTimerId) {
			GLib.source_remove(this._dailyTimerId);
			this._dailyTimerId = 0;
		}
		if (this._hourTimerId) {
			GLib.source_remove(this._hourTimerId);
			this._hourTimerId = 0;
		}
		if (this._sleepSubId) {
			try {
				Gio.DBus.system.signal_unsubscribe(this._sleepSubId);
			} catch (_error) {
				// Ignore teardown errors when bus is unavailable.
			}
			this._sleepSubId = 0;
		}
		if (this._networkMonitor && this._networkSignalId) {
			this._networkMonitor.disconnect(this._networkSignalId);
			this._networkSignalId = 0;
		}
		this._networkMonitor = null;
	}
}
