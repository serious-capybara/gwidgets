import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';
import {surfaceStyle, watchSettings} from '../../utils/widget.js';
import {DEFAULT_FONT_TITLE, SUPPORTED_RATIOS, cornerSafePadding, normalizeFonts} from '../../utils/widgetSize.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

export const type = 'digitalclock';
export const label = 'Digital Clock';
export const stylesheet = 'widgets/digitalclock/stylesheet.css';
export const appIds = ['org.gnome.clocks.desktop'];
export const defaultSize = '4:3';
export const supportedSizes = SUPPORTED_RATIOS;

const CORNER_RADIUS = 16;

function pad(value) {
	return String(value).padStart(2, '0');
};

function clamp(value, min, max) {
	return Math.max(min, Math.min(max, value));
};

function colorFromHex(hex, fallback) {
	const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));

	if (!match) return fallback;

	const value = Number.parseInt(match[1], 16);

	return [
		((value >> 16) & 0xff) / 255,
		((value >> 8) & 0xff) / 255,
		(value & 0xff) / 255,
	];
};

function escapeMarkup(text) {
	return String(text)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
};

function roundedRectangle(cr, x, y, width, height, radius) {
	const r = Math.min(radius, width / 2, height / 2);

	cr.moveTo(x + r, y);
	cr.lineTo(x + width - r, y);
	cr.arc(x + width - r, y + r, r, -Math.PI / 2, 0);
	cr.lineTo(x + width, y + height - r);
	cr.arc(x + width - r, y + height - r, r, 0, Math.PI / 2);
	cr.lineTo(x + r, y + height);
	cr.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI);
	cr.lineTo(x, y + r);
	cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
	cr.closePath();
};

