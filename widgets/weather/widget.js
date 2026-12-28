import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {surfaceStyle} from '../../utils/widget.js';
import {DEFAULT_FONT_TITLE, SUPPORTED_RATIOS, cornerSafePadding, widgetTypography} from '../../utils/widgetSize.js';
import {ease} from '../../utils/animation.js';
import {cssColorToRgba} from '../../utils/colors.js';
import {setButtonStyle} from '../../utils/buttonStyle.js';
import {HORIZONTAL, VERTICAL, boxOrientation} from '../../compatibility.js';

import {OpenMeteoService, cacheTtlMs} from './openMeteo.js';
import {GWeatherService} from './gweather.js';
import {WeatherRefreshScheduler} from './cache.js';
import {fullColorWeatherIcon, clearWeatherIconCache} from './weatherIcons.js';

export const type = 'weather';
export const label = 'Weather';
export const stylesheet = 'widgets/weather/stylesheet.css';
export {cacheTtlMs};
export const defaultSize = '1:1';
export const supportedSizes = SUPPORTED_RATIOS;

const WEATHER_LOCATION_KEY = 'weather-location';

const temperatureState = new Map();
const temperatureBodies = new WeakSet();

const TEMPERATURE_ANIMATION_MS = 280;

export const weatherService = {
	listeners: new Set(),
	extensionSettings: null,
	openMeteo: null,
	gweather: null,
	locationName: null,
	weather: null,
	_stopTimerId: 0,
	_spinEndMs: 0,
	_scheduler: null,

	markSpin(durationMs = 700) {
		this._spinEndMs = Date.now() + durationMs;
	},

	remainingSpinMs() {
		return Math.max(0, this._spinEndMs - Date.now());
	},

	subscribe(callback, extensionSettings = null) {
		if (this._stopTimerId) {
			GLib.Source.remove(this._stopTimerId);
			this._stopTimerId = 0;
		};
		if (this.listeners.size === 0 && !this.openMeteo && !this.gweather) {
			this.start(extensionSettings);
		} else if (extensionSettings && !this.extensionSettings) {
			this.extensionSettings = extensionSettings;
			this.extensionSettings.connectObject(
				`changed::${WEATHER_LOCATION_KEY}`, () => this.onLocationChanged(), this);
		};
		this.listeners.add(callback);
		callback(this.weather, this.locationName);
		return () => {
			this.listeners.delete(callback);
			if (this.listeners.size === 0 && !this._stopTimerId) {
				this._stopTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
					this._stopTimerId = 0;
					if (this.listeners.size === 0) {
						this.stop();
					};
					return GLib.SOURCE_REMOVE;
				});
			};
		};
	},

	locationQuery() {
		return this.extensionSettings?.get_string(WEATHER_LOCATION_KEY).trim() ?? '';
	},

	activeService() {
		if (this.openMeteo?.hasLocation()) {
			return this.openMeteo;
		};
		if (this.gweather?.hasLocation()) {
			return this.gweather;
		};
		return null;
	},

	start(extensionSettings = null) {
		this.stop();
		this.extensionSettings = extensionSettings;
		this.extensionSettings?.connectObject(
			`changed::${WEATHER_LOCATION_KEY}`, () => this.onLocationChanged(), this);
		this._scheduler = new WeatherRefreshScheduler({
			onDailyRefresh: () => this.refresh(true),
			onHourTick: () => this.activeService()?.applyCachedHour(),
			onWake: () => {
				const service = this.activeService();
				service?.applyCachedHour();
				if (service && !service.isUpdating && service.needsDailyCatchUp()) {
					this.refresh(true);
				};
			},
			onNetworkAvailable: () => {
				const service = this.activeService();
				if (!service || service.isUpdating) {
					return;
				};
				if (!this.weather || this.weather.temp === '--' || service.needsDailyCatchUp()) {
					this.refresh(true);
				} else {
					this.refresh(false);
				};
			},
		});
		this._scheduler.start();
		this.refresh();
	},

	hasSource() {
		return Boolean(this.openMeteo?.hasLocation() || this.gweather?.hasLocation());
	},

	onLocationChanged() {
		this.locationName = null;
		this.weather = null;
		this.refresh(true);
		this.notify();
	},

	onSourceUpdate(service) {
		if (!service.hasLocation()) {
			return;
		};
		const next = service.weather;
		const unchanged = next && this.weather && JSON.stringify(next) === JSON.stringify(this.weather);
		this.weather = next;
		this.locationName = next?.location ?? service.locationName;
		if (!unchanged) {
			this.notify();
		};
	},

	refresh(force = false) {
		const query = this.locationQuery();
		if (query) {
			if (this.gweather) {
				this.gweather.destroy();
				this.gweather = null;
			};
			if (!this.openMeteo) {
				this.openMeteo = new OpenMeteoService(() => this.onSourceUpdate(this.openMeteo));
				this.openMeteo.start();
			};
			if (this.openMeteo.setLocation(query)) {
				this.weather = null;
			};
			this.locationName = this.openMeteo.locationName;
			this.openMeteo.refresh(force);
			return;
		};
		if (this.openMeteo) {
			this.openMeteo.destroy();
			this.openMeteo = null;
		};
		if (!this.gweather) {
			this.gweather = new GWeatherService(() => this.onSourceUpdate(this.gweather));
			this.gweather.start();
		};
		if (this.gweather.setActive(true)) {
			this.weather = null;
		};
		this.gweather.refresh(force);
		this.locationName = this.gweather.locationName;
	},

	notify() {
		for (const callback of [...this.listeners]) {
			if (this.listeners.has(callback)) {
				callback(this.weather, this.locationName);
			};
		};
	},

	stop() {
		this._scheduler?.stop();
		this._scheduler = null;
		if (this._stopTimerId) {
			GLib.Source.remove(this._stopTimerId);
			this._stopTimerId = 0;
		};
		this._spinEndMs = 0;
		this.extensionSettings?.disconnectObject(this);
		this.extensionSettings = null;
		this.openMeteo?.destroy();
		this.openMeteo = null;
		this.gweather?.destroy();
		this.gweather = null;
	},
};

