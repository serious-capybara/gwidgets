import Clutter from 'gi://Clutter';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {HORIZONTAL, VERTICAL} from '../compatibility.js';
import {parseCssColor} from '../utils/colors.js';
import {raiseActor} from './surface.js';
import {
	DEFAULT_FONT_BODY,
	DEFAULT_FONT_SUBTITLE,
	DEFAULT_FONT_TITLE,
	DEFAULT_ZOOM,
	FONT_RANGES,
	MAX_ZOOM,
	MIN_ZOOM,
	ZOOM_STEP,
	normalizeFonts,
	normalizeZoom,
} from '../utils/widgetSize.js';

const BAR_WIDTH = 316;
const SLIDER_LABEL_WIDTH = 52;
const SLIDER_TRACK_WIDTH = 128;
const TRACK_AREA_HEIGHT = 26;
const TRACK_BAR_HEIGHT = 4;
const THUMB_SIZE = 14;
const POPOVER_GAP = 10;

function contrastingTextColor(cssColor) {
	const {r, g, b} = parseCssColor(cssColor);
	return (0.299 * r + 0.587 * g + 0.114 * b) > 0.62 ? '#1e1e1e' : '#ffffff';
};

export class DesktopZoomControl {
	constructor(layer, {getAccentColor, onPreview, onCommit, onCommitFonts}) {
		this._layer = layer;
		this._getAccentColor = getAccentColor;
		this._onPreview = onPreview;
		this._onCommit = onCommit;
		this._onCommitFonts = onCommitFonts;
		this._widget = null;
		this._lastRect = null;
		this._activeTab = 'resize';
		this._fonts = normalizeFonts(null);
		this._sliderOwner = {};
		this._activeSlider = null;

		this._buildActor();
	};

