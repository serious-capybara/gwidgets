import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {warn} from '../../logger.js';
import {getSharedHttpSession} from '../../utils/http.js';
import {
	WeatherCacheStore,
	cityDateKey,
	parseCityIsoToMs,
	pruneWeatherCache,
	resolveWeatherFromCache,
	shouldCatchUpDailyRefresh,
} from './cache.js';

export const cacheTtlMs = 15 * 60 * 1000;

const REFRESH_SECONDS = 900;
const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

const decoder = new TextDecoder();

const WEATHER_CODES = new Map([
	[0, ['Clear sky', 'weather-clear', 'weather-clear-night']],
	[1, ['Mainly clear', 'weather-few-clouds', 'weather-few-clouds-night']],
	[2, ['Partly cloudy', 'weather-few-clouds', 'weather-few-clouds-night']],
	[3, ['Overcast', 'weather-overcast', 'weather-overcast']],
	[45, ['Fog', 'weather-fog', 'weather-fog']],
	[48, ['Rime fog', 'weather-fog', 'weather-fog']],
	[51, ['Light drizzle', 'weather-showers-scattered', 'weather-showers-scattered']],
	[53, ['Drizzle', 'weather-showers-scattered', 'weather-showers-scattered']],
	[55, ['Heavy drizzle', 'weather-showers', 'weather-showers']],
	[56, ['Freezing drizzle', 'weather-showers', 'weather-showers']],
	[57, ['Heavy freezing drizzle', 'weather-showers', 'weather-showers']],
	[61, ['Light rain', 'weather-showers-scattered', 'weather-showers-scattered']],
	[63, ['Rain', 'weather-showers', 'weather-showers']],
	[65, ['Heavy rain', 'weather-showers', 'weather-showers']],
	[66, ['Freezing rain', 'weather-showers', 'weather-showers']],
	[67, ['Heavy freezing rain', 'weather-showers', 'weather-showers']],
	[71, ['Light snow', 'weather-snow', 'weather-snow']],
	[73, ['Snow', 'weather-snow', 'weather-snow']],
	[75, ['Heavy snow', 'weather-snow', 'weather-snow']],
	[77, ['Snow grains', 'weather-snow', 'weather-snow']],
	[80, ['Light showers', 'weather-showers-scattered', 'weather-showers-scattered']],
	[81, ['Showers', 'weather-showers', 'weather-showers']],
	[82, ['Violent showers', 'weather-showers', 'weather-showers']],
	[85, ['Light snow showers', 'weather-snow', 'weather-snow']],
	[86, ['Snow showers', 'weather-snow', 'weather-snow']],
	[95, ['Thunderstorm', 'weather-storm', 'weather-storm']],
	[96, ['Thunderstorm with hail', 'weather-storm', 'weather-storm']],
	[99, ['Severe thunderstorm with hail', 'weather-storm', 'weather-storm']],
]);

function describeCode(code, isDay = true) {
	const entry = WEATHER_CODES.get(Number(code)) ?? ['Unknown conditions', 'weather-clear', 'weather-clear-night'];

	return {summary: entry[0], icon: isDay ? entry[1] : entry[2]};
};

function roundedTemperature(value) {
	return Number.isFinite(Number(value)) && value !== null ? `${Math.round(Number(value))}°` : '--';
};

function forecastFromDaily(daily) {
	const times = daily?.time ?? [];
	const days = [];

	for (let index = 1; index < times.length && days.length < 5; index++) {
		const [year, month, day] = String(times[index]).split('-').map(Number);
		const temp = roundedTemperature(daily.temperature_2m_max?.[index]);

		if (!year || temp === '--') {
			continue;
		};

		days.push({
			time: index,
			day: new Date(year, month - 1, day).toLocaleDateString(undefined, {weekday: 'short'}),
			temp,
			icon: describeCode(daily.weather_code?.[index]).icon,
		});
	};

	return days;
};

