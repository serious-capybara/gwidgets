import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {surfaceStyle} from '../../utils/widget.js';
import {SUPPORTED_RATIOS} from '../../utils/widgetSize.js';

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
			this._accent = colorFromHex(theme?.accent, [0.86, 0.1, 0.12]);
			this._marks = this._dark ? [0.96, 0.96, 0.96] : [0.14, 0.12, 0.18];
			this._hands = this._dark ? [1, 1, 1] : [0.12, 0.11, 0.16];
			this._centerDot = this._dark ? [0, 0, 0, 0.95] : [1, 1, 1, 0.95];
			this._repaintTimeoutId = 0;

			if (!isPreview) {
				this._repaintTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
					if (!this.get_parent()) {
						this._repaintTimeoutId = 0;
						return GLib.SOURCE_REMOVE;
					};

					if (this.mapped) {
						this.queue_repaint();
					};
					return GLib.SOURCE_CONTINUE;
				});
				this.connectObject('notify::mapped', () => {
					if (this.mapped) {
						this.queue_repaint();
					};
				}, this);
			};

			this.connectObject('destroy', this._onDestroy.bind(this), this);
		};

		_onDestroy() {
			if (this._repaintTimeoutId) {
				GLib.Source.remove(this._repaintTimeoutId);
				this._repaintTimeoutId = 0;
			};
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
			const clockRadius = clamp(Math.round(size * 0.13), 8, 38);
			const centerX = width / 2;
			const centerY = height / 2;
			const halfW = Math.max(8, width / 2 - inset);
			const halfH = Math.max(8, height / 2 - inset);
			const handScale = Math.min(halfW, halfH);
			const hour = now.getHours() % 12;
			const minute = now.getMinutes();
			const second = now.getSeconds();
			const marks = this._marks;
			const hands = this._hands;
			const centerDot = this._centerDot;

			roundedRectangle(cr, 0, 0, width, height, clockRadius);
			cr.clip();
			cr.setLineCap(1);

			for (const {dx, dy, major} of CLOCK_TICKS) {
				const tickLength = clamp((major ? 14 : 7) * s, major ? 4 : 2, major ? 28 : 14);
				const edgeDistance = Math.min(
					halfW / Math.max(1e-4, Math.abs(dx)),
					halfH / Math.max(1e-4, Math.abs(dy))
				);
				const lineWidth = major ? Math.max(1.2, 2.2 * s) : Math.max(0.7, 1.0 * s);
				const outer = edgeDistance + lineWidth;
				const inner = outer - tickLength;

				cr.moveTo(centerX + dx * inner, centerY + dy * inner);
				cr.lineTo(centerX + dx * outer, centerY + dy * outer);
				cr.setLineWidth(lineWidth);
				cr.setSourceRGBA(...marks, major ? 0.54 : 0.26);
				cr.stroke();
			};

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