	_bindAction(actor, callback) {
		actor.connectObject(
			'captured-event', (_src, event) => {
				if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== 1) {
					return Clutter.EVENT_PROPAGATE;
				};
				callback();
				return Clutter.EVENT_STOP;
			},
			'key-press-event', (_src, event) => {
				const symbol = event.get_key_symbol();
				if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(symbol)) {
					callback();
					return Clutter.EVENT_STOP;
				};
				return Clutter.EVENT_PROPAGATE;
			},
			actor);
	};

	_createSliderControl({
		label = null,
		labelWidth = 48,
		min,
		max,
		step,
		unit,
		trackWidth,
		initialValue,
		decreaseName,
		increaseName,
		onPreview,
		onCommit,
	}) {
		const row = new St.BoxLayout({
			...HORIZONTAL,
			style_class: 'widget-zoom-row',
			y_align: Clutter.ActorAlign.CENTER,
		});

		if (label !== null) {
			row.add_child(new St.Label({
				style_class: 'widget-edit-font-label',
				text: label,
				width: labelWidth,
				y_align: Clutter.ActorAlign.CENTER,
			}));
		};

		const minusButton = new St.Button({
			style_class: 'button widget-zoom-button',
			width: 26,
			height: 26,
			reactive: true,
			can_focus: true,
			track_hover: true,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: decreaseName,
			child: new St.Icon({icon_name: 'list-remove-symbolic', icon_size: 13}),
		});
		row.add_child(minusButton);

		const trackHit = new St.Widget({
			layout_manager: new Clutter.FixedLayout(),
			width: trackWidth,
			height: TRACK_AREA_HEIGHT,
			reactive: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		const trackBg = new St.Widget({
			style_class: 'widget-zoom-track-bg',
			width: trackWidth,
			height: TRACK_BAR_HEIGHT,
			x: 0,
			y: Math.round((TRACK_AREA_HEIGHT - TRACK_BAR_HEIGHT) / 2),
		});
		const trackFill = new St.Widget({
			style_class: 'widget-zoom-track-fill',
			width: 4,
			height: TRACK_BAR_HEIGHT,
			x: 0,
			y: Math.round((TRACK_AREA_HEIGHT - TRACK_BAR_HEIGHT) / 2),
		});
		const thumb = new St.Widget({
			style_class: 'widget-zoom-thumb',
			width: THUMB_SIZE,
			height: THUMB_SIZE,
			x: 0,
			y: Math.round((TRACK_AREA_HEIGHT - THUMB_SIZE) / 2),
		});
		trackHit.add_child(trackBg);
		trackHit.add_child(trackFill);
		trackHit.add_child(thumb);
		row.add_child(trackHit);

		const plusButton = new St.Button({
			style_class: 'button widget-zoom-button',
			width: 26,
			height: 26,
			reactive: true,
			can_focus: true,
			track_hover: true,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: increaseName,
			child: new St.Icon({icon_name: 'list-add-symbolic', icon_size: 13}),
		});
		row.add_child(plusButton);

		const valueLabel = new St.Label({
			style_class: 'widget-zoom-value',
			text: `${initialValue}${unit}`,
			x_align: Clutter.ActorAlign.END,
			y_align: Clutter.ActorAlign.CENTER,
		});
		row.add_child(valueLabel);

		const normalize = v => {
			const snapped = Math.round(v / step) * step;
			return Math.max(min, Math.min(max, snapped));
		};

		const ctrl = {
			row,
			value: normalize(initialValue),
			setValue: nextValue => {
				ctrl.value = normalize(nextValue);
				const fraction = (ctrl.value - min) / Math.max(1, max - min);
				const usable = Math.max(1, trackWidth - THUMB_SIZE);
				const thumbX = Math.round(fraction * usable);
				const fillW = Math.min(trackWidth, thumbX + Math.round(THUMB_SIZE / 2));
				const accent = this._getAccentColor?.() ?? '#3584e4';

				trackFill.set_size(Math.max(4, fillW), TRACK_BAR_HEIGHT);
				trackFill.set_style(`background-color: ${accent};`);
				thumb.set_position(thumbX, Math.round((TRACK_AREA_HEIGHT - THUMB_SIZE) / 2));
				valueLabel.text = `${ctrl.value}${unit}`;
				minusButton.opacity = ctrl.value <= min ? 115 : 255;
				plusButton.opacity = ctrl.value >= max ? 115 : 255;
			},
			valueFromStageX: stageX => {
				const [tx] = trackHit.get_transformed_position();
				const [tw] = trackHit.get_transformed_size();
				const usable = Math.max(1, tw - THUMB_SIZE);
				const local = stageX - tx - THUMB_SIZE / 2;
				const ratio = Math.max(0, Math.min(1, local / usable));
				return normalize(min + ratio * (max - min));
			},
			onPreview,
			onCommit,
		};

		const stepBy = delta => {
			if (!this._widget) return;
			const snappedBase = Math.round(ctrl.value / step) * step;
			const candidate = normalize(
				delta > 0 && snappedBase <= ctrl.value
					? snappedBase + delta
					: delta < 0 && snappedBase >= ctrl.value
						? snappedBase + delta
						: ctrl.value + delta
			);
			if (candidate === ctrl.value) return;
			ctrl.setValue(candidate);
			onCommit?.(candidate);
		};

		this._bindAction(minusButton, () => stepBy(-step));
		this._bindAction(plusButton, () => stepBy(step));

		trackHit.connectObject('captured-event', (_src, event) => {
			if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== 1 || !this._widget) {
				return Clutter.EVENT_PROPAGATE;
			};
			this._beginSliderDrag(ctrl, event);
			return Clutter.EVENT_STOP;
		}, trackHit);

		return ctrl;
	};

	_buildActor() {
		this._actor = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget-zoom-popover',
			width: BAR_WIDTH,
			reactive: true,
			visible: false,
		});

		const tabBar = new St.BoxLayout({
			...HORIZONTAL,
			style_class: 'widget-edit-mode-tabs',
			x_expand: true,
		});
		this._resizeTabButton = new St.Button({
			style_class: 'button widget-edit-tab-button',
			label: _('Resize'),
			reactive: true,
			can_focus: true,
			track_hover: true,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: _('Resize widget mode'),
		});
		this._fontTabButton = new St.Button({
			style_class: 'button widget-edit-tab-button',
			label: _('Font'),
			reactive: true,
			can_focus: true,
			track_hover: true,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: _('Font size widget mode'),
		});
		this._bindAction(this._resizeTabButton, () => this._setMode('resize'));
		this._bindAction(this._fontTabButton, () => this._setMode('font'));
		tabBar.add_child(this._resizeTabButton);
		tabBar.add_child(this._fontTabButton);
		this._actor.add_child(tabBar);

		this._resizePanel = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget-edit-resize-panel',
		});
		this._zoomSlider = this._createSliderControl({
			label: _('Size'),
			labelWidth: SLIDER_LABEL_WIDTH,
			min: MIN_ZOOM,
			max: MAX_ZOOM,
			step: ZOOM_STEP,
			unit: '%',
			trackWidth: SLIDER_TRACK_WIDTH,
			initialValue: DEFAULT_ZOOM,
			decreaseName: _('Decrease widget zoom'),
			increaseName: _('Increase widget zoom'),
			onPreview: val => this._onPreview?.(this._widget.id, normalizeZoom(val)),
			onCommit: val => this._onCommit?.(this._widget.id, normalizeZoom(val)),
		});
		this._resizePanel.add_child(this._zoomSlider.row);
		this._actor.add_child(this._resizePanel);

		this._fontsPanel = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget-edit-fonts-panel',
			visible: false,
		});

		const fontsHeader = new St.BoxLayout({
			...HORIZONTAL,
			style_class: 'widget-edit-fonts-header',
			y_align: Clutter.ActorAlign.CENTER,
		});
		fontsHeader.add_child(new St.Label({
			style_class: 'widget-edit-fonts-heading',
			text: _('Typography (40% base)'),
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		this._resetFontsButton = new St.Button({
			style_class: 'button widget-edit-font-reset',
			label: _('Reset'),
			reactive: true,
			can_focus: true,
			track_hover: true,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: _('Reset widget font sizes'),
		});
		this._bindAction(this._resetFontsButton, () => this._resetFonts());
		fontsHeader.add_child(this._resetFontsButton);
		this._fontsPanel.add_child(fontsHeader);

		const commitFont = (key, value) => {
			if (!this._widget) return;
			this._fonts = normalizeFonts({...this._fonts, [key]: value});
			this._onCommitFonts?.(this._widget.id, this._fonts);
		};

		this._titleSlider = this._createSliderControl({
			label: _('Title'),
			labelWidth: SLIDER_LABEL_WIDTH,
			min: FONT_RANGES.title.min,
			max: FONT_RANGES.title.max,
			step: 1,
			unit: 'px',
			trackWidth: SLIDER_TRACK_WIDTH,
			initialValue: DEFAULT_FONT_TITLE,
			decreaseName: _('Decrease title font size'),
			increaseName: _('Increase title font size'),
			onCommit: val => commitFont('title', val),
		});
		this._subtitleSlider = this._createSliderControl({
			label: _('Subtitle'),
			labelWidth: SLIDER_LABEL_WIDTH,
			min: FONT_RANGES.subtitle.min,
			max: FONT_RANGES.subtitle.max,
			step: 1,
			unit: 'px',
			trackWidth: SLIDER_TRACK_WIDTH,
			initialValue: DEFAULT_FONT_SUBTITLE,
			decreaseName: _('Decrease subtitle font size'),
			increaseName: _('Increase subtitle font size'),
			onCommit: val => commitFont('subtitle', val),
		});
		this._bodySlider = this._createSliderControl({
			label: _('Body'),
			labelWidth: SLIDER_LABEL_WIDTH,
			min: FONT_RANGES.body.min,
			max: FONT_RANGES.body.max,
			step: 1,
			unit: 'px',
			trackWidth: SLIDER_TRACK_WIDTH,
			initialValue: DEFAULT_FONT_BODY,
			decreaseName: _('Decrease body font size'),
			increaseName: _('Increase body font size'),
			onCommit: val => commitFont('body', val),
		});

		this._fontsPanel.add_child(this._titleSlider.row);
		this._fontsPanel.add_child(this._subtitleSlider.row);
		this._fontsPanel.add_child(this._bodySlider.row);
		this._actor.add_child(this._fontsPanel);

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
		return this._activeSlider === this._zoomSlider;
	};

	containsStagePoint(stageX, stageY) {
		if (!this._actor || !this._actor.visible) return false;
		const [x, y] = this._actor.get_transformed_position();
		const [width, height] = this._actor.get_transformed_size();
		return stageX >= x && stageX <= x + width && stageY >= y && stageY <= y + height;
	};

	_syncModeTabs() {
		const accent = this._getAccentColor?.() ?? '#3584e4';
		const activeStyle = `background-color: ${accent}; color: ${contrastingTextColor(accent)};`;
		const isFont = this._activeTab === 'font';
		if (this._resizeTabButton) {
			this._resizeTabButton.set_style(isFont ? null : activeStyle);
		};
		if (this._fontTabButton) {
			this._fontTabButton.set_style(isFont ? activeStyle : null);
		};
		if (this._resizePanel) {
			this._resizePanel.visible = !isFont;
		};
		if (this._fontsPanel) {
			this._fontsPanel.visible = isFont;
		};
	};

	_setMode(mode) {
		if (!this._widget) return;
		const next = mode === 'font' ? 'font' : 'resize';
		if (next === this._activeTab) return;
		this._endSliderDrag(false);
		this._activeTab = next;
		this._syncModeTabs();
		this.updatePosition(this._lastRect);
		raiseActor(this._actor);
	};

	_resetFonts() {
		if (!this._widget) return;
		const defaults = normalizeFonts(null);
		this._fonts = defaults;
		this._titleSlider.setValue(defaults.title);
		this._subtitleSlider.setValue(defaults.subtitle);
		this._bodySlider.setValue(defaults.body);
		this._onCommitFonts?.(this._widget.id, defaults);
	};

	showFor(widget, rect) {
		if (!this._actor || !widget) return;
		this._widget = widget;
		this._lastRect = rect;
		this._fonts = normalizeFonts(widget.fonts);
		this._zoomSlider.setValue(normalizeZoom(widget.zoom));
		this._titleSlider.setValue(this._fonts.title);
		this._subtitleSlider.setValue(this._fonts.subtitle);
		this._bodySlider.setValue(this._fonts.body);
		this._syncModeTabs();
		this._actor.visible = true;
		this.updatePosition(rect);
		raiseActor(this._actor);
	};

	hide() {
		this._endSliderDrag(false);
		this._widget = null;
		this._lastRect = null;
		this._activeTab = 'resize';
		this._syncModeTabs();
		if (this._actor) {
			this._actor.visible = false;
		};
	};

	updatePosition(rect) {
		if (!this._actor || !rect) return;
		this._lastRect = rect;
		const monitor = Main.layoutManager.primaryMonitor ?? {width: 1920, height: 1080};
		const [, prefHeight] = this._actor.get_preferred_height(BAR_WIDTH);
		const barHeight = Math.max(40, Math.round(prefHeight || (this._activeTab === 'font' ? 168 : 88)));
		const minX = 8;
		const maxX = Math.max(minX, monitor.width - BAR_WIDTH - 8);
		const x = Math.max(minX, Math.min(maxX, rect.x + Math.round((rect.width - BAR_WIDTH) / 2)));

		const minY = (Main.panel?.height ?? 0) + 4;
		const belowY = rect.y + rect.height + POPOVER_GAP;
		const maxBottom = monitor.height - barHeight - 8;
		const y = belowY <= maxBottom
			? belowY
			: Math.max(minY, Math.min(maxBottom, rect.y - barHeight - POPOVER_GAP));

		this._actor.set_position(x, y);
	};

	_beginSliderDrag(ctrl, event) {
		this._endSliderDrag(false);
		this._activeSlider = ctrl;
		const [stageX] = event.get_coords();
		const initial = ctrl.valueFromStageX(stageX);
		ctrl.setValue(initial);
		ctrl.onPreview?.(initial);

		global.stage.connectObject('captured-event', (_stage, capturedEvent) => {
			if (this._activeSlider !== ctrl || !this._widget) {
				return Clutter.EVENT_PROPAGATE;
			};

			const type = capturedEvent.type();
			if (type === Clutter.EventType.MOTION || type === Clutter.EventType.MOTION_NOTIFY) {
				const [mx] = capturedEvent.get_coords();
				const next = ctrl.valueFromStageX(mx);
				if (next !== ctrl.value) {
					ctrl.setValue(next);
					ctrl.onPreview?.(next);
				};
				return Clutter.EVENT_STOP;
			};

			if (type === Clutter.EventType.BUTTON_RELEASE) {
				const [rx] = capturedEvent.get_coords();
				const finalValue = ctrl.valueFromStageX(rx);
				ctrl.setValue(finalValue);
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
		const slider = this._activeSlider;
		this._activeSlider = null;
		if (commit && slider && this._widget) {
			slider.onCommit?.(slider.value);
		};
	};

	destroy() {
		this._endSliderDrag(false);
		this._actor?.destroy();
		this._actor = null;
		this._zoomSlider = null;
		this._titleSlider = null;
		this._subtitleSlider = null;
		this._bodySlider = null;
		this._resizePanel = null;
		this._fontsPanel = null;
		this._resizeTabButton = null;
		this._fontTabButton = null;
		this._resetFontsButton = null;
		this._widget = null;
		this._lastRect = null;
		this._layer = null;
		this._getAccentColor = null;
		this._onPreview = null;
		this._onCommit = null;
		this._onCommitFonts = null;
	};
};
