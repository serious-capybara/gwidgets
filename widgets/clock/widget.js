import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {surfaceStyle} from '../../utils/widget.js';
import {SUPPORTED_RATIOS, effectiveBorderRadius} from '../../utils/widgetSize.js';

export const type = 'clock';
export const label = 'Analog Clock';
export const stylesheet = 'widgets/clock/stylesheet.css';
export const defaultSize = '1:1';
export const supportedSizes = SUPPORTED_RATIOS;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const CLOCK_TICKS = Array.from({length: 60}, (_, tick) => {
	const angle = tick / 60 * Math.PI * 2 - Math.PI / 2;
	return {dx: Math.cos(angle), dy: Math.sin(angle), major: tick % 5 === 0};
});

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

const AnalogClockFace = GObject.registerClass(
	class AnalogClockFace extends St.DrawingArea {
		_init(theme, isPreview = false) {
			super._init({
				x_expand: true,
				y_expand: true,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.FILL,
			});

			this._dark = theme?.dark ?? false;
			this._baseRadius = theme?.radius ?? 26;
			this._accent = colorFromHex(theme?.accent, [0.86, 0.1, 0.12]);
			this._marks = this._dark ? [0.96, 0.96, 0.96] : [0.14, 0.12, 0.18];
			this._hands = this._dark ? [1, 1, 1] : [0.12, 0.11, 0.16];
			this._centerDot = this._dark ? [0, 0, 0, 0.95] : [1, 1, 1, 0.95];
			this._repaintTimeoutId = 0;
			this._dialSurface = null;
			this._dialWidth = 0;
			this._dialHeight = 0;
			this._isPreview = Boolean(isPreview);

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
		};

		_stopRepaint() {
			if (this._repaintTimeoutId) {
				GLib.Source.remove(this._repaintTimeoutId);
				this._repaintTimeoutId = 0;
			};
		};

		_scheduleRepaint() {
			if (this._isPreview || !this.mapped || this._repaintTimeoutId) return;
			const delay = Math.max(50, 1000 - (Date.now() % 1000) + 20);
			this._repaintTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
				this._repaintTimeoutId = 0;
				if (!this.get_parent() || !this.mapped) return GLib.SOURCE_REMOVE;
				this.queue_repaint();
				this._scheduleRepaint();
				return GLib.SOURCE_REMOVE;
			});
		};

		_disposeDialSurface() {
			if (typeof this._dialSurface?.finish === 'function') {
				this._dialSurface.finish();
			};
			this._dialSurface = null;
			this._dialWidth = 0;
			this._dialHeight = 0;
		};

		_ensureDialSurface(width, height, clockRadius) {
			if (this._dialSurface && this._dialWidth === width && this._dialHeight === height) {
				return this._dialSurface;
			};
			this._disposeDialSurface();
			const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
			const dialCr = new Cairo.Context(surface);
			const size = Math.min(width, height);
			const s = size / 220;
			const inset = clamp(Math.round(size * 0.075), 4, 24);
			const centerX = width / 2;
			const centerY = height / 2;
			const rawHalfW = Math.max(8, width / 2 - inset);
			const rawHalfH = Math.max(8, height / 2 - inset);
			const maxDialReach = Math.round(Math.min(rawHalfW, rawHalfH) * 1.28);
			const halfW = Math.min(rawHalfW, maxDialReach);
			const halfH = Math.min(rawHalfH, maxDialReach);
			const marks = this._marks;

			roundedRectangle(dialCr, 0, 0, width, height, clockRadius);
			dialCr.clip();
			dialCr.setLineCap(1);

			for (const {dx, dy, major} of CLOCK_TICKS) {
				const tickLength = clamp((major ? 14 : 7) * s, major ? 4 : 2, major ? 28 : 14);
				const edgeDistance = Math.min(
					halfW / Math.max(1e-4, Math.abs(dx)),
					halfH / Math.max(1e-4, Math.abs(dy))
				);
				const lineWidth = major ? Math.max(1.2, 2.2 * s) : Math.max(0.7, 1.0 * s);
				const outer = edgeDistance + lineWidth;
				const inner = outer - tickLength;

				dialCr.moveTo(centerX + dx * inner, centerY + dy * inner);
				dialCr.lineTo(centerX + dx * outer, centerY + dy * outer);
				dialCr.setLineWidth(lineWidth);
				dialCr.setSourceRGBA(...marks, major ? 0.54 : 0.26);
				dialCr.stroke();
			};
			dialCr.$dispose();
			this._dialSurface = surface;
			this._dialWidth = width;
			this._dialHeight = height;
			return surface;
		};

		_onDestroy() {
			this._stopRepaint();
			this._disposeDialSurface();
		};

		vfunc_repaint() {
			const cr = this.get_context();
			const [width, height] = this.get_surface_size();

			if (width <= 0 || height <= 0) {
				cr.$dispose();
				return;
			};

			const now = new Date();
			const size = Math.min(width, height);
			const s = size / 220;
			const inset = clamp(Math.round(size * 0.075), 4, 24);
			const clockRadius = clamp(effectiveBorderRadius(this._baseRadius, width, height), 8, Math.floor(size / 2));
			const centerX = width / 2;
			const centerY = height / 2;
			const halfW = Math.max(8, width / 2 - inset);
			const halfH = Math.max(8, height / 2 - inset);
			const handScale = Math.min(halfW, halfH);
			const hour = now.getHours() % 12;
			const minute = now.getMinutes();
			const second = now.getSeconds();
			const hands = this._hands;
			const centerDot = this._centerDot;

			const dial = this._ensureDialSurface(width, height, clockRadius);
			cr.setSourceSurface(dial, 0, 0);
			cr.paint();

			roundedRectangle(cr, 0, 0, width, height, clockRadius);
			cr.clip();
			cr.setLineCap(1);

			const drawHand = (angle, length, handWidth, red, green, blue, alpha = 1) => {
				cr.moveTo(centerX, centerY);
				cr.lineTo(centerX + Math.cos(angle) * length, centerY + Math.sin(angle) * length);
				cr.setLineWidth(handWidth);
				cr.setSourceRGBA(red, green, blue, alpha);
				cr.stroke();
			};

			const hourAngle = ((hour + minute / 60) / 12) * Math.PI * 2 - Math.PI / 2;
			const minuteAngle = ((minute + second / 60) / 60) * Math.PI * 2 - Math.PI / 2;
			const secondAngle = (second / 60) * Math.PI * 2 - Math.PI / 2;

			drawHand(hourAngle, handScale * 0.48, Math.max(1.8, 6.2 * s), ...hands);
			drawHand(minuteAngle, handScale * 0.70, Math.max(1.3, 4.0 * s), ...hands);
			drawHand(secondAngle, handScale * 0.74, Math.max(0.9, 1.8 * s), ...this._accent, 0.92);

			cr.arc(centerX, centerY, Math.max(2.4, 5.2 * s), 0, Math.PI * 2);
			cr.setSourceRGBA(...this._accent, 1);
			cr.fill();
			cr.arc(centerX, centerY, Math.max(1.1, 2.2 * s), 0, Math.PI * 2);
			cr.setSourceRGBA(...centerDot);
			cr.fill();
			cr.$dispose();
		};
	}
);

export function style(theme) {
	return surfaceStyle(theme);
};

export function render({body, theme, isPreview = false}) {
	const clock = new AnalogClockFace(theme, isPreview);

	clock.set_x_expand(true);
	clock.set_y_expand(true);
	body.add_child(clock);
};