function forecastFromCachedDaily(dailyEntries, todayKey) {
	const days = [];
	for (const entry of dailyEntries ?? []) {
		if (!entry?.date || entry.date <= todayKey) {
			continue;
		};
		const [year, month, day] = String(entry.date).split('-').map(Number);
		const temp = roundedTemperature(entry.maxTemp);
		if (!year || temp === '--') {
			continue;
		};
		days.push({
			time: days.length + 1,
			day: new Date(year, month - 1, day).toLocaleDateString(undefined, {weekday: 'short'}),
			temp,
			icon: describeCode(entry.code).icon,
		});
		if (days.length >= 5) {
			break;
		};
	};
	return days;
};

/**
 * Extract hourly and daily Open-Meteo series into a pruned offline cache payload.
 *
 * @param {object} data
 * @param {string} queryKey
 * @param {string} locationName
 * @param {number} [nowMs=Date.now()]
 * @returns {object}
 */
export function extractOpenMeteoCache(data, queryKey, locationName, nowMs = Date.now()) {
	const utcOffsetSeconds = Number.isFinite(Number(data?.utc_offset_seconds))
		? Number(data.utc_offset_seconds)
		: 0;

	const hourlyData = data?.hourly ?? {};
	const hourlyTimes = Array.isArray(hourlyData.time) ? hourlyData.time : [];
	const hourly = [];
	for (let i = 0; i < hourlyTimes.length; i++) {
		const tsMs = parseCityIsoToMs(hourlyTimes[i], utcOffsetSeconds);
		if (tsMs === null) {
			continue;
		};
		hourly.push({
			tsMs,
			temp: hourlyData.temperature_2m?.[i] ?? null,
			apparent: hourlyData.apparent_temperature?.[i] ?? null,
			code: hourlyData.weather_code?.[i] ?? null,
			isDay: hourlyData.is_day?.[i] !== 0,
		});
	};

	const dailyData = data?.daily ?? {};
	const dailyTimes = Array.isArray(dailyData.time) ? dailyData.time : [];
	const daily = [];
	for (let i = 0; i < dailyTimes.length; i++) {
		const date = String(dailyTimes[i] ?? '').trim();
		if (!date) {
			continue;
		};
		daily.push({
			date,
			code: dailyData.weather_code?.[i] ?? null,
			maxTemp: dailyData.temperature_2m_max?.[i] ?? null,
		});
	};

	return pruneWeatherCache({
		key: queryKey,
		locationName,
		utcOffsetSeconds,
		updatedAtMs: nowMs,
		hourly,
		daily,
	}, nowMs);
};

/**
 * Build a widget-ready weather payload from cached hourly and daily entries.
 *
 * @param {object} cache
 * @param {number} [nowMs=Date.now()]
 * @param {string} [fallbackName='']
 * @returns {{weather: object, resolved: object}|null}
 */
export function weatherFromOpenMeteoCache(cache, nowMs = Date.now(), fallbackName = '') {
	const resolved = resolveWeatherFromCache(cache, nowMs);
	const hour = resolved?.activeHour;
	if (!hour) {
		return null;
	};

	const {summary, icon} = describeCode(hour.code, hour.isDay !== false);
	const apparent = roundedTemperature(hour.apparent);
	const todayKey = cityDateKey(nowMs, resolved.utcOffsetSeconds);

	return {
		weather: {
			temp: roundedTemperature(hour.temp),
			summary,
			location: resolved.locationName || fallbackName,
			icon,
			feelsLike: apparent !== '--' ? `It feels like ${apparent}` : null,
			forecast: forecastFromCachedDaily(resolved.daily, todayKey),
		},
		resolved,
	};
};

function weatherFromOpenMeteo(data, name) {
	const current = data?.current;

	if (!current) {
		throw new Error('Missing current conditions');
	};

	const {summary, icon} = describeCode(current.weather_code, current.is_day !== 0);
	const apparent = roundedTemperature(current.apparent_temperature);

	return {
		temp: roundedTemperature(current.temperature_2m),
		summary,
		location: name,
		icon,
		feelsLike: apparent !== '--' ? `It feels like ${apparent}` : null,
		forecast: forecastFromDaily(data.daily),
	};
};

