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
	SUPPORTED_RATIOS,
	ZOOM_STEP,
	clampZoom,
	normalizeFonts,
	normalizeRatio,
} from '../utils/widgetSize.js';

const BAR_WIDTH = 316;
const SLIDER_LABEL_WIDTH = 52;
const SLIDER_TRACK_WIDTH = 128;
const TRACK_AREA_HEIGHT = 26;
const TRACK_BAR_HEIGHT = 4;
const THUMB_SIZE = 14;
const FIXED_TOP_MARGIN = 12;

function contrastingTextColor(cssColor) {
	const {r, g, b} = parseCssColor(cssColor);
	return (0.299 * r + 0.587 * g + 0.114 * b) > 0.62 ? '#1e1e1e' : '#ffffff';
};

export class DesktopZoomControl {
	constructor(layer, {getAccentColor, onPreview, onCommit, onCommitFonts, onCommitRatio}) {
		this._layer = layer;
		this._getAccentColor = getAccentColor;
		this._onPreview = onPreview;
		this._onCommit = onCommit;
		this._onCommitFonts = onCommitFonts;
		this._onCommitRatio = onCommitRatio;
		this._widget = null;
		this._activeTab = 'ratio';
		this._ratio = normalizeRatio(null);
		this._ratioButtons = new Map();
		this._fonts = normalizeFonts(null);
		this._accent = '#3584e4';
		this._styleCache = new WeakMap();
		this._lastPosX = null;
		this._lastPosY = null;
		this._sliderOwner = {};
		this._activeSlider = null;

		this._buildActor();
	};

