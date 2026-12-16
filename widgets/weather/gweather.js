import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {warn} from '../../logger.js';
import {
	WeatherCacheStore,
	cityDateKey,
	pruneWeatherCache,
	resolveWeatherFromCache,
	shouldCatchUpDailyRefresh,
} from './cache.js';

export const GWEATHER_CACHE_TTL_MS = 10 * 60 * 1000;

const REFRESH_SECONDS = 300;
const GNOME_WEATHER_SCHEMA = 'org.gnome.Weather';
const GWEATHER4_SCHEMA = 'org.gnome.GWeather4';
const LOCATIONS_KEY = 'locations';
const TEMP_UNIT_KEY = 'temperature-unit';
const UNAVAILABLE_HINT = 'Select a city in GNOME Weather or set one in Preferences';
const FLATPAK_SCHEMA_DIRS = [
	'/var/lib/flatpak/app/org.gnome.Weather/current/active/files/share/glib-2.0/schemas',
	GLib.build_filenamev([GLib.get_home_dir(), '.local/share/flatpak/app/org.gnome.Weather/current/active/files/share/glib-2.0/schemas']),
];
const FLATPAK_KEYFILE_PATH = GLib.build_filenamev([
	GLib.get_home_dir(),
	'.var/app/org.gnome.Weather/config/glib-2.0/settings/keyfile',
]);

let GWeather = null;
let gweatherPromise = null;
const schemaCache = new Map();

async function ensureGWeather() {
	if (GWeather) {
		return GWeather;
	};
	if (!gweatherPromise) {
		gweatherPromise = import('gi://GWeather')
			.then(mod => {
				GWeather = mod.default;
				return GWeather;
			})
			.catch(error => {
				warn('weather-gweather-missing', `GWeather is unavailable: ${error.message}`);
				return null;
			});
	};
	return gweatherPromise;
};

function lookupSchemaInFlatpakDirs(schemaId, defaultSource) {
	const key = `flatpak:${schemaId}`;
	if (schemaCache.has(key)) {
		return schemaCache.get(key);
	};

	for (const dir of FLATPAK_SCHEMA_DIRS) {
		if (!GLib.file_test(GLib.build_filenamev([dir, 'gschemas.compiled']), GLib.FileTest.EXISTS)) {
			continue;
		};

		try {
			const schema = Gio.SettingsSchemaSource.new_from_directory(dir, defaultSource, false)
				.lookup(schemaId, true);
			if (schema) {
				schemaCache.set(key, schema);
				return schema;
			};
		} catch (error) {
			warn('weather-gnome-schema', `Could not load Flatpak ${schemaId} schema from ${dir}: ${error.message}`);
		};
	};

	schemaCache.set(key, null);
	return null;
};

function findSchema(schemaId) {
	if (schemaCache.has(schemaId)) {
		return schemaCache.get(schemaId);
	};

	const defaultSource = Gio.SettingsSchemaSource.get_default();
	const schema = defaultSource.lookup(schemaId, true) ?? lookupSchemaInFlatpakDirs(schemaId, defaultSource);
	schemaCache.set(schemaId, schema);
	return schema;
};

function findFlatpakSchema(schemaId) {
	const defaultSource = Gio.SettingsSchemaSource.get_default();
	return lookupSchemaInFlatpakDirs(schemaId, defaultSource) ?? findSchema(schemaId);
};