function notFoundWeather(name) {
	return {
		temp: '--',
		summary: 'Location not found',
		location: name,
		icon: 'weather-severe-alert',
		feelsLike: null,
		forecast: [],
	};
};

function unavailableWeather(name) {
	return {
		temp: '--',
		summary: 'Weather unavailable',
		location: name,
		icon: 'weather-severe-alert',
		feelsLike: null,
		forecast: [],
		hint: 'Check connection and click refresh to retry',
	};
};

export class OpenMeteoService {
	constructor(onUpdate) {
		this._onUpdate = onUpdate;
		this._cancellable = null;
		this._timerId = 0;
		this._query = '';
		this._place = null;
		this._weather = null;
		this._updatedAt = 0;
		this._updating = false;
		this._generation = 0;
		this._lastError = null;
		this._cache = null;
		this._cacheLoadedKey = null;
		this._cacheStore = new WeatherCacheStore('openmeteo-cache.json');
		this.cacheTtlMs = cacheTtlMs;
	};

	get weather() {
		return this._weather;
	};

	get locationName() {
		return this._place?.name ?? this._cache?.locationName ?? (this._query || null);
	};

	get isUpdating() {
		return this._updating;
	};

	hasLocation() {
		return this._query !== '';
	};

	_cacheKey() {
		return this._query.trim().toLowerCase();
	};