export function cleanup() {
	weatherService.stop();
	weatherService.listeners.clear();
	weatherService.weather = null;
	weatherService.locationName = null;
	clearWeatherIconCache();
	temperatureState.clear();
};

export function style(theme) {
	return surfaceStyle(theme);
};

function clamp(value, minimum, maximum) {
	return Math.max(minimum, Math.min(maximum, value));
};

function numericTemperature(text) {
	const match = String(text ?? '').match(/^\s*([+-]?\d+(?:[.,]\d+)?)\s*°?\s*([CF])?\s*$/i);

	if (!match) {
		return null;
	};

	const value = Number(match[1].replace(',', '.'));

	return Number.isFinite(value)
		? {value, unit: (match[2] ?? '').toUpperCase()}
		: null;
};

function weatherLayout(width, height, theme = null) {
	const tiny = width < 115 || height < 125;
	const singlePad = Number.isFinite(theme?.padding)
		? theme.padding
		: cornerSafePadding(width, height, theme?.radius ?? 26, theme?.stroke !== false);
	const padTotal = singlePad * 2 + (theme?.stroke !== false ? 2 : 0);
	const contentWidth = Math.max(56, width - padTotal);
	const contentHeight = Math.max(60, height - padTotal);
	const aspect = contentWidth / contentHeight;
	const compact = contentWidth < 160 || contentHeight < 130;
	const wide = aspect > 1.55;
	const tall = aspect < 0.78;
	const large = contentWidth >= 320 && contentHeight >= 300;
	const shortSide = Math.min(contentWidth, contentHeight);
	const typo = widgetTypography(width, height, theme);
	const titleRatio = clamp(typo.title / DEFAULT_FONT_TITLE, 0.75, 1.85);
	const rawTemp = Math.round(Math.min(
		contentWidth * (wide ? 0.22 : 0.34),
		contentHeight * (tall ? 0.24 : wide ? 0.34 : 0.30)) * (0.75 + 0.25 * titleRatio));
	const tempFont = clamp(rawTemp, tiny ? 18 : 26, Math.min(large ? 128 : 88, Math.max(24, Math.floor(contentHeight * 0.42))));

	return {
		tiny,
		compact,
		wide,
		large,
		shortSide,
		padTotal,
		contentWidth,
		contentHeight,
		tempFont,
		tempHeight: Math.ceil(tempFont * 1.18),
		locationFont: typo.subheading,
		summaryFont: typo.subheading,
		feelsFont: typo.body,
		captionFont: typo.caption,
		iconSize: clamp(Math.round(Math.max(18, typo.title * (wide ? 1.45 : 1.70))), 16, large ? 54 : 38),
		sectionGap: clamp(Math.round(shortSide / 65), 2, large ? 7 : 4),
	};
};