function loadGnomeWeatherConfig() {
	const defaultSource = Gio.SettingsSchemaSource.get_default();
	const hostSchema = defaultSource.lookup(GNOME_WEATHER_SCHEMA, true);
	let hostSettings = null;

	if (hostSchema?.has_key(LOCATIONS_KEY)) {
		hostSettings = new Gio.Settings({settings_schema: hostSchema});
		if (hostSettings.get_value(LOCATIONS_KEY).n_children() > 0) {
			const unitSchema = defaultSource.lookup(GWEATHER4_SCHEMA, true);
			const unitSettings = unitSchema?.has_key(TEMP_UNIT_KEY)
				? new Gio.Settings({settings_schema: unitSchema})
				: null;
			return {settings: hostSettings, unitSettings, isFlatpak: false};
		};
	};

	if (GLib.file_test(FLATPAK_KEYFILE_PATH, GLib.FileTest.EXISTS)) {
		const flatpakSchema = findFlatpakSchema(GNOME_WEATHER_SCHEMA);
		if (flatpakSchema?.has_key(LOCATIONS_KEY)) {
			const backend = Gio.keyfile_settings_backend_new(FLATPAK_KEYFILE_PATH, '/', null);
			const flatpakSettings = Gio.Settings.new_full(flatpakSchema, backend, null);
			const unitSchema = findFlatpakSchema(GWEATHER4_SCHEMA);
			const unitSettings = unitSchema?.has_key(TEMP_UNIT_KEY)
				? Gio.Settings.new_full(unitSchema, backend, null)
				: null;
			return {settings: flatpakSettings, unitSettings, isFlatpak: true};
		};
	};

	if (hostSettings) {
		const unitSchema = defaultSource.lookup(GWEATHER4_SCHEMA, true);
		const unitSettings = unitSchema?.has_key(TEMP_UNIT_KEY)
			? new Gio.Settings({settings_schema: unitSchema})
			: null;
		return {settings: hostSettings, unitSettings, isFlatpak: false};
	};

	const fallbackSchema = findSchema(GNOME_WEATHER_SCHEMA);
	if (fallbackSchema?.has_key(LOCATIONS_KEY)) {
		return {settings: new Gio.Settings({settings_schema: fallbackSchema}), unitSettings: null, isFlatpak: false};
	};

	return {settings: null, unitSettings: null, isFlatpak: false};
};

function temperatureUnitFromSettings(unitSettings) {
	if (!GWeather || !unitSettings) {
		return GWeather?.TemperatureUnit?.DEFAULT ?? null;
	};

	const unit = unitSettings.get_string(TEMP_UNIT_KEY);
	if (unit === 'centigrade') {
		return GWeather.TemperatureUnit.CENTIGRADE;
	};
	if (unit === 'fahrenheit') {
		return GWeather.TemperatureUnit.FAHRENHEIT;
	};
	if (unit === 'kelvin') {
		return GWeather.TemperatureUnit.KELVIN;
	};
	return GWeather.TemperatureUnit.DEFAULT;
};

function formatInfoTemperature(info, unit) {
	if (!info) {
		return '--';
	};

	if (unit !== null && unit !== GWeather?.TemperatureUnit?.DEFAULT && typeof info.get_value_temp === 'function') {
		const [ok, value] = info.get_value_temp(unit);
		if (ok && Number.isFinite(value)) {
			return `${Math.round(value)}°`;
		};
	};

	return formatTemperature(info.get_temp());
};

function formatInfoApparent(info, unit) {
	if (!info) {
		return '--';
	};

	if (unit !== null && unit !== GWeather?.TemperatureUnit?.DEFAULT && typeof info.get_value_apparent === 'function') {
		const [ok, value] = info.get_value_apparent(unit);
		if (ok && Number.isFinite(value)) {
			return `${Math.round(value)}°`;
		};
	};

	return formatTemperature(info.get_apparent());
};

function messageWeather(name, summary, hint = null) {
	return {
		temp: '--',
		summary,
		location: name,
		icon: 'weather-severe-alert',
		feelsLike: null,
		forecast: [],
		hint,
	};
};

function infoForLocation(location) {
	const info = GWeather.Info.new(location);

	info.set_application_id('com.github.serious_capybara.gWidgets');
	info.set_contact_info('https://github.com/serious-capybara/gwidgets');
	info.set_enabled_providers(
		GWeather.Provider.METAR |
		GWeather.Provider.MET_NO |
		GWeather.Provider.OWM);
	return info;
};

function weatherFromInfo(info, location, unit, displayName = null) {
	const currentInfo = currentConditionsInfo(info, unit);
	const locationName = currentInfo.get_location_name();
	const apparent = formatInfoApparent(currentInfo, unit);

	return {
		temp: formatInfoTemperature(currentInfo, unit),
		summary: cleanSummary(currentInfo.get_weather_summary(), locationName),
		location: displayName || location.get_city_name() || locationName,
		icon: currentInfo.get_icon_name() || 'weather-clear',
		feelsLike: apparent && apparent !== '--' ? `It feels like ${apparent}` : null,
		forecast: forecastDays(info, unit),
	};
};