const DigitalClockFace = GObject.registerClass(
	class DigitalClockFace extends St.DrawingArea {
		_init(options) {
			super._init({
				style_class: 'widget-digitalclock-face',
				x_expand: true,
				y_expand: true,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.FILL,
			});

			this._theme = options?.theme ?? {};
			this._use24h = options?.use24h ?? true;
			this._wantSeconds = options?.wantSeconds ?? false;
			this._showSeconds = options?.showSeconds ?? false;
			this._showAmPm = options?.showAmPm ?? true;
			this._radius = options?.radius ?? CORNER_RADIUS;
			this._vertical = options?.vertical ?? false;
			this._sizeKey = options?.sizeKey ?? 'small';
			this._fontScale = normalizeFonts(this._theme?.fonts).title / DEFAULT_FONT_TITLE;
			this._dark = this._theme.dark ?? false;
			this._textColor = colorFromHex(this._theme.text, this._dark ? [1, 1, 1] : [0.1, 0.09, 0.16]);
			this._tickColor = colorFromHex(this._theme.muted, this._dark ? [1, 1, 1] : [0.1, 0.09, 0.16]);
			this._tickAlpha = this._dark ? 0.34 : 0.2;
			this._dpi = PangoCairo.font_map_get_default()?.get_resolution() || 96;
			this._repaintTimeoutId = 0;
			this._borderSurface = null;
			this._borderWidth = 0;
			this._borderHeight = 0;
			this._isPreview = Boolean(options?.isPreview);

			if (!this._isPreview) {
				this.connectObject('notify::mapped', () => {
					if (this.mapped) {
						this.queue_repaint();
						this._scheduleRepaint();
					} else {
						this._stopRepaint();
					};
				}, this);
				if (this.mapped) {
					this._scheduleRepaint();
				};
			};
			this.connectObject('destroy', this._onDestroy.bind(this), this);
			this.connectObject('notify::width', this._onSizeChange.bind(this), this);
			this.connectObject('notify::height', this._onSizeChange.bind(this), this);
		};

		_onSizeChange() {
			this._disposeBorderSurface();
			this.queue_repaint();
		};

		_disposeBorderSurface() {
			if (typeof this._borderSurface?.finish === 'function') {
				this._borderSurface.finish();
			};
			this._borderSurface = null;
			this._borderWidth = 0;
			this._borderHeight = 0;
		};

		_stopRepaint() {
			if (this._repaintTimeoutId) {
				GLib.Source.remove(this._repaintTimeoutId);
				this._repaintTimeoutId = 0;
			};
		};

		_onDestroy() {
			this._stopRepaint();
			this._disposeBorderSurface();
		};

		_scheduleRepaint() {
			if (this._isPreview || !this.mapped || this._repaintTimeoutId) return;
			const nowMs = Date.now();
			const stepMs = this._showSeconds ? 1000 : 60000;
			const delay = Math.max(50, stepMs - (nowMs % stepMs) + 30);

			this._repaintTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
				this._repaintTimeoutId = 0;

				if (!this.get_parent() || !this.mapped) return GLib.SOURCE_REMOVE;

				this.queue_repaint();
				this._scheduleRepaint();
				return GLib.SOURCE_REMOVE;
			});

			GLib.Source.set_name_by_id(this._repaintTimeoutId, '[gwidgets] digital clock repaint');
		};

		_buildTimeParts(now) {
			const hours = now.getHours();
			const minutes = now.getMinutes();
			const seconds = now.getSeconds();
			let hourStr;
			let suffix = null;

			if (this._use24h) {
				hourStr = pad(hours);
			} else {
				hourStr = String(hours % 12 || 12);
			};

			if (!this._use24h && this._showAmPm) {
				suffix = hours < 12 ? _('AM') : _('PM');
			};

			return {
				hours: hourStr,
				minutes: pad(minutes),
				seconds: pad(seconds),
				suffix,
			};
		};

		_drawHorizontal(cr, parts, opts) {
			const {width, height, inset, availWidth, availHeight, dpi, textColor} = opts;
			const main = this._showSeconds
				? `${parts.hours}:${parts.minutes}:${parts.seconds}`
				: `${parts.hours}:${parts.minutes}`;
			const units = main.length * 0.64 + (parts.suffix ? (1 + parts.suffix.length) * 0.34 : 0);
			const aspect = height > 0 ? width / height : 1;
			const heightRatio = aspect >= 1.6 ? 0.62 : aspect >= 1.2 ? 0.52 : 0.44;
			let fontSize = clamp(
				Math.floor(Math.min(availWidth / Math.max(1, units), availHeight * heightRatio * this._fontScale)),
				8,
				220);

			const buildLayout = px => {
				const suffixSize = Math.max(8, Math.round(px * 0.48));
				let markup = `<span font_family="Sans" font_weight="bold" font_features="tnum=1" size="${(px * 72 / dpi).toFixed(1)}pt">${escapeMarkup(main)}</span>`;
				if (parts.suffix) {
					markup += `<span font_family="Sans" font_weight="bold" size="${(suffixSize * 72 / dpi).toFixed(1)}pt"> ${escapeMarkup(parts.suffix)}</span>`;
				};
				const layout = PangoCairo.create_layout(cr);
				layout.set_markup(markup, -1);
				const [ink] = layout.get_pixel_extents();
				return {layout, ink};
			};

			let measured = buildLayout(fontSize);
			if (measured.ink.width > availWidth || measured.ink.height > availHeight) {
				const fitRatio = Math.min(
					availWidth / Math.max(1, measured.ink.width),
					availHeight / Math.max(1, measured.ink.height)
				);
				fontSize = clamp(Math.floor(fontSize * fitRatio * 0.96), 8, 220);
				measured = buildLayout(fontSize);
			};

			const {layout, ink} = measured;
			const textX = Math.floor((width - ink.width) / 2) - ink.x;
			const textY = Math.max(inset, Math.floor((height - ink.height) / 2) - ink.y);

			cr.setSourceRGBA(textColor[0], textColor[1], textColor[2], 1);
			cr.moveTo(textX, textY);
			PangoCairo.show_layout(cr, layout);
		};

		_drawVertical(cr, parts, opts) {
			const {width, inset, availWidth, availHeight, dpi, textColor} = opts;
			const rowTexts = [parts.hours, parts.minutes];

			if (this._showSeconds) {
				rowTexts.push(parts.seconds);
			};

			if (parts.suffix) {
				rowTexts.push(parts.suffix);
			};

			const maxChars = Math.max(...rowTexts.map(text => text.length), 1);
			const rowHeight = availHeight / rowTexts.length;
			let fontSize = clamp(
				Math.floor(Math.min(availWidth / (maxChars * 0.64), rowHeight * 0.80 * Math.min(1.25, this._fontScale))),
				8,
				220);

			const buildRowLayouts = px => {
				const pt = (px * 72 / dpi).toFixed(1);
				return rowTexts.map(text => {
					const markup = `<span font_family="Sans" font_weight="bold" font_features="tnum=1" size="${pt}pt">${escapeMarkup(text)}</span>`;
					const layout = PangoCairo.create_layout(cr);
					layout.set_markup(markup, -1);
					const [ink] = layout.get_pixel_extents();
					return {layout, ink};
				});
			};

			let rows = buildRowLayouts(fontSize);
			const maxInkW = Math.max(...rows.map(r => r.ink.width), 1);
			const maxInkH = Math.max(...rows.map(r => r.ink.height), 1);
			if (maxInkW > availWidth || maxInkH > rowHeight * 0.94) {
				const fitRatio = Math.min(availWidth / maxInkW, (rowHeight * 0.94) / maxInkH);
				fontSize = clamp(Math.floor(fontSize * fitRatio * 0.95), 8, 220);
				rows = buildRowLayouts(fontSize);
			};

			rows.forEach(({layout, ink}, index) => {
				const textX = Math.floor((width - ink.width) / 2) - ink.x;
				const textY = Math.floor(inset + index * rowHeight + (rowHeight - ink.height) / 2) - ink.y;

				cr.setSourceRGBA(textColor[0], textColor[1], textColor[2], 1);
				cr.moveTo(textX, textY);
				PangoCairo.show_layout(cr, layout);
			});
		};

		_ensureBorderSurface(width, height, inset) {
			if (this._borderSurface && this._borderWidth === width && this._borderHeight === height) {
				return this._borderSurface;
			};
			this._disposeBorderSurface();
			const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
			const borderCr = new Cairo.Context(surface);
			const minSide = Math.min(width, height);
			const dash = clamp(minSide * 4 / 180, 2.4, 12);
			const gap = dash * 1.5;
			const lineWidth = clamp(minSide * 3.5 / 180, 1.6, 5);
			const frameRadius = clamp(this._radius, 0, Math.floor(minSide / 2));
			const tickColor = this._tickColor;

			roundedRectangle(borderCr, inset, inset, width - inset * 2, height - inset * 2, frameRadius);
			borderCr.setLineWidth(lineWidth);
			borderCr.setDash([dash, gap], 0);
			borderCr.setSourceRGBA(tickColor[0], tickColor[1], tickColor[2], this._tickAlpha);
			borderCr.stroke();
			borderCr.$dispose();
			this._borderSurface = surface;
			this._borderWidth = width;
			this._borderHeight = height;
			return surface;
		};

		vfunc_repaint() {
			const cr = this.get_context();
			const [width, height] = this.get_surface_size();

			if (width <= 0 || height <= 0) {
				cr.$dispose();
				return;
			};

			const minSide = Math.min(width, height);
			const aspect = width / height;
			const showSeconds = this._wantSeconds && (minSide >= 120 || (width >= 195 && height >= 84));
			const stacked = height > width * 1.12 || (Math.abs(aspect - 1) <= 0.16 && minSide >= 170 && (showSeconds || (!this._use24h && this._showAmPm)));
			if (showSeconds !== this._showSeconds) {
				this._showSeconds = showSeconds;
				this._stopRepaint();
				this._scheduleRepaint();
			};

			const now = new Date();
			const parts = this._buildTimeParts(now);
			const inset = clamp(Math.round(minSide * 0.045), 3, 10);
			const textColor = this._textColor;

			cr.setSourceSurface(this._ensureBorderSurface(width, height, inset), 0, 0);
			cr.paint();

			const availWidth = Math.max(10, width - inset * 2 - 4);
			const availHeight = Math.max(10, height - inset * 2 - 2);
			const opts = {
				width,
				height,
				inset,
				availWidth,
				availHeight,
				dpi: this._dpi,
				textColor,
			};

			if (stacked) {
				this._drawVertical(cr, parts, opts);
			} else {
				this._drawHorizontal(cr, parts, opts);
			};

			cr.$dispose();
		};
	}
);

