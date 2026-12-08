export const SUPPORTED_RATIOS = ['1:1', '4:3', '3:4', '20:9'];

export const RATIO_VALUES = {
	'1:1': [1, 1],
	'4:3': [4, 3],
	'3:4': [3, 4],
	'20:9': [20, 9],
};

export const LEGACY_SIZE_TO_RATIO = {
	small: '1:1',
	compact: '1:1',
	large: '1:1',
	huge: '1:1',
	medium: '4:3',
	wide: '20:9',
	tall: '3:4',
};

export const MIN_ZOOM = 40;
export const MAX_ZOOM = 100;
export const DEFAULT_ZOOM = 45;
export const ZOOM_STEP = 5;
export const MIN_WIDGET_DIMENSION = 64;
export const DEFAULT_FONT_TITLE = 12;
export const DEFAULT_FONT_SUBTITLE = 11;
export const DEFAULT_FONT_BODY = 10;

export const FONT_RANGES = {
	title: {min: 8, max: 40, default: DEFAULT_FONT_TITLE},
	subtitle: {min: 8, max: 36, default: DEFAULT_FONT_SUBTITLE},
	body: {min: 7, max: 32, default: DEFAULT_FONT_BODY},
};

export function normalizeRatio(value, fallback = '1:1') {
	const raw = String(value ?? '').trim().toLowerCase();
	if (Object.hasOwn(RATIO_VALUES, raw))
		return raw;
	if (Object.hasOwn(LEGACY_SIZE_TO_RATIO, raw))
		return LEGACY_SIZE_TO_RATIO[raw];
	return Object.hasOwn(RATIO_VALUES, fallback) ? fallback : '1:1';
}

export function normalizeZoom(value, fallback = DEFAULT_ZOOM) {
	const num = Number(value);
	if (!Number.isFinite(num))
		return fallback;
	const stepped = Math.round(num / ZOOM_STEP) * ZOOM_STEP;
	return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, stepped));
}

export function vhFractionForZoom(zoom) {
	const z = normalizeZoom(zoom);
	return 0.15 + ((z - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)) * 0.30;
}

export function vhPercentForZoom(zoom) {
	return Math.round(vhFractionForZoom(zoom) * 1000) / 10;
}

export function normalizeFonts(fonts) {
	const src = fonts && typeof fonts === 'object' ? fonts : {};
	const clampFont = (value, {min, max, default: fallback}) => {
		const num = Number(value);
		return Number.isFinite(num) ? Math.max(min, Math.min(max, Math.round(num))) : fallback;
	};
	return {
		title: clampFont(src.title, FONT_RANGES.title),
		subtitle: clampFont(src.subtitle, FONT_RANGES.subtitle),
		body: clampFont(src.body, FONT_RANGES.body),
	};
}

export function widgetTypography(width, height, theme = null) {
	const w = Math.max(64, Number(width) || 162);
	const h = Math.max(64, Number(height) || 162);
	const refHeight = Math.min(h, w * 1.35);
	const scale = Math.max(0.75, Math.min(1.65, Math.pow(Math.max(96, refHeight) / 162, 0.45)));
	const fonts = normalizeFonts(theme?.fonts);
	const baseCaption = Math.max(7, Math.round(fonts.body * 0.9));

	return {
		scale,
		title: Math.round(fonts.title * scale),
		subheading: Math.round(fonts.subtitle * scale),
		body: Math.round(fonts.body * scale),
		caption: Math.round(baseCaption * scale),
	};
}

export function computeWidgetDimensions(ratio, zoom = DEFAULT_ZOOM, bounds = {}) {
	const normRatio = normalizeRatio(ratio);
	const normZoom = normalizeZoom(zoom);
	const [rw, rh] = RATIO_VALUES[normRatio];
	const monitorWidth = Number.isFinite(bounds.monitorWidth) && bounds.monitorWidth > 0 ? bounds.monitorWidth : 1920;
	const monitorHeight = Number.isFinite(bounds.monitorHeight) && bounds.monitorHeight > 0 ? bounds.monitorHeight : 1080;
	const panelHeight = Number.isFinite(bounds.panelHeight) && bounds.panelHeight >= 0 ? bounds.panelHeight : 32;
	const gap = Number.isFinite(bounds.gap) && bounds.gap >= 0 ? bounds.gap : 20;

	const referenceSide = Math.min(monitorWidth, monitorHeight);
	const rawHeight = Math.round(referenceSide * vhFractionForZoom(normZoom));
	const rawWidth = Math.round(rawHeight * (rw / rh));

	const maxWidth = Math.max(MIN_WIDGET_DIMENSION, monitorWidth - gap * 2);
	const maxHeight = Math.max(MIN_WIDGET_DIMENSION, monitorHeight - panelHeight - gap * 2);
	const fitScale = Math.min(1, maxWidth / Math.max(1, rawWidth), maxHeight / Math.max(1, rawHeight));

	return [
		Math.max(MIN_WIDGET_DIMENSION, Math.round(rawWidth * fitScale)),
		Math.max(MIN_WIDGET_DIMENSION, Math.round(rawHeight * fitScale)),
	];
}

export function previewDimensions(ratio, referenceHeight = 216) {
	const [rw, rh] = RATIO_VALUES[normalizeRatio(ratio)];
	return [
		Math.round(referenceHeight * (rw / rh)),
		referenceHeight,
	];
}

export function effectiveBorderRadius(baseRadius, width, height) {
	const minSide = Math.min(Math.max(1, width), Math.max(1, height));
	return Math.max(8, Math.min(baseRadius, Math.round(minSide * 0.16)));
}