function forecastDays(info, unit) {
	const today = new Date();
	const dayKey = date => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
	const byDay = new Map();
	const now = Date.now() / 1000;

	for (const forecast of info.get_forecast_list()) {
		const time = forecastUpdateTime(forecast);
		if (!time || time <= now) {
			continue;
		};
		const date = new Date(time * 1000);
		const key = dayKey(date);
		if (key === dayKey(today)) {
			continue;
		};
		const temp = formatInfoTemperature(forecast, unit);
		if (temp === '--') {
			continue;
		};
		const distance = Math.abs(date.getHours() - 12);
		if (byDay.has(key) && byDay.get(key).distance <= distance) {
			continue;
		};
		byDay.set(key, {time, distance,
			day: date.toLocaleDateString(undefined, {weekday: 'short'}),
			temp, icon: forecast.get_icon_name() || 'weather-clear'});
	};
	return [...byDay.values()].sort((a, b) => a.time - b.time).slice(0, 5);
};

function forecastFromCachedGWeatherDaily(dailyEntries, todayKey) {
	const days = [];
	for (const entry of dailyEntries ?? []) {
		if (!entry?.date || entry.date <= todayKey || !entry.temp || entry.temp === '--') {
			continue;
		};
		const [year, month, day] = String(entry.date).split('-').map(Number);
		if (!year) {
			continue;
		};
		days.push({
			time: days.length + 1,
			day: new Date(year, month - 1, day).toLocaleDateString(undefined, {weekday: 'short'}),
			temp: entry.temp,
			icon: entry.icon || 'weather-clear',
		});
		if (days.length >= 5) {
			break;
		};
	};
	return days;
};

/**
 * Extract current and forecast entries from a GWeather.Info instance into a pruned offline cache.
 *
 * @param {object} info
 * @param {object} location
 * @param {string} cacheKey
 * @param {number|null} unit
 * @param {string|null} displayName
 * @param {number} [nowMs=Date.now()]
 * @returns {object}
 */
export function extractGWeatherCache(info, location, cacheKey, unit, displayName = null, nowMs = Date.now()) {
	const resolvedLocation = displayName || location?.get_city_name?.() || info?.get_location_name?.() || 'Weather';
	const utcOffsetSeconds = -new Date(nowMs).getTimezoneOffset() * 60;
	const hourly = [];
	const byDay = new Map();

	const addHourlySlot = (sourceInfo, tsMs) => {
		const temp = formatInfoTemperature(sourceInfo, unit);
		if (temp === '--') {
			return;
		};
		const apparent = formatInfoApparent(sourceInfo, unit);
		const infoLoc = sourceInfo.get_location_name?.();
		hourly.push({
			tsMs,
			temp,
			apparent: apparent && apparent !== '--' ? apparent : null,
			summary: cleanSummary(sourceInfo.get_weather_summary?.(), infoLoc),
			icon: sourceInfo.get_icon_name?.() || 'weather-clear',
		});
	};

	const currentInfo = currentConditionsInfo(info, unit);
	if (currentInfo) {
		addHourlySlot(currentInfo, nowMs);
	};

	for (const forecast of info.get_forecast_list?.() ?? []) {
		const updateTime = forecastUpdateTime(forecast);
		if (!updateTime) {
			continue;
		};
		const tsMs = updateTime * 1000;
		addHourlySlot(forecast, tsMs);

		const temp = formatInfoTemperature(forecast, unit);
		if (temp === '--') {
			continue;
		};
		const date = new Date(tsMs);
		const ymd = cityDateKey(tsMs, -date.getTimezoneOffset() * 60);
		const distance = Math.abs(date.getHours() - 12);
		if (byDay.has(ymd) && byDay.get(ymd).distance <= distance) {
			continue;
		};
		byDay.set(ymd, {
			date: ymd,
			distance,
			temp,
			icon: forecast.get_icon_name?.() || 'weather-clear',
		});
	};

	const daily = [...byDay.values()]
		.sort((a, b) => a.date.localeCompare(b.date))
		.map(({date, temp, icon}) => ({date, temp, icon}));

	return pruneWeatherCache({
		key: cacheKey,
		locationName: resolvedLocation,
		utcOffsetSeconds,
		updatedAtMs: nowMs,
		hourly,
		daily,
	}, nowMs);
};

