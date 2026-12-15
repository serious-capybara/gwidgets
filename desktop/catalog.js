import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {surfaceStyle} from '../utils/widget.js';
import {
	DEFAULT_ZOOM,
	SUPPORTED_RATIOS,
	normalizeRatio,
	previewDimensions,
} from '../utils/widgetSize.js';

export const GRID_SIZE = 20;
export const WIDGET_GAP = GRID_SIZE;
export const SMALL_WIDGET_SIZE = 216;
export const MEDIUM_WIDGET_WIDTH = 480;

export {SUPPORTED_RATIOS, DEFAULT_ZOOM};

const DESCRIPTORS = [
	{
		type: 'clock',
		label: 'Analog Clock',
		stylesheet: 'widgets/clock/stylesheet.css',
		defaultSize: '1:1',
		load: () => import('../widgets/clock/widget.js'),
	},
	{
		type: 'digitalclock',
		label: 'Digital Clock',
		stylesheet: 'widgets/digitalclock/stylesheet.css',
		appIds: ['org.gnome.clocks.desktop'],
		defaultSize: '4:3',
		load: () => import('../widgets/digitalclock/widget.js'),
	},
	{
		type: 'calendar',
		label: 'Calendar',
		stylesheet: 'widgets/calendar/stylesheet.css',
		appIds: ['org.gnome.Calendar.desktop'],
		defaultSize: '1:1',
		load: () => import('../widgets/calendar/widget.js'),
	},
	{
		type: 'events',
		label: 'Events',
		stylesheet: 'widgets/events/stylesheet.css',
		appIds: ['org.gnome.Calendar.desktop'],
		defaultSize: '4:3',
		load: () => import('../widgets/events/widget.js'),
	},
	{
		type: 'weather',
		label: 'Weather',
		stylesheet: 'widgets/weather/stylesheet.css',
		defaultSize: '1:1',
		load: () => import('../widgets/weather/widget.js'),
	},
	{
		type: 'photos',
		label: 'Photos',
		stylesheet: 'widgets/photos/stylesheet.css',
		defaultSize: '4:3',
		surface: {blur: false, clipContent: true},
		style: theme => `${surfaceStyle(theme, {background: 'transparent', border: false, padding: '0px'})} border-width: 0px;`,
		load: () => import('../widgets/photos/widget.js'),
	},
	{
		type: 'battery',
		label: 'Battery',
		stylesheet: 'widgets/battery/stylesheet.css',
		defaultSize: '20:9',
		load: () => import('../widgets/battery/widget.js'),
	},
	{
		type: 'music',
		label: 'Media Player',
		stylesheet: 'widgets/music/stylesheet.css',
		defaultSize: '20:9',
		style: theme => {
			const foreground = theme.text ?? (theme.dark ? '#ffffff' : '#241f31');
			const background = theme.blur
				? theme.background
				: theme.dark
					? 'rgb(18, 20, 27)'
					: theme.background;
			return surfaceStyle(theme, {background, color: foreground});
		},
		load: () => import('../widgets/music/widget.js'),
	},
	{
		type: 'todo',
		label: 'Task',
		stylesheet: 'widgets/todo/stylesheet.css',
		defaultSize: '4:3',
		load: () => import('../widgets/todo/widget.js'),
	},
	{
		type: 'github',
		label: 'GitHub Activity',
		stylesheet: 'widgets/github/stylesheet.css',
		defaultSize: '20:9',
		load: () => import('../widgets/github/widget.js'),
	},
	{
		type: 'applauncher',
		label: 'App Launcher',
		stylesheet: 'widgets/applauncher/stylesheet.css',
		defaultSize: '4:3',
		load: () => import('../widgets/applauncher/widget.js'),
	},
	{
		type: 'screentime',
		label: 'Screen Time',
		stylesheet: 'widgets/screentime/stylesheet.css',
		defaultSize: '20:9',
		load: () => import('../widgets/screentime/widget.js'),
	},
	{
		type: 'stocks',
		label: 'Stocks',
		stylesheet: 'widgets/stocks/stylesheet.css',
		defaultSize: '4:3',
		load: () => import('../widgets/stocks/widget.js'),
	},
];

const loadedModules = new Map();
const loadingModules = new Map();

export const WIDGET_MODULES = DESCRIPTORS.map(desc => ({
	...desc,
	supportedSizes: SUPPORTED_RATIOS,
	style: desc.style ?? (theme => surfaceStyle(theme)),
}));

const DEFAULT_WIDGET_TYPES = new Set(['clock', 'calendar', 'weather', 'photos', 'battery']);
export const WIDGETS = new Map(WIDGET_MODULES.map(entry => [entry.type, entry]));
export const DEFAULT_WIDGETS = WIDGET_MODULES
	.filter(entry => DEFAULT_WIDGET_TYPES.has(entry.type))
	.map(entry => ({
		id: `${entry.type}-default`,
		type: entry.type,
		size: normalizeRatio(entry.defaultSize, '1:1'),
		zoom: DEFAULT_ZOOM,
	}));