export function style(theme) {
	return surfaceStyle(theme);
};

function setting(settings, getter, key, fallback) {
	if (!settings) return fallback;

	try {
		return settings[getter](key);
	} catch (_error) {
		return fallback;
	};
};

export function render({body, theme, settings, widget, sizeForWidget, refresh, isPreview = false}) {
	if (!isPreview) {
		watchSettings(body, settings,
			['digitalclock-hour-format', 'digitalclock-show-seconds', 'digitalclock-show-ampm'], refresh);
	};
	const sizeKey = String(widget?.size ?? defaultSize);
	const [width, height] = sizeForWidget ? sizeForWidget(widget) : [288, 216];
	const vertical = height > width * 1.15;
	const use24h = setting(settings, 'get_string', 'digitalclock-hour-format', '24') !== '12';
	const wantSeconds = setting(settings, 'get_boolean', 'digitalclock-show-seconds', false);
	const showSeconds = wantSeconds && (Math.min(width, height) >= 120 || (width >= 195 && height >= 84));
	const showAmPm = setting(settings, 'get_boolean', 'digitalclock-show-ampm', true);
	const outerPad = Number.isFinite(theme?.padding)
		? theme.padding
		: cornerSafePadding(width, height, theme?.radius ?? CORNER_RADIUS, theme?.stroke !== false);
	const outerRadius = theme?.radius ?? CORNER_RADIUS;
	const innerRadius = Math.max(6, outerRadius - Math.round(outerPad * 0.65));
	const face = new DigitalClockFace({
		theme,
		use24h,
		wantSeconds,
		showSeconds,
		showAmPm,
		radius: innerRadius,
		vertical,
		sizeKey,
		isPreview,
	});

	body.add_child(face);
};