	_applyStyle(actor, style) {
		if (!actor || !this._styleCache) return;
		if (this._styleCache.has(actor) && this._styleCache.get(actor) === style) return;
		this._styleCache.set(actor, style);
		actor.set_style(style);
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
		buttonStep = step,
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
			setValue: (nextValue, accent = null) => {
				const normalized = normalize(nextValue);
				const resolvedAccent = accent ?? this._accent ?? '#3584e4';
				const valueChanged = normalized !== ctrl.value || valueLabel.text !== `${Math.round(normalized)}${unit}`;
				ctrl.value = normalized;
				if (valueChanged) {
					const fraction = (ctrl.value - min) / Math.max(1, max - min);
					const usable = Math.max(1, trackWidth - THUMB_SIZE);
					const thumbX = Math.round(fraction * usable);
					const fillW = Math.min(trackWidth, thumbX + Math.round(THUMB_SIZE / 2));

					trackFill.set_size(Math.max(4, fillW), TRACK_BAR_HEIGHT);
					thumb.set_position(thumbX, Math.round((TRACK_AREA_HEIGHT - THUMB_SIZE) / 2));
					valueLabel.text = `${Math.round(ctrl.value)}${unit}`;
					const nextMinusOpacity = ctrl.value <= min ? 115 : 255;
					const nextPlusOpacity = ctrl.value >= max ? 115 : 255;
					if (minusButton.opacity !== nextMinusOpacity) minusButton.opacity = nextMinusOpacity;
					if (plusButton.opacity !== nextPlusOpacity) plusButton.opacity = nextPlusOpacity;
				};
				this._applyStyle(trackFill, `background-color: ${resolvedAccent};`);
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
			const snappedBase = Math.round(ctrl.value / buttonStep) * buttonStep;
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

		this._bindAction(minusButton, () => stepBy(-buttonStep));
		this._bindAction(plusButton, () => stepBy(buttonStep));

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
		this._ratioTabButton = new St.Button({
			style_class: 'button widget-edit-tab-button',
			label: _('Ratio'),
			reactive: true,
			can_focus: true,
			track_hover: true,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: _('Aspect ratio widget mode'),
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
		this._bindAction(this._ratioTabButton, () => this._setMode('ratio'));
		this._bindAction(this._resizeTabButton, () => this._setMode('resize'));
		this._bindAction(this._fontTabButton, () => this._setMode('font'));
		tabBar.add_child(this._ratioTabButton);
		tabBar.add_child(this._resizeTabButton);
		tabBar.add_child(this._fontTabButton);
		this._actor.add_child(tabBar);

		this._ratioPanel = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget-edit-ratio-panel',
		});
		const ratioRow = new St.BoxLayout({
			...HORIZONTAL,
			style_class: 'widget-edit-ratio-row',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		for (const ratio of SUPPORTED_RATIOS) {
			const button = new St.Button({
				style_class: 'button widget-edit-ratio-button',
				label: ratio,
				reactive: true,
				can_focus: true,
				track_hover: true,
				x_expand: true,
				y_align: Clutter.ActorAlign.CENTER,
				accessible_name: _('Set widget ratio to %s').replace('%s', ratio),
			});
			this._bindAction(button, () => this._selectRatio(ratio));
			ratioRow.add_child(button);
			this._ratioButtons.set(ratio, button);
		};
		this._ratioPanel.add_child(ratioRow);
		this._actor.add_child(this._ratioPanel);

		this._resizePanel = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget-edit-resize-panel',
			visible: false,
		});
		this._zoomSlider = this._createSliderControl({
			label: _('Size'),
			labelWidth: SLIDER_LABEL_WIDTH,
			min: MIN_ZOOM,
			max: MAX_ZOOM,
			step: 1,
			buttonStep: ZOOM_STEP,
			unit: '%',
			trackWidth: SLIDER_TRACK_WIDTH,
			initialValue: DEFAULT_ZOOM,
			decreaseName: _('Decrease widget zoom'),
			increaseName: _('Increase widget zoom'),
			onPreview: val => this._onPreview?.(this._widget.id, clampZoom(val)),
			onCommit: val => this._onCommit?.(this._widget.id, clampZoom(val)),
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

	_syncModeTabs(accent = this._accent) {
		const resolvedAccent = accent ?? '#3584e4';
		const activeStyle = `background-color: ${resolvedAccent}; color: ${contrastingTextColor(resolvedAccent)};`;
		const tabs = [
			['ratio', this._ratioTabButton, this._ratioPanel],
			['resize', this._resizeTabButton, this._resizePanel],
			['font', this._fontTabButton, this._fontsPanel],
		];
		for (const [mode, button, panel] of tabs) {
			const active = this._activeTab === mode;
			this._applyStyle(button, active ? activeStyle : null);
			if (panel && panel.visible !== active) {
				panel.visible = active;
			};
		};
	};

	_syncRatioButtons(accent = this._accent) {
		if (!this._ratioButtons) return;
		const resolvedAccent = accent ?? '#3584e4';
		const activeStyle = `background-color: ${resolvedAccent}; border-color: ${resolvedAccent}; color: ${contrastingTextColor(resolvedAccent)};`;
		for (const [ratio, button] of this._ratioButtons) {
			this._applyStyle(button, ratio === this._ratio ? activeStyle : null);
		};
	};

	_selectRatio(ratio) {
		if (!this._widget) return;
		const next = normalizeRatio(ratio, this._ratio);
		if (next === this._ratio) return;
		this._ratio = next;
		this._syncRatioButtons();
		this._onCommitRatio?.(this._widget.id, next);
	};

	_setMode(mode) {
		if (!this._widget) return;
		const next = ['ratio', 'resize', 'font'].includes(mode) ? mode : 'ratio';
		if (next === this._activeTab) return;
		this._endSliderDrag(false);
		this._activeTab = next;
		this._syncModeTabs();
		this.updatePosition();
		raiseActor(this._actor);
	};

	_resetFonts() {
		if (!this._widget) return;
		const defaults = normalizeFonts(null);
		this._fonts = defaults;
		this._titleSlider.setValue(defaults.title, this._accent);
		this._subtitleSlider.setValue(defaults.subtitle, this._accent);
		this._bodySlider.setValue(defaults.body, this._accent);
		this._onCommitFonts?.(this._widget.id, defaults);
	};

	showFor(widget) {
		if (!this._actor || !widget) return;
		this._widget = widget;
		this._accent = this._getAccentColor?.() ?? '#3584e4';
		this._ratio = normalizeRatio(widget.size, '1:1');
		this._fonts = normalizeFonts(widget.fonts);
		this._syncRatioButtons(this._accent);
		this._zoomSlider.setValue(clampZoom(widget.zoom), this._accent);
		this._titleSlider.setValue(this._fonts.title, this._accent);
		this._subtitleSlider.setValue(this._fonts.subtitle, this._accent);
		this._bodySlider.setValue(this._fonts.body, this._accent);
		this._syncModeTabs(this._accent);
		if (!this._actor.visible) {
			this._actor.visible = true;
		};
		this.updatePosition();
		raiseActor(this._actor);
	};

	hide() {
		this._endSliderDrag(false);
		this._widget = null;
		this._activeTab = 'ratio';
		this._syncModeTabs();
		if (this._actor) {
			this._actor.visible = false;
		};
	};

	updatePosition() {
		if (!this._actor) return;
		const primaryIndex = Main.layoutManager.primaryIndex ?? -1;
		const monitor = Main.layoutManager.primaryMonitor ?? {x: 0, y: 0, width: 1920, height: 1080};
		const workArea = primaryIndex >= 0 && Main.layoutManager.primaryMonitor
			? Main.layoutManager.getWorkAreaForMonitor?.(primaryIndex) ?? null
			: null;

		const monX = monitor.x ?? 0;
		const monY = monitor.y ?? 0;
		const areaX = workArea ? workArea.x - monX : 0;
		const areaY = workArea ? workArea.y - monY : (Main.panel?.height ?? 0);
		const areaWidth = workArea?.width ?? monitor.width ?? 1920;
		const areaHeight = workArea?.height ?? Math.max(200, (monitor.height ?? 1080) - areaY);

		const minX = areaX + 8;
		const maxX = Math.max(minX, areaX + areaWidth - BAR_WIDTH - 8);
		const x = Math.max(minX, Math.min(maxX, areaX + Math.round((areaWidth - BAR_WIDTH) / 2)));

		const minY = Math.max((Main.panel?.height ?? 0) + 4, areaY + FIXED_TOP_MARGIN);
		let y = minY;
		if (areaHeight < 260) {
			const [, prefHeight] = this._actor.get_preferred_height(BAR_WIDTH);
			const barHeight = Math.max(40, Math.round(prefHeight || (this._activeTab === 'font' ? 168 : 88)));
			const maxBottom = Math.max(minY, areaY + areaHeight - barHeight - 8);
			y = Math.min(minY, maxBottom);
		};

		if (this._lastPosX !== x || this._lastPosY !== y) {
			this._lastPosX = x;
			this._lastPosY = y;
			this._actor.set_position(x, y);
		};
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
		this._ratioPanel = null;
		this._resizePanel = null;
		this._fontsPanel = null;
		this._ratioTabButton = null;
		this._resizeTabButton = null;
		this._fontTabButton = null;
		this._ratioButtons?.clear();
		this._ratioButtons = null;
		this._styleCache = null;
		this._resetFontsButton = null;
		this._widget = null;
		this._layer = null;
		this._getAccentColor = null;
		this._onPreview = null;
		this._onCommit = null;
		this._onCommitFonts = null;
		this._onCommitRatio = null;
	};
};