/**
 * Build a widget-ready weather payload from cached GWeather entries.
 *
 * @param {object} cache
 * @param {number} [nowMs=Date.now()]
 * @param {string} [fallbackName='Weather']
 * @returns {{weather: object, resolved: object}|null}
 */
export function weatherFromGWeatherCache(cache, nowMs = Date.now(), fallbackName = 'Weather') {
	const resolved = resolveWeatherFromCache(cache, nowMs);
	const hour = resolved?.activeHour;
	if (!hour) {
		return null;
	};

	const localOffsetSeconds = -new Date(nowMs).getTimezoneOffset() * 60;
	const todayKey = cityDateKey(nowMs, localOffsetSeconds);

	return {
		weather: {
			temp: hour.temp,
			summary: hour.summary || 'Weather unavailable',
			location: resolved.locationName || fallbackName,
			icon: hour.icon || 'weather-clear',
			feelsLike: hour.apparent ? `It feels like ${hour.apparent}` : null,
			forecast: forecastFromCachedGWeatherDaily(resolved.daily, todayKey),
		},
		resolved,
	};
};

function currentConditionsInfo(info, unit) {
	return formatInfoTemperature(info, unit) !== '--' ? info : currentForecastInfo(info, unit);
};

function forecastUpdateTime(info) {
	const [ok, updateTime] = info.get_value_update();

	return ok ? updateTime : null;
};

function currentForecastInfo(info, unit) {
	const forecasts = info.get_forecast_list();
	const now = Math.floor(Date.now() / 1000);
	let bestPast = null;
	let bestFuture = null;

	for (const forecast of forecasts) {
		const updateTime = forecastUpdateTime(forecast);
		const temp = formatInfoTemperature(forecast, unit);

		if (updateTime === null || temp === '--') {
			continue;
		};

		if (updateTime <= now && (!bestPast || updateTime > bestPast.updateTime)) {
			bestPast = {forecast, updateTime};
		} else if (updateTime > now && (!bestFuture || updateTime < bestFuture.updateTime)) {
			bestFuture = {forecast, updateTime};
		};
	};

	return bestPast?.forecast ?? bestFuture?.forecast ?? info;
};

function formatTemperature(temperature) {
	const text = String(temperature ?? '--').trim();
	const match = text.match(/-?\d+(?:[.,]\d+)?/);

	if (!match) {
		return '--';
	};

	const value = Number(match[0].replace(',', '.'));

	return Number.isFinite(value) ? `${Math.round(value)}°` : '--';
};

function cleanSummary(summary, locationName) {
	if (!summary) {
		return 'Weather unavailable';
	};

	if (locationName && summary.startsWith(`${locationName}: `)) {
		return summary.slice(locationName.length + 2);
	};

	const separator = summary.indexOf(': ');

	return separator >= 0 ? summary.slice(separator + 2) : summary;
};

export class GWeatherService {
	constructor(onUpdate) {
		this._onUpdate = onUpdate;
		this._settings = null;
		this._settingsSignalId = 0;
		this._unitSettings = null;
		this._unitSettingsSignalId = 0;
		this._isFlatpak = false;
		this._keyfileMonitor = null;
		this._keyfileMonitorSignalId = 0;
		this._keyfileReloadId = 0;
		this._info = null;
		this._infoSignalId = 0;
		this._active = false;
		this._location = null;
		this._locationKey = null;
		this._weather = null;
		this._updatedAt = 0;
		this._updating = false;
		this._generation = 0;
		this._timerId = 0;
		this._cancellable = null;
		this._cache = null;
		this._cacheLoadedKey = null;
		this._cacheStore = new WeatherCacheStore('gweather-cache.json');
	};

	get weather() {
		return this._weather;
	};

	get locationName() {
		return this._location ? this._location.get_city_name() : null;
	};

	get isUpdating() {
		return this._updating;
	};

	hasLocation() {
		return this._active;
	};