function temperatureKey(widget) {
	return widget?.id === undefined || widget?.id === null ? null : String(widget.id);
};

function trackTemperatureBody(body, key) {
	if (!key || temperatureBodies.has(body)) return;

	temperatureBodies.add(body);
	body.connectObject('destroy', () => {
		if (temperatureState.get(key)?.body === body) {
			temperatureState.delete(key);
		};
	}, body);
};

function temperatureActor(body, widget, text, createLabel, color, layout) {
	const key = temperatureKey(widget);
	const currentNumeric = numericTemperature(text);
	const previous = key ? temperatureState.get(key) : null;
	const animate = previous?.numeric && currentNumeric &&
		previous.body === body &&
		previous.numeric.unit === currentNumeric.unit &&
		previous.numeric.value !== currentNumeric.value;
	const stage = new St.Widget({
		layout_manager: new Clutter.BinLayout(),
		style_class: 'widget-weather-temp-stage',
		clip_to_allocation: true,
		x_expand: false,
		x_align: Clutter.ActorAlign.START,
	});
	const row = new St.BoxLayout({
		x_expand: true,
		x_align: Clutter.ActorAlign.FILL,
	});
	const labelStyle = `color: ${color}; font-size: ${layout.tempFont}px;`;
	const currentLabel = createLabel(text, 'widget-weather-temp', labelStyle);

	stage.set_height(layout.tempHeight);
	currentLabel.x_expand = false;
	currentLabel.x_align = Clutter.ActorAlign.START;
	currentLabel.y_align = Clutter.ActorAlign.CENTER;
	stage.add_child(currentLabel);
	row.add_child(stage);

	if (key) {
		trackTemperatureBody(body, key);
		temperatureState.set(key, {text, numeric: currentNumeric, body});
	};

	if (!animate) {
		return row;
	};

	const previousLabel = createLabel(previous.text, 'widget-weather-temp widget-weather-temp-previous', labelStyle);
	const travel = Math.max(16, Math.round(layout.tempFont * 0.38));
	let alive = true;
	let previousDestroyed = false;
	let currentDestroyed = false;

	previousLabel.x_expand = false;
	previousLabel.x_align = Clutter.ActorAlign.START;
	previousLabel.y_align = Clutter.ActorAlign.CENTER;
	stage.insert_child_below(previousLabel, currentLabel);
	currentLabel.translation_y = -travel;
	currentLabel.opacity = 0;

	previousLabel.connectObject('destroy', () => { previousDestroyed = true; }, previousLabel);
	currentLabel.connectObject('destroy', () => { currentDestroyed = true; }, currentLabel);
	stage.connectObject('destroy', () => {
		alive = false;
		if (!previousDestroyed) previousLabel.remove_all_transitions();
		if (!currentDestroyed) currentLabel.remove_all_transitions();
	}, stage);

	ease(previousLabel, {
		translation_y: travel,
		opacity: 0,
		duration: TEMPERATURE_ANIMATION_MS,
		mode: Clutter.AnimationMode.EASE_OUT_QUAD,
		onComplete: () => {
			if (alive && !previousDestroyed) {
				previousLabel.destroy();
			};
		},
	});
	ease(currentLabel, {
		translation_y: 0,
		opacity: 255,
		duration: TEMPERATURE_ANIMATION_MS,
		mode: Clutter.AnimationMode.EASE_OUT_QUAD,
	});

	return row;
};

const PREVIEW_WEATHER = {
	temp: '22°',
	summary: 'Mostly Clear',
	location: 'Weather',
	icon: 'weather-clear-symbolic',
	feelsLike: 'Feels like 22°',
	hint: null,
	forecast: [
		{day: 'Today', icon: 'weather-clear-symbolic', temp: '22°'},
		{day: 'Tue', icon: 'weather-few-clouds-symbolic', temp: '24°'},
		{day: 'Wed', icon: 'weather-showers-scattered-symbolic', temp: '20°'},
		{day: 'Thu', icon: 'weather-clear-symbolic', temp: '23°'},
		{day: 'Fri', icon: 'weather-few-clouds-symbolic', temp: '21°'},
	],
};

