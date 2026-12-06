import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {parseCssColor} from '../../utils/colors.js';

function roundedRect(cr, x, y, w, h, r) {
	const rad = Math.min(r, w / 2, h / 2);
	cr.newSubPath();
	cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
	cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
	cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
	cr.arc(x + rad, y + rad, rad, Math.PI, Math.PI * 1.5);
	cr.closePath();
};

function drawNotehead(cr, cx, cy, rx, ry) {
	cr.save();
	cr.translate(cx, cy);
	cr.rotate(-0.34);
	cr.scale(rx, ry);
	cr.arc(0, 0, 1, 0, Math.PI * 2);
	cr.restore();
};

function drawTriangle(cr, points, strokePad = 1.6) {
	cr.newSubPath();
	cr.moveTo(points[0][0], points[0][1]);
	cr.lineTo(points[1][0], points[1][1]);
	cr.lineTo(points[2][0], points[2][1]);
	cr.closePath();
	cr.fillPreserve();
	if (strokePad > 0) {
		cr.setLineJoin(1);
		cr.setLineCap(1);
		cr.setLineWidth(strokePad);
		cr.stroke();
	} else {
		cr.newPath();
	};
};

function paintGlyph(cr, kind, rgba, alpha, size) {
	const scale = size / 24;
	cr.save();
	cr.scale(scale, scale);
	cr.setSourceRGBA(rgba.r, rgba.g, rgba.b, rgba.a * alpha);
	cr.setLineCap(1);
	cr.setLineJoin(1);

	if (kind === 'play') {
		drawTriangle(cr, [[7.8, 5.4], [18.8, 12.0], [7.8, 18.6]], 2.2);
	} else if (kind === 'pause') {
		roundedRect(cr, 6.4, 5.2, 4.1, 13.6, 1.8);
		cr.fill();
		roundedRect(cr, 13.5, 5.2, 4.1, 13.6, 1.8);
		cr.fill();
	} else if (kind === 'prev') {
		roundedRect(cr, 5.0, 6.0, 2.5, 12.0, 1.25);
		cr.fill();
		drawTriangle(cr, [[18.4, 6.4], [9.4, 12.0], [18.4, 17.6]], 1.8);
	} else if (kind === 'next') {
		drawTriangle(cr, [[5.6, 6.4], [14.6, 12.0], [5.6, 17.6]], 1.8);
		roundedRect(cr, 16.5, 6.0, 2.5, 12.0, 1.25);
		cr.fill();
	} else if (kind === 'repeat' || kind === 'repeat-one') {
		cr.setLineWidth(2.0);
		cr.newSubPath();
		cr.moveTo(4.6, 10.6);
		cr.lineTo(4.6, 8.8);
		cr.arc(6.8, 8.8, 2.2, Math.PI, Math.PI * 1.5);
		cr.lineTo(18.0, 6.6);
		cr.stroke();

		cr.newSubPath();
		cr.moveTo(15.4, 4.1);
		cr.lineTo(18.6, 6.6);
		cr.lineTo(15.4, 9.1);
		cr.stroke();

		cr.newSubPath();
		cr.moveTo(19.4, 13.4);
		cr.lineTo(19.4, 15.2);
		cr.arc(17.2, 15.2, 2.2, 0, Math.PI / 2);
		cr.lineTo(6.0, 17.4);
		cr.stroke();

		cr.newSubPath();
		cr.moveTo(8.6, 14.9);
		cr.lineTo(5.4, 17.4);
		cr.lineTo(8.6, 19.9);
		cr.stroke();

		if (kind === 'repeat-one') {
			cr.setLineWidth(1.9);
			cr.newSubPath();
			cr.moveTo(10.8, 10.3);
			cr.lineTo(12.2, 9.1);
			cr.lineTo(12.2, 14.9);
			cr.stroke();
		};
	} else if (kind === 'lyrics' || kind === 'cover-emblem') {
		const isEmblem = kind === 'cover-emblem';
		cr.setLineWidth(isEmblem ? 2.1 : 2.2);
		// Beamed eighth notes (modern curved double music note)
		cr.newSubPath();
		cr.moveTo(8.8, 16.2);
		cr.lineTo(8.8, 6.2);
		cr.lineTo(18.6, 4.2);
		cr.lineTo(18.6, 14.4);
		cr.stroke();

		// Thick top beam bar
		cr.setLineWidth(isEmblem ? 2.8 : 2.7);
		cr.newSubPath();
		cr.moveTo(8.8, 6.6);
		cr.lineTo(18.6, 4.6);
		cr.stroke();

		drawNotehead(cr, 6.6, 17.0, 3.1, 2.3);
		cr.fill();
		drawNotehead(cr, 16.4, 15.2, 3.1, 2.3);
		cr.fill();
	} else if (kind === 'back') {
		cr.setLineWidth(2.3);
		cr.newSubPath();
		cr.moveTo(14.8, 6.2);
		cr.lineTo(8.6, 12.0);
		cr.lineTo(14.8, 17.8);
		cr.stroke();
	};

	cr.restore();
};

export const MusicGlyph = GObject.registerClass(
	class MusicGlyph extends St.DrawingArea {
		_init(kind, size = 18, color = '#ffffff', alpha = 1) {
			super._init({
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
			});
			this._kind = kind;
			this._glyphSize = size;
			this._colorSpec = color;
			this._rgba = parseCssColor(color);
			this._alpha = alpha;
			this.set_size(size, size);
		};

		setGlyph(kind, color = null, alpha = null) {
			let dirty = false;
			if (kind && kind !== this._kind) {
				this._kind = kind;
				dirty = true;
			};
			if (color !== null && color !== this._colorSpec) {
				this._colorSpec = color;
				this._rgba = parseCssColor(color);
				dirty = true;
			};
			if (alpha !== null && alpha !== this._alpha) {
				this._alpha = alpha;
				dirty = true;
			};
			if (dirty) {
				this.queue_repaint();
			};
		};

		vfunc_repaint() {
			const cr = this.get_context();
			const [width, height] = this.get_surface_size();
			if (width <= 0 || height <= 0) {
				cr.$dispose();
				return;
			};

			const size = Math.min(width, height);
			cr.save();
			cr.translate((width - size) / 2, (height - size) / 2);
			paintGlyph(cr, this._kind, this._rgba, this._alpha, size);
			cr.restore();
			cr.$dispose();
		};
	});