	start() {
		this._bindSettings();
		this._watchFlatpakKeyfile();

		if (this._timerId) {
			GLib.Source.remove(this._timerId);
			this._timerId = 0;
		};
		this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_SECONDS, () => {
			this.refresh();
			return GLib.SOURCE_CONTINUE;
		});
	};

	_bindSettings() {
		if (this._settings && this._settingsSignalId) {
			this._settings.disconnect(this._settingsSignalId);
		};
		if (this._unitSettings && this._unitSettingsSignalId) {
			this._unitSettings.disconnect(this._unitSettingsSignalId);
		};
		this._settingsSignalId = 0;
		this._unitSettingsSignalId = 0;

		const {settings, unitSettings, isFlatpak} = loadGnomeWeatherConfig();
		this._settings = settings;
		this._unitSettings = unitSettings;
		this._isFlatpak = isFlatpak;

		if (this._settings) {
			this._settingsSignalId = this._settings.connect(`changed::${LOCATIONS_KEY}`, () => {
				this._onExternalConfigChanged();
			});
		};
		if (this._unitSettings) {
			this._unitSettingsSignalId = this._unitSettings.connect(`changed::${TEMP_UNIT_KEY}`, () => {
				this._onExternalConfigChanged();
			});
		};
	};

	_watchFlatpakKeyfile() {
		this._cancelFlatpakWatch();
		try {
			const file = Gio.File.new_for_path(FLATPAK_KEYFILE_PATH);
			this._keyfileMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
			this._keyfileMonitorSignalId = this._keyfileMonitor.connect('changed', (_mon, _file, _other, eventType) => {
				if (![
					Gio.FileMonitorEvent.CHANGED,
					Gio.FileMonitorEvent.CHANGES_DONE_HINT,
					Gio.FileMonitorEvent.CREATED,
					Gio.FileMonitorEvent.MOVED_IN,
				].includes(eventType)) {
					return;
				};
				if (this._keyfileReloadId) {
					GLib.Source.remove(this._keyfileReloadId);
				};
				this._keyfileReloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
					this._keyfileReloadId = 0;
					this._reloadSettingsAndRefresh();
					return GLib.SOURCE_REMOVE;
				});
			});
		} catch (error) {
			warn('weather-flatpak-monitor', `Could not watch GNOME Weather keyfile: ${error.message}`);
		};
	};

	_cancelFlatpakWatch() {
		if (this._keyfileReloadId) {
			GLib.Source.remove(this._keyfileReloadId);
			this._keyfileReloadId = 0;
		};
		if (this._keyfileMonitor) {
			if (this._keyfileMonitorSignalId) {
				this._keyfileMonitor.disconnect(this._keyfileMonitorSignalId);
				this._keyfileMonitorSignalId = 0;
			};
			this._keyfileMonitor.cancel();
			this._keyfileMonitor = null;
		};
	};

	_reloadSettingsAndRefresh() {
		this._bindSettings();
		this._locationKey = null;
		this._onExternalConfigChanged();
	};

	_onExternalConfigChanged() {
		this._cache = null;
		this._cacheLoadedKey = null;
		this._cacheStore.deleteFile();
		if (!this._active) {
			this._weather = null;
			return;
		};
		this._cancel();
		this._weather = null;
		this.refresh(true);
	};

	setActive(active) {
		const next = Boolean(active);

		if (next === this._active) {
			return false;
		};

		this._cancel();
		this._active = next;
		this._weather = null;
		this._updatedAt = 0;
		this._cache = null;
		this._cacheLoadedKey = null;
		return true;
	};

	needsDailyCatchUp() {
		if (!this._active) {
			return false;
		};
		return shouldCatchUpDailyRefresh(this._cache?.updatedAtMs ?? this._updatedAt);
	};

	applyCachedHour() {
		if (!this._active || !this._cache) {
			return false;
		};
		const cached = weatherFromGWeatherCache(this._cache, Date.now(), this.locationName || 'Weather');
		if (!cached) {
			this._cache = null;
			this._cacheStore.deleteFile();
			if (!this._updating) {
				this._weather = messageWeather(this.locationName || 'Weather', 'GNOME Weather unavailable', UNAVAILABLE_HINT);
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

	async _ensureCacheRestored(generation, cacheKey, fallbackName) {
		if (!cacheKey || this._cacheLoadedKey === cacheKey) {
			return;
		};

		if (this._cancellable) {
			this._cancellable.cancel();
		};
		this._cancellable = new Gio.Cancellable();
		const cancellable = this._cancellable;

		const loaded = await this._cacheStore.load(cacheKey, cancellable);
		if (!this._active || generation !== this._generation) {
			return;
		};
		this._cancellable = null;
		this._cacheLoadedKey = cacheKey;

		if (!loaded) {
			return;
		};

		const cached = weatherFromGWeatherCache(loaded, Date.now(), fallbackName || 'Weather');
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

	async refresh(force = false) {
		if (!this._active) {
			return;
		};

		if (!force && (this._updating || Date.now() - this._updatedAt < GWEATHER_CACHE_TTL_MS)) {
			return;
		};

		const generation = ++this._generation;
		await ensureGWeather();
		if (!this._active || generation !== this._generation) {
			return;
		};

		if (force) {
			this._locationKey = null;
		};

		this._abortInfo();

		const location = this._resolveLocation();

		if (!location) {
			this._cache = null;
			this._cacheLoadedKey = null;
			this._cacheStore.deleteFile();
			this._finish(messageWeather('Weather', 'GNOME Weather unavailable', UNAVAILABLE_HINT));
			return;
		};

		const unit = temperatureUnitFromSettings(this._unitSettings);
		const unitTag = this._unitSettings?.get_string(TEMP_UNIT_KEY) ?? 'default';
		const cacheKey = `${this._locationKey}::${unitTag}`;

		await this._ensureCacheRestored(generation, cacheKey, location.get_city_name());
		if (!this._active || generation !== this._generation) {
			return;
		};

		if (!force && this._updatedAt > 0 && Date.now() - this._updatedAt < GWEATHER_CACHE_TTL_MS) {
			return;
		};

		if (!force && this._weather && !Gio.NetworkMonitor.get_default()?.get_network_available()) {
			return;
		};

		const info = infoForLocation(location);

		this._info = info;
		this._updating = true;
		this._infoSignalId = info.connect('updated', () => {
			if (this._infoSignalId) {
				info.disconnect(this._infoSignalId);
				this._infoSignalId = 0;
			};
			if (!this._active || generation !== this._generation) {
				return;
			};
			this._info = null;
			this._updating = false;
			if (info.is_valid()) {
				const cachePayload = extractGWeatherCache(
					info,
					location,
					cacheKey,
					unit,
					location.get_city_name(),
					Date.now()
				);
				if (cachePayload.hourly.length > 0 || cachePayload.daily.length > 0) {
					this._cache = cachePayload;
					this._cacheStore.save(cachePayload);
				};
				this._finish(weatherFromInfo(info, location, unit, location.get_city_name()));
			} else if (!this.applyCachedHour() && !this._weather) {
				this._finish(messageWeather(location.get_city_name(), 'GNOME Weather unavailable', UNAVAILABLE_HINT));
			};
		});
		info.update();
	};

	destroy() {
		if (this._timerId) {
			GLib.Source.remove(this._timerId);
			this._timerId = 0;
		};
		this._cancelFlatpakWatch();
		if (this._settings && this._settingsSignalId) {
			this._settings.disconnect(this._settingsSignalId);
		};
		if (this._unitSettings && this._unitSettingsSignalId) {
			this._unitSettings.disconnect(this._unitSettingsSignalId);
		};
		this._settingsSignalId = 0;
		this._unitSettingsSignalId = 0;
		this._settings = null;
		this._unitSettings = null;
		this._cancel();
		this._onUpdate = null;
		this._location = null;
		this._weather = null;
		this._cache = null;
	};

	_resolveLocation() {
		if (!GWeather || !this._settings) {
			return null;
		};

		const locations = this._settings.get_value(LOCATIONS_KEY);
		const key = locations.print(true);

		if (key === this._locationKey) {
			return this._location;
		};

		this._locationKey = key;
		this._location = null;

		if (locations.n_children() === 0) {
			return null;
		};

		try {
			this._location = GWeather.Location.get_world().deserialize(locations.get_child_value(0).deep_unpack());
		} catch (error) {
			warn('weather-location-deserialize', `Could not read the GNOME Weather location: ${error.message}`);
		};

		return this._location;
	};

	_abortInfo() {
		if (this._info) {
			if (this._infoSignalId) {
				this._info.disconnect(this._infoSignalId);
				this._infoSignalId = 0;
			};
			this._info.abort();
			this._info = null;
		};
		this._updating = false;
	};

	_cancel() {
		this._generation++;
		if (this._cancellable) {
			this._cancellable.cancel();
			this._cancellable = null;
		};
		this._abortInfo();
	};

	_finish(weather) {
		this._updatedAt = Date.now();
		this._weather = weather;
		this._onUpdate();
	};
};