export function render(context) {
	const {body, isPreview = false} = context;

	if (isPreview) {
		renderWeather({
			...context,
			weather: weatherService.weather ?? PREVIEW_WEATHER,
			weatherLocation: weatherService.locationName ?? PREVIEW_WEATHER.location,
		});
		return;
	};

	const unsubscribe = weatherService.subscribe((weather, weatherLocation) => {
		body.destroy_all_children();
		renderWeather({...context, weather, weatherLocation});
	}, context.settings);
	body.connectObject('destroy', unsubscribe, body);
};

function renderWeather({body, widget, createLabel, theme, weather, weatherLocation, sizeForWidget, editMode = false, isPreview = false}) {
	const interactive = !editMode && !isPreview;
	const sourceActive = weatherService.hasSource();
	const openMeteoActive = Boolean(weatherService.openMeteo?.hasLocation());
	const renderedWeather = weather ?? {
		temp: '--',
		summary: sourceActive ? 'Loading weather…' : 'No city set',
		location: weatherLocation || 'Weather',
		icon: 'weather-severe-alert',
		feelsLike: null,
		hint: sourceActive ? null : 'Set a city in Widgets preferences to use Open-Meteo',
	};
	const [widgetWidth, widgetHeight] = sizeForWidget ? sizeForWidget(widget) : [216, 216];
	const layout = weatherLayout(widgetWidth, widgetHeight, theme);
	const forecast = renderedWeather.forecast ?? [];
	const showForecast = forecast.length > 0 && !layout.tiny &&
		((widgetWidth >= 300 && widgetHeight >= 175) || (widgetHeight >= 245 && widgetWidth >= 195));
	const sideBySide = showForecast && widgetWidth / Math.max(1, widgetHeight) > 1.55;
	if (showForecast && widgetHeight < 260) {
		layout.tempFont = Math.min(layout.tempFont, sideBySide ? 56 : 48);
		layout.tempHeight = Math.ceil(layout.tempFont * 1.18);
	};
	const locationRow = new St.BoxLayout({
		style_class: 'widget-weather-location-row',
		x_expand: true,
		y_expand: false,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.START,
	});
	const refreshIconSize = clamp(Math.round(layout.locationFont * 0.85), 9, 18);
	const refreshBtnSize = Math.max(16, refreshIconSize + 6);
	const refreshButton = new St.Button({
		style_class: 'widget-weather-refresh-button',
		reactive: interactive,
		can_focus: interactive,
		track_hover: interactive,
		width: refreshBtnSize,
		height: refreshBtnSize,
		x_align: Clutter.ActorAlign.END,
		y_align: Clutter.ActorAlign.CENTER,
		accessible_name: 'Refresh weather',
		child: new St.Icon({
			icon_name: 'view-refresh-symbolic',
			style: `color: ${theme.muted}; icon-size: ${refreshIconSize}px;`,
		}),
	});
	setButtonStyle(
		refreshButton,
		`width: ${refreshBtnSize}px; height: ${refreshBtnSize}px; border-radius: 999px; background-color: transparent;`,
		cssColorToRgba(theme.text, 0.12)
	);
	const locationIcon = new St.Icon({
		icon_name: 'find-location-symbolic',
		style_class: 'widget-weather-location-icon',
		style: `color: ${theme.muted}; icon-size: ${clamp(Math.round(layout.locationFont * 0.8), 9, 16)}px;`,
		x_align: Clutter.ActorAlign.START,
		y_align: Clutter.ActorAlign.CENTER,
	});
	const locationLabel = createLabel(
		renderedWeather.location,
		'widget-weather-location-name',
		`color: ${theme.muted}; font-size: ${layout.locationFont}px;`);
	locationLabel.clutter_text.line_wrap = false;
	locationLabel.clutter_text.single_line_mode = true;
	const bottomRow = new St.BoxLayout({
		...boxOrientation(!layout.wide),
		style_class: `widget-weather-bottom ${layout.wide ? 'widget-weather-bottom-wide' : ''}`,
		style: `spacing: ${layout.sectionGap}px;`,
		x_expand: true,
		x_align: layout.wide ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.START,
	});
	const iconParams = {
		style_class: 'widget-weather-icon',
		style: `icon-size: ${layout.iconSize}px;`,
		x_align: Clutter.ActorAlign.START,
		y_align: Clutter.ActorAlign.CENTER,
	};
	const gicon = fullColorWeatherIcon(renderedWeather.icon);

	if (gicon) {
		iconParams.gicon = gicon;
	} else {
		iconParams.icon_name = renderedWeather.icon;
	};

	const icon = new St.Icon(iconParams);
	const details = new St.BoxLayout({
		...VERTICAL,
		style_class: 'widget-weather-details',
		style: `spacing: ${Math.max(1, layout.sectionGap - 1)}px;`,
		x_expand: layout.wide,
		x_align: Clutter.ActorAlign.START,
		y_align: Clutter.ActorAlign.CENTER,
	});

	locationLabel.x_expand = true;
	locationRow.add_child(locationLabel);
	if (layout.contentWidth >= 80) {
		locationRow.add_child(locationIcon);
	};
	locationRow.add_child(refreshButton);
	const refreshIcon = refreshButton.get_child();
	refreshIcon.set_pivot_point(0.5, 0.5);
	refreshIcon.connectObject('destroy', () => refreshIcon.remove_all_transitions(), refreshIcon);
	const remainingSpin = interactive ? weatherService.remainingSpinMs() : 0;
	if (remainingSpin > 40) {
		const progress = Math.max(0, Math.min(1, 1 - remainingSpin / 700));
		refreshIcon.rotation_angle_z = Math.round(progress * 360);
		ease(refreshIcon, {
			rotation_angle_z: 360,
			duration: remainingSpin,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
		});
	};
	const triggerRefresh = () => {
		if (!interactive || !refreshButton.reactive) {
			return false;
		};
		weatherService.markSpin(700);
		refreshIcon.remove_all_transitions();
		refreshIcon.rotation_angle_z = 0;
		ease(refreshIcon, {
			rotation_angle_z: 360,
			duration: 700,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
		});
		weatherService.refresh(true);
		return true;
	};
	if (interactive) {
		refreshButton.connectObject(
			'captured-event', (_actor, event) => {
				const eventType = event.type();
				if (eventType === Clutter.EventType.BUTTON_PRESS) {
					if (event.get_button() !== 1) {
						return Clutter.EVENT_PROPAGATE;
					};
					return triggerRefresh() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
				};
				if (eventType === Clutter.EventType.TOUCH_BEGIN) {
					return triggerRefresh() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
				};
				return Clutter.EVENT_PROPAGATE;
			},
			'key-press-event', (_actor, event) => {
				const sym = event.get_key_symbol();
				if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
					return triggerRefresh() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
				};
				return Clutter.EVENT_PROPAGATE;
			},
			refreshButton);
	};
	const leftWidth = Math.round(layout.contentWidth * (sideBySide ? 0.44 : 1));
	const main = sideBySide ? new St.BoxLayout({x_expand: true, y_expand: true}) : body;
	const left = sideBySide
		? new St.BoxLayout({...VERTICAL, x_expand: false, y_expand: true})
		: body;
	if (sideBySide) {
		left.set_width(leftWidth);
	};
	const compactHeroSplit = layout.wide && !showForecast && layout.contentWidth >= 190 && layout.contentHeight < 130;
	body.add_child(locationRow);

	const summaryLabel = createLabel(
		renderedWeather.summary,
		'widget-weather-summary',
		`color: ${theme.text}; font-size: ${layout.summaryFont}px;`);
	summaryLabel.clutter_text.line_wrap = false;
	summaryLabel.clutter_text.single_line_mode = true;
	details.add_child(summaryLabel);

	const locH = Math.max(refreshBtnSize, Math.ceil(layout.locationFont * 1.35));
	const bottomH = layout.wide
		? Math.max(layout.iconSize, Math.ceil(layout.summaryFont * 1.35))
		: layout.iconSize + Math.ceil(layout.summaryFont * 1.35) + Math.ceil(layout.feelsFont * 1.35) + 4;
	const hintReserve = renderedWeather.hint && !layout.tiny ? Math.ceil(layout.captionFont * 2.5) + 4 : 0;
	const attrReserve = openMeteoActive && !layout.tiny && widgetHeight >= 155 ? Math.ceil(layout.captionFont * 1.3) + 4 : 0;
	const remainingForExtra = layout.contentHeight - locH - layout.tempHeight - bottomH - hintReserve - attrReserve - layout.sectionGap * 3;
	const showFeels = Boolean(renderedWeather.feelsLike) && !layout.tiny && !compactHeroSplit && remainingForExtra >= 0;
	if (showFeels) {
		const feelsLabel = createLabel(
			renderedWeather.feelsLike,
			'widget-weather-feels-like',
			`color: ${theme.muted}; font-size: ${layout.feelsFont}px;`);
		feelsLabel.clutter_text.line_wrap = false;
		feelsLabel.clutter_text.single_line_mode = true;
		details.add_child(feelsLabel);
	};

	bottomRow.add_child(icon);
	bottomRow.add_child(details);

	const tempRow = temperatureActor(body, widget, renderedWeather.temp, createLabel, theme.text, layout);
	if (compactHeroSplit) {
		const splitBar = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			y_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			style: `spacing: ${Math.max(8, layout.sectionGap * 2)}px;`,
		});
		tempRow.x_expand = false;
		splitBar.add_child(tempRow);
		splitBar.add_child(bottomRow);
		left.add_child(splitBar);
	} else {
		left.add_child(tempRow);
		left.add_child(new St.Widget({y_expand: true}));
		left.add_child(bottomRow);
	};

	const showHint = Boolean(renderedWeather.hint) && !layout.tiny &&
		(layout.contentHeight - locH - layout.tempHeight - Math.max(layout.iconSize, Math.ceil(layout.summaryFont * 1.35)) >= Math.ceil(layout.captionFont * 2.2));
	if (showHint) {
		const hint = createLabel(
			renderedWeather.hint,
			'widget-weather-hint',
			`color: ${theme.muted}; font-size: ${layout.captionFont}px;`);
		hint.set_width(Math.max(56, layout.contentWidth - 4));
		hint.clutter_text.line_wrap = true;
		body.add_child(hint);
	};
	if (showForecast) {
		const forecastPanelWidth = Math.max(120, layout.contentWidth - leftWidth - 12);
		const days = sideBySide ? (forecastPanelWidth >= 240 ? 5 : 3) : widgetWidth >= 280 ? 5 : 3;
		const forecastDayFont = layout.captionFont;
		const forecastTempFont = layout.feelsFont;
		const forecastIconSize = clamp(Math.round(layout.iconSize * 0.8), 16, layout.large ? 38 : 28);
		const forecastRow = new St.BoxLayout({
			style_class: sideBySide ? 'widget-weather-forecast widget-weather-forecast-panel' : 'widget-weather-forecast',
			style: sideBySide
				? 'spacing: 4px; margin-left: 12px; margin-top: 4px;'
				: `spacing: ${layout.sectionGap}px; margin-top: ${widgetHeight < 260 ? 4 : 12}px;`,
			x_expand: true,
			y_expand: sideBySide,
		});
		for (const day of forecast.slice(0, days)) {
			const column = new St.BoxLayout({
				...VERTICAL,
				x_expand: true,
				y_expand: sideBySide,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.CENTER,
				style: sideBySide ? 'spacing: 3px;' : '',
			});
			const title = createLabel(day.day, 'widget-weather-forecast-day',
				`color: ${theme.muted}; font-size: ${forecastDayFont}px;`);
			title.x_align = Clutter.ActorAlign.CENTER;
			title.clutter_text.line_wrap = false;
			title.clutter_text.single_line_mode = true;
			column.add_child(title);
			const gicon = fullColorWeatherIcon(day.icon);
			const dayIcon = new St.Icon({
				...(gicon ? {gicon} : {icon_name: day.icon}),
				icon_size: forecastIconSize,
				x_align: Clutter.ActorAlign.CENTER,
			});
			column.add_child(dayIcon);
			const temperature = createLabel(day.temp, 'widget-weather-forecast-temp',
				`color: ${theme.text}; font-size: ${forecastTempFont}px;`);
			temperature.x_align = Clutter.ActorAlign.CENTER;
			temperature.clutter_text.line_wrap = false;
			temperature.clutter_text.single_line_mode = true;
			column.add_child(temperature);
			forecastRow.add_child(column);
		};
		if (sideBySide) {
			main.add_child(left);
			main.add_child(forecastRow);
			body.add_child(main);
		} else {
			body.add_child(forecastRow);
		};
	};
	if (openMeteoActive && !layout.tiny && !compactHeroSplit && layout.contentHeight >= locH + layout.tempHeight + bottomH + 18) {
		const attr = createLabel(
			'Weather data by Open-Meteo.com',
			'widget-weather-attribution',
			`color: ${theme.muted}; font-size: ${Math.max(8, layout.captionFont - 1)}px;`);
		attr.clutter_text.line_wrap = false;
		attr.clutter_text.single_line_mode = true;
		body.add_child(attr);
	};
};