export const WIDGET_APP_IDS = Object.fromEntries(WIDGET_MODULES
	.filter(entry => entry.appIds)
	.map(entry => [entry.type, entry.appIds]));
export const MULTI_INSTANCE_WIDGETS = new Set(['photos', 'todo', 'applauncher']);

export function getLoadedWidgetModule(type) {
	return loadedModules.get(type) ?? null;
}

export function getLoadedWidgetModules() {
	return [...loadedModules.values()];
}

export async function loadWidgetModule(type) {
	const loaded = loadedModules.get(type);
	if (loaded) return loaded;

	const pending = loadingModules.get(type);
	if (pending) return pending;

	const entry = WIDGETS.get(type);
	if (!entry?.load) return null;

	const promise = entry.load().then(mod => {
		loadingModules.delete(type);
		loadedModules.set(type, mod);
		entry.render = mod.render;
		entry.surface = mod.surface ?? entry.surface;
		if (mod.style) entry.style = mod.style;
		entry.initialize = mod.initialize;
		entry.cleanup = mod.cleanup;
		return mod;
	}).catch(error => {
		loadingModules.delete(type);
		throw error;
	});

	loadingModules.set(type, promise);
	return promise;
}

export function preloadWidgetModules(types) {
	const unique = [...new Set(types)].filter(type => WIDGETS.has(type));
	return Promise.all(unique.map(type => loadWidgetModule(type)));
}

export function allowsMultipleWidgets(type) {
	return MULTI_INSTANCE_WIDGETS.has(type);
};

export const WIDGET_SIZES = Object.fromEntries(
	SUPPORTED_RATIOS.map(ratio => [ratio, previewDimensions(ratio, SMALL_WIDGET_SIZE)])
);

export function supportedWidgetSize(size, widgetModule) {
	const defaultRatio = normalizeRatio(widgetModule?.defaultSize, '1:1');
	return normalizeRatio(size, defaultRatio);
};

export function widgetCatalog() {
	return [
		{type: 'clock', label: _('Analog Clock'), category: _('Clocks'), description: _('An analog clock'),
			keywords: ['time'], iconName: 'preferences-system-time-symbolic'},
		{type: 'digitalclock', label: _('Digital Clock'), category: _('Clocks'), description: _('A scalable digital time display'),
			keywords: ['time', 'numbers'], iconName: 'alarm-symbolic'},
		{type: 'calendar', label: _('Calendar'), category: _('Calendar'), description: _('A compact monthly calendar'),
			keywords: ['date', 'month'], iconName: 'x-office-calendar-symbolic'},
		{type: 'events', label: _('Events'), category: _('Calendar'), description: _('Upcoming events from GNOME Calendar'),
			keywords: ['appointments', 'schedule'], iconName: 'office-calendar-symbolic'},
		{type: 'weather', label: _('Weather'), category: _('Information'), description: _('Current conditions from GNOME Weather'),
			keywords: ['temperature', 'forecast'], iconName: 'weather-few-clouds-symbolic'},
		{type: 'photos', label: _('Photos'), category: _('Media'), description: _('Rotating pictures from your photo folders'),
			keywords: ['pictures', 'images'], iconName: 'image-x-generic-symbolic'},
		{type: 'battery', label: _('Battery'), category: _('Information'), description: _('Computer and Bluetooth battery levels'),
			keywords: ['power', 'devices'], iconName: 'battery-level-100-symbolic'},
		{type: 'music', label: _('Media Player'), category: _('Media'), description: _('MPRIS playback information and controls'),
			keywords: ['audio', 'music', 'video', 'player'], iconName: 'audio-x-generic-symbolic'},
		{type: 'todo', label: _('Tasks'), category: _('Productivity'), description: _('A persistent interactive task list'),
			keywords: ['todo', 'checklist'], iconName: 'view-list-symbolic'},
		{type: 'github', label: _('GitHub Activity'), category: _('Information'), description: _('Contribution activity for a public profile'),
			keywords: ['git', 'contributions', 'developer'], iconName: 'vcs-git-symbolic'},
		{type: 'applauncher', label: _('App Launcher'), category: _('Applications'), description: _('Quick access to installed applications'),
			keywords: ['apps', 'grid', 'launch'], iconName: 'view-app-grid-symbolic'},
		{type: 'screentime', label: _('Screen Time'), category: _('Information'), description: _('Local focused-application usage history'),
			keywords: ['usage', 'activity'], iconName: 'preferences-system-time-symbolic'},
		{type: 'stocks', label: _('Stocks'), category: _('Finance'), description: _('Market quotes and recent trends'),
			keywords: ['shares', 'market', 'finance'], iconName: 'office-chart-line-symbolic'},
	].map(record => ({
		...record,
		sizes: [...SUPPORTED_RATIOS],
		defaultSize: normalizeRatio(WIDGETS.get(record.type).defaultSize, '1:1'),
	}));
};
