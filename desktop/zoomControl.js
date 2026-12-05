import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {HORIZONTAL} from '../compatibility.js';
import {raiseActor} from './surface.js';
import {DEFAULT_ZOOM, MAX_ZOOM, MIN_ZOOM, ZOOM_STEP, normalizeZoom} from '../utils/widgetSize.js';

const BAR_WIDTH = 260;
const BAR_HEIGHT = 42;
const TRACK_WIDTH = 112;
const TRACK_AREA_HEIGHT = 28;
const TRACK_BAR_HEIGHT = 4;
const THUMB_SIZE = 16;
const POPOVER_GAP = 10;

export class DesktopZoomControl {
	constructor(layer, {getAccentColor, onPreview, onCommit}) {
		this._layer = layer;
		this._getAccentColor = getAccentColor;
		this._onPreview = onPreview;
		this._onCommit = onCommit;
		this._widget = null;
		this._currentZoom = DEFAULT_ZOOM;
		this._sliderOwner = {};
		this._dragging = false;

		this._buildActor();
	};

	_buildActor() {
		this._actor = new St.BoxLayout({
			...HORIZONTAL,
			style_class: 'widget-zoom-popover',
			width: BAR_WIDTH,
			height: BAR_HEIGHT,
			reactive: true,
			visible: false,
			y_align: Clutter.ActorAlign.CENTER,
		});

		this._minusButton = new St.Button({
			style_class: 'button widget-zoom-button',
			width: 28,
			height: 28,
			reactive: true,
			can_focus: true,
			track_hover: true,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: 'Decrease widget zoom',
			child: new St.Icon({icon_name: 'list-remove-symbolic', icon_size: 14}),
		});
		this._bindStepButton(this._minusButton, -ZOOM_STEP);
		this._actor.add_child(this._minusButton);

		this._trackHit = new St.Widget({
			layout_manager: new Clutter.FixedLayout(),
			width: TRACK_WIDTH,
			height: TRACK_AREA_HEIGHT,
			reactive: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._trackBg = new St.Widget({
			style_class: 'widget-zoom-track-bg',
			width: TRACK_WIDTH,
			height: TRACK_BAR_HEIGHT,
			x: 0,
			y: Math.round((TRACK_AREA_HEIGHT - TRACK_BAR_HEIGHT) / 2),
		});
		this._trackFill = new St.Widget({
			style_class: 'widget-zoom-track-fill',
			width: 0,
			height: TRACK_BAR_HEIGHT,
			x: 0,
			y: Math.round((TRACK_AREA_HEIGHT - TRACK_BAR_HEIGHT) / 2),
		});
		this._thumb = new St.Widget({
			style_class: 'widget-zoom-thumb',
			width: THUMB_SIZE,
			height: THUMB_SIZE,
			x: 0,
			y: Math.round((TRACK_AREA_HEIGHT - THUMB_SIZE) / 2),
		});
		this._trackHit.add_child(this._trackBg);
		this._trackHit.add_child(this._trackFill);
		this._trackHit.add_child(this._thumb);
		this._actor.add_child(this._trackHit);

		this._plusButton = new St.Button({
			style_class: 'button widget-zoom-button',
			width: 28,
			height: 28,
			reactive: true,
			can_focus: true,
			track_hover: true,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: 'Increase widget zoom',
			child: new St.Icon({icon_name: 'list-add-symbolic', icon_size: 14}),
		});
		this._bindStepButton(this._plusButton, ZOOM_STEP);
		this._actor.add_child(this._plusButton);

		this._valueLabel = new St.Label({
			style_class: 'widget-zoom-value',
			text: `${DEFAULT_ZOOM}%`,
			x_expand: true,
			x_align: Clutter.ActorAlign.END,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._actor.add_child(this._valueLabel);

		this._trackHit.connectObject('captured-event', (_actor, event) => {
			if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== 1 || !this._widget) {
				return Clutter.EVENT_PROPAGATE;
			};
			this._beginSliderDrag(event);
			return Clutter.EVENT_STOP;
		}, this._trackHit);

		this._actor.connectObject('button-press-event', () => Clutter.EVENT_STOP, this._actor);

		this._layer.add_child(this._actor);
	};

	get actor() {
		return this._actor;
	};

	get visible() {
		return Boolean(this._actor?.visible);
	};

	get dragging() {
		return this._dragging;
	};

	containsStagePoint(stageX, stageY) {
		if (!this._actor || !this._actor.visible) return false;
		const [x, y] = this._actor.get_transformed_position();
		const [width, height] = this._actor.get_transformed_size();
		return stageX >= x && stageX <= x + width && stageY >= y && stageY <= y + height;
	};

	showFor(widget, rect) {
		if (!this._actor || !widget) return;
		this._widget = widget;
		this._setVisualZoom(normalizeZoom(widget.zoom));
		this.updatePosition(rect);
		this._actor.visible = true;
		raiseActor(this._actor);
	};

	hide() {
		this._endSliderDrag(false);
		this._widget = null;
		if (this._actor) {
			this._actor.visible = false;
		};
	};

	updatePosition(rect) {
		if (!this._actor || !rect) return;
		const monitor = Main.layoutManager.primaryMonitor ?? {width: 1920, height: 1080};
		const minX = 8;
		const maxX = Math.max(minX, monitor.width - BAR_WIDTH - 8);
		const x = Math.max(minX, Math.min(maxX, rect.x + Math.round((rect.width - BAR_WIDTH) / 2)));

		const minY = (Main.panel?.height ?? 0) + 4;
		const belowY = rect.y + rect.height + POPOVER_GAP;
		const maxBottom = monitor.height - BAR_HEIGHT - 8;
		const y = belowY <= maxBottom
			? belowY
			: Math.max(minY, rect.y - BAR_HEIGHT - POPOVER_GAP);

		this._actor.set_position(x, y);
	};

	_setVisualZoom(zoom) {
		this._currentZoom = normalizeZoom(zoom);
		const fraction = (this._currentZoom - MIN_ZOOM) / Math.max(1, MAX_ZOOM - MIN_ZOOM);
		const usable = Math.max(1, TRACK_WIDTH - THUMB_SIZE);
		const thumbX = Math.round(fraction * usable);
		const fillW = Math.min(TRACK_WIDTH, thumbX + Math.round(THUMB_SIZE / 2));
		const accent = this._getAccentColor?.() ?? '#3584e4';

		this._trackFill.set_size(Math.max(4, fillW), TRACK_BAR_HEIGHT);
		this._trackFill.set_style(`background-color: ${accent};`);
		this._thumb.set_position(thumbX, Math.round((TRACK_AREA_HEIGHT - THUMB_SIZE) / 2));
		this._valueLabel.text = `${this._currentZoom}%`;
		this._minusButton.opacity = this._currentZoom <= MIN_ZOOM ? 115 : 255;
		this._plusButton.opacity = this._currentZoom >= MAX_ZOOM ? 115 : 255;
	};

	_bindStepButton(button, delta) {
		button.connectObject(
			'captured-event', (_actor, event) => {
				if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== 1) {
					return Clutter.EVENT_PROPAGATE;
				};
				this._stepZoom(delta);
				return Clutter.EVENT_STOP;
			},
			'key-press-event', (_actor, event) => {
				const symbol = event.get_key_symbol();
				if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(symbol)) {
					this._stepZoom(delta);
					return Clutter.EVENT_STOP;
				};
				return Clutter.EVENT_PROPAGATE;
			},
			button);
	};

	_stepZoom(delta) {
		if (!this._widget) return;
		const snappedBase = Math.round(this._currentZoom / ZOOM_STEP) * ZOOM_STEP;
		const candidate = normalizeZoom(
			delta > 0 && snappedBase <= this._currentZoom
				? snappedBase + delta
				: delta < 0 && snappedBase >= this._currentZoom
					? snappedBase + delta
					: this._currentZoom + delta
		);
		if (candidate === this._currentZoom) return;
		this._setVisualZoom(candidate);
		this._onCommit?.(this._widget.id, candidate);
	};

	_zoomFromStageX(stageX) {
		const [tx] = this._trackHit.get_transformed_position();
		const [tw] = this._trackHit.get_transformed_size();
		const usable = Math.max(1, tw - THUMB_SIZE);
		const local = stageX - tx - THUMB_SIZE / 2;
		const ratio = Math.max(0, Math.min(1, local / usable));
		return normalizeZoom(MIN_ZOOM + ratio * (MAX_ZOOM - MIN_ZOOM));
	};

	_beginSliderDrag(event) {
		this._endSliderDrag(false);
		this._dragging = true;
		const [stageX] = event.get_coords();
		const initial = this._zoomFromStageX(stageX);
		this._setVisualZoom(initial);
		this._onPreview?.(this._widget.id, initial);

		global.stage.connectObject('captured-event', (_stage, capturedEvent) => {
			if (!this._dragging || !this._widget) {
				return Clutter.EVENT_PROPAGATE;
			};

			const type = capturedEvent.type();
			if (type === Clutter.EventType.MOTION || type === Clutter.EventType.MOTION_NOTIFY) {
				const [mx] = capturedEvent.get_coords();
				const next = this._zoomFromStageX(mx);
				if (next !== this._currentZoom) {
					this._setVisualZoom(next);
					this._onPreview?.(this._widget.id, next);
				};
				return Clutter.EVENT_STOP;
			};

			if (type === Clutter.EventType.BUTTON_RELEASE) {
				const [rx] = capturedEvent.get_coords();
				const finalZoom = this._zoomFromStageX(rx);
				this._setVisualZoom(finalZoom);
				this._endSliderDrag(true);
				return Clutter.EVENT_STOP;
			};

			if (type === Clutter.EventType.KEY_PRESS && capturedEvent.get_key_symbol() === Clutter.KEY_Escape) {
				this._endSliderDrag(true);
				return Clutter.EVENT_STOP;
			};

			return Clutter.EVENT_PROPAGATE;
		}, this._sliderOwner);
	};

	_endSliderDrag(commit) {
		global.stage.disconnectObject(this._sliderOwner);
		const wasDragging = this._dragging;
		this._dragging = false;
		if (commit && wasDragging && this._widget) {
			this._onCommit?.(this._widget.id, this._currentZoom);
		};
	};

	destroy() {
		this._endSliderDrag(false);
		this._actor?.destroy();
		this._actor = null;
		this._minusButton = null;
		this._plusButton = null;
		this._trackHit = null;
		this._trackBg = null;
		this._trackFill = null;
		this._thumb = null;
		this._valueLabel = null;
		this._widget = null;
		this._layer = null;
		this._getAccentColor = null;
		this._onPreview = null;
		this._onCommit = null;
	};
};