	start() {
		if (this._timerId) {
			GLib.Source.remove(this._timerId);
			this._timerId = 0;
		};
		this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_SECONDS, () => {
			this.refresh(false);
			return GLib.SOURCE_CONTINUE;
		});
	};

	stopTimer() {
		if (this._timerId) {
			GLib.Source.remove(this._timerId);
		};

		this._timerId = 0;
	};

	setLocation(query) {
		const normalized = String(query ?? '').trim();

		if (normalized === this._query) {
			return false;
		};

		this._cancel();
		this._query = normalized;
		this._place = null;
		this._weather = null;
		this._updatedAt = 0;
		this._cache = null;
		this._cacheLoadedKey = null;
		if (!normalized) {
			this._cacheStore.deleteFile();
		};
		return true;
	};

	needsDailyCatchUp() {
		if (!this._query) {
			return false;
		};
		return shouldCatchUpDailyRefresh(this._cache?.updatedAtMs ?? this._updatedAt);
	};

	applyCachedHour() {
		if (!this._query || !this._cache) {
			return false;
		};
		const cached = weatherFromOpenMeteoCache(this._cache, Date.now(), this.locationName || this._query);
		if (!cached) {
			this._cache = null;
			this._cacheStore.deleteFile();
			if (!this._updating) {
				this._weather = unavailableWeather(this.locationName || this._query);
				this._onUpdate?.();
			};
			return false;
		};

		const prevHourlyLen = this._cache.hourly?.length ?? 0;
		this._cache = cached.resolved.pruned;
		if ((this._cache.hourly?.length ?? 0) !== prevHourlyLen) {
			this._cacheStore.save(this._cache);
		};
		this._weather = cached.weather;
		this._onUpdate?.();
		return true;
	};

	refresh(force = false) {
		if (!this._query) {
			return;
		};

		if (!force && (this._updating || Date.now() - this._updatedAt < this.cacheTtlMs)) {
			return;
		};

		this._cancel();

		const cancellable = new Gio.Cancellable();
		const generation = this._generation;

		this._cancellable = cancellable;
		this._updating = true;
		this._load(generation, cancellable, force);
	};

	destroy() {
		this.stopTimer();
		this._cancel();
		this._onUpdate = null;
		this._weather = null;
		this._place = null;
		this._cache = null;
	};

	_cancel() {
		this._generation++;
		this._updating = false;

		if (this._cancellable) {
			this._cancellable.cancel();
			this._cancellable = null;
		};
	};

	_stale(generation) {
		return generation !== this._generation;
	};

	_finish(generation, weather) {
		if (this._stale(generation)) {
			return;
		};

		this._cancellable = null;
		this._updating = false;
		this._updatedAt = Date.now();
		this._lastError = null;
		this._weather = weather;
		this._onUpdate?.();
	};

	async _ensureCacheRestored(generation, cancellable) {
		const key = this._cacheKey();
		if (!key || this._cacheLoadedKey === key) {
			return;
		};

		const loaded = await this._cacheStore.load(key, cancellable);
		if (this._stale(generation)) {
			return;
		};
		this._cacheLoadedKey = key;

		if (!loaded) {
			return;
		};

		const cached = weatherFromOpenMeteoCache(loaded, Date.now(), this._query);
		if (!cached) {
			this._cacheStore.deleteFile();
			return;
		};

		this._cache = cached.resolved.pruned;
		this._updatedAt = cached.resolved.updatedAtMs || 0;
		if (!this._weather) {
			this._weather = cached.weather;
			this._onUpdate?.();
		};
	};

	_getJson(url, cancellable) {
		return new Promise((resolve, reject) => {
			const message = Soup.Message.new('GET', url);

			getSharedHttpSession().send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (session, result) => {
				try {
					const bytes = session.send_and_read_finish(result);

					if (message.get_status() !== Soup.Status.OK) {
						throw new Error(`HTTP ${message.get_status()}`);
					};

					resolve(JSON.parse(decoder.decode(bytes.get_data())));
				} catch (error) {
					reject(error);
				};
			});
		});
	};

	async _load(generation, cancellable, force = false) {
		try {
			await this._ensureCacheRestored(generation, cancellable);
			if (this._stale(generation)) {
				return;
			};

			if (!force && this._updatedAt > 0 && Date.now() - this._updatedAt < this.cacheTtlMs) {
				this._cancellable = null;
				this._updating = false;
				return;
			};

			if (!force && this._weather && !Gio.NetworkMonitor.get_default()?.get_network_available()) {
				this._cancellable = null;
				this._updating = false;
				return;
			};

			if (!this._place) {
				const geocode = await this._getJson(
					`${GEOCODE_URL}?name=${encodeURIComponent(this._query)}&count=1&language=en&format=json`,
					cancellable);

				if (this._stale(generation)) {
					return;
				};

				const hit = geocode?.results?.[0];

				if (!hit) {
					this._cache = null;
					this._cacheStore.deleteFile();
					this._finish(generation, notFoundWeather(this._query));
					return;
				};

				this._place = {
					name: hit.name || this._query,
					latitude: hit.latitude,
					longitude: hit.longitude,
				};
			};

			const params = [
				`latitude=${this._place.latitude}`,
				`longitude=${this._place.longitude}`,
				'current=temperature_2m,apparent_temperature,weather_code,is_day',
				'hourly=temperature_2m,apparent_temperature,weather_code,is_day',
				'daily=weather_code,temperature_2m_max,temperature_2m_min',
				'forecast_days=6',
				'timezone=auto',
			].join('&');
			const data = await this._getJson(`${FORECAST_URL}?${params}`, cancellable);

			if (this._stale(generation)) {
				return;
			};

			const nowMs = Date.now();
			const cachePayload = extractOpenMeteoCache(data, this._cacheKey(), this._place.name, nowMs);
			if (cachePayload.hourly.length > 0 || cachePayload.daily.length > 0) {
				this._cache = cachePayload;
				this._cacheStore.save(cachePayload);
			};

			this._finish(generation, weatherFromOpenMeteo(data, this._place.name));
		} catch (error) {
			if (this._stale(generation)) {
				return;
			};

			this._updating = false;
			this._cancellable = null;
			if (error?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
				return;
			};
			if (error.message !== this._lastError) {
				this._lastError = error.message;
				warn('weather-open-meteo', `Could not fetch weather: ${error.message}`);
			};
			if (!this.applyCachedHour() && !this._weather) {
				this._weather = unavailableWeather(this.locationName || this._query);
				this._onUpdate?.();
			};
		};
	};
};
