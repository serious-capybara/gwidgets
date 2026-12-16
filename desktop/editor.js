import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
	clamp,
	rectForWidget,
	rectsOverlap,
} from './layout.js';
import {raiseActor} from './surface.js';
import {ease} from '../utils/animation.js';
import {effectiveBorderRadius} from '../utils/widgetSize.js';
import {DesktopZoomControl} from './zoomControl.js';

const REMOVE_BUTTON_SIZE = 32;
const REMOVE_BUTTON_INSET = 12;
const DRAG_THRESHOLD = 6;

export class DesktopEditor {
	constructor(renderer, layout, theme, onRemove, onResize = null, onFontChange = null, onRatioChange = null) {
		this._renderer = renderer;
		this._layout = layout;
		this._theme = theme;
		this._onRemove = onRemove;
		this._onResize = onResize;
		this._onFontChange = onFontChange;
		this._onRatioChange = onRatioChange;
		this._controls = new Set();
		this._selectedWidgetId = null;
		this._zoomControl = null;
		this._previewTheme = null;
		this._dragOwner = {};
		this._dismissOwner = {};
	};

	get selectedWidgetId() {
		return this._selectedWidgetId;
	};

	destroy() {
		this.clearViews(false);
		this._renderer = null;
		this._layout = null;
		this._theme = null;
		this._onRemove = null;
		this._onResize = null;
		this._onFontChange = null;
		this._onRatioChange = null;
	};

	clearViews(preserveSelection = false) {
		this.cancelDrag();
		for (const view of this._renderer.views.values()) view.actor.disconnectObject(this);
		for (const actor of this._controls) actor.destroy();
		this._controls.clear();
		this._zoomControl?.destroy();
		this._zoomControl = null;
		this._previewTheme = null;
		if (!preserveSelection) {
			this._selectedWidgetId = null;
			this._disconnectOutsideClick();
		};
	};

	removeViewControls(view) {
		if (!view) return;
		view.actor.disconnectObject(this);
		if (view.editBorder) {
			this._controls.delete(view.editBorder);
			view.editBorder.destroy();
			view.editBorder = null;
		};
		if (view.removeButton) {
			this._controls.delete(view.removeButton);
			view.removeButton.destroy();
			view.removeButton = null;
		};
	};

	_removeButtonPosition(rect) {
		return {
			x: rect.x + rect.width - REMOVE_BUTTON_SIZE - REMOVE_BUTTON_INSET,
			y: rect.y + REMOVE_BUTTON_INSET,
		};
	};

	syncControls(widget, animate = false, overrideRect = null) {
		const view = this._renderer.views.get(widget.id);

		if (!view || !view.editBorder) return;

		const overlay = overrideRect ?? rectForWidget(widget, this._layout.edgeMargin);
		const button = this._removeButtonPosition(overlay);

		if (animate) {
			ease(view.editBorder, {
				x: overlay.x,
				y: overlay.y,
				width: overlay.width,
				height: overlay.height,
				duration: 130,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});

			ease(view.removeButton, {
				x: button.x,
				y: button.y,
				duration: 130,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
		} else {
			view.editBorder.set_position(overlay.x, overlay.y);
			view.editBorder.set_size(overlay.width, overlay.height);
			view.removeButton.set_position(button.x, button.y);
		};

		raiseActor(view.editBorder);
		raiseActor(view.removeButton);
	};

	raiseOverlays() {
		for (const view of this._renderer.views.values()) {
			if (view.editBorder) raiseActor(view.editBorder);
			if (view.removeButton) raiseActor(view.removeButton);
		};
		if (this._zoomControl?.visible) {
			raiseActor(this._zoomControl.actor);
		};
	};

	addControls(view) {
		const theme = this._theme.current();
		const editBorder = new St.Widget({
			style_class: 'widget-edit-border',
			reactive: false,
		});

		this._controls.add(editBorder);
		this._renderer.layer.add_child(editBorder);
		const removeButton = new St.Button({
			style_class: 'button widget-action-button widget-remove-button',
			child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 16}),
			width: REMOVE_BUTTON_SIZE,
			height: REMOVE_BUTTON_SIZE,
			reactive: true,
			can_focus: true,
			track_hover: true,
			accessible_name: 'Remove widget',
		});

		this._controls.add(removeButton);
		this._renderer.layer.add_child(removeButton);

		removeButton.connectObject('clicked', () => {
			if (this._selectedWidgetId === view.widget.id) {
				this.clearSelection();
			};
			this._onRemove(view.widget.id);
		}, this);

		view.editBorder = editBorder;
		view.removeButton = removeButton;
		this._updateBorderColor(view, false, theme);
		this.syncControls(view.widget);
	};

	selectWidget(widgetId) {
		if (!this._renderer?.editMode || !widgetId) {
			this.clearSelection();
			return;
		};

		const view = this._renderer.views.get(widgetId);
		if (!view || !this._renderer.layer) {
			this.clearSelection();
			return;
		};

		this._selectedWidgetId = widgetId;
		this._previewTheme = this._theme.current();
		if (!this._zoomControl) {
			this._zoomControl = new DesktopZoomControl(this._renderer.layer, {
				getAccentColor: () => (this._previewTheme ?? this._theme?.current())?.accent ?? '#3584e4',
				onPreview: (id, zoom) => this._previewWidgetZoom(id, zoom),
				onCommit: (id, zoom) => this._commitWidgetZoom(id, zoom),
				onCommitFonts: (id, fonts) => this._commitWidgetFonts(id, fonts),
				onCommitRatio: (id, ratio) => this._commitWidgetRatio(id, ratio),
			});
		};

		this._syncSelectionBorders(this._previewTheme);
		this._zoomControl.showFor(view.widget);
		this._ensureOutsideClickListener();
	};

	updateControlPosition() {
		if (this._zoomControl?.visible) {
			this._zoomControl.updatePosition();
			raiseActor(this._zoomControl.actor);
		};
	};

	restoreSelection() {
		if (!this._renderer?.editMode || !this._selectedWidgetId) {
			this.clearSelection();
			return;
		};
		this.selectWidget(this._selectedWidgetId);
	};

	clearSelection() {
		this._selectedWidgetId = null;
		this._previewTheme = null;
		this._zoomControl?.hide();
		this._syncSelectionBorders();
		this._disconnectOutsideClick();
	};

	_previewWidgetZoom(widgetId, nextZoom) {
		const view = this._renderer?.views.get(widgetId);
		if (!view) return;
		const preview = this._layout.previewDimensionsFor(view.widget, nextZoom);
		view.actor.set_position(preview.x, preview.y);
		view.actor.set_size(preview.width, preview.height);
		this._updateBorderColor(view, this._hasOverlapRect(view.widget, preview), this._previewTheme, preview);
		this.syncControls(view.widget, false, preview);
		if (this._zoomControl?.actor) {
			raiseActor(this._zoomControl.actor);
		};
	};

	_commitWidgetZoom(widgetId, nextZoom) {
		this._selectedWidgetId = widgetId;
		this._onResize?.(widgetId, nextZoom);
	};

	_commitWidgetFonts(widgetId, nextFonts) {
		this._selectedWidgetId = widgetId;
		this._onFontChange?.(widgetId, nextFonts);
	};

	_commitWidgetRatio(widgetId, nextRatio) {
		this._selectedWidgetId = widgetId;
		this._onRatioChange?.(widgetId, nextRatio);
	};

	_actorContainsStagePoint(actor, stageX, stageY) {
		if (!actor || !actor.visible) return false;
		const [x, y] = actor.get_transformed_position();
		const [width, height] = actor.get_transformed_size();
		return stageX >= x && stageX <= x + width && stageY >= y && stageY <= y + height;
	};

	_viewAtStagePoint(stageX, stageY, source) {
		if (!this._renderer) return null;
		for (const view of this._renderer.views.values()) {
			if (source && (view.actor?.contains(source) || view.removeButton?.contains(source))) {
				return view;
			};
			if (this._actorContainsStagePoint(view.removeButton, stageX, stageY) ||
				this._actorContainsStagePoint(view.actor, stageX, stageY)) {
				return view;
			};
		};
		return null;
	};

	_ensureOutsideClickListener() {
		this._disconnectOutsideClick();
		if (!this._selectedWidgetId || !this._renderer?.editMode) return;

		global.stage.connectObject('captured-event', (_stage, event) => {
			if (!this._zoomControl?.visible || !this._renderer?.editMode) {
				return Clutter.EVENT_PROPAGATE;
			};

			if (event.type() !== Clutter.EventType.BUTTON_PRESS) {
				return Clutter.EVENT_PROPAGATE;
			};

			const [stageX, stageY] = event.get_coords();
			if (this._zoomControl.containsStagePoint(stageX, stageY)) {
				return Clutter.EVENT_PROPAGATE;
			};

			const source = event.get_source();
			if (source && this._zoomControl.actor?.contains(source)) {
				return Clutter.EVENT_PROPAGATE;
			};
			if (this._viewAtStagePoint(stageX, stageY, source)) {
				return Clutter.EVENT_PROPAGATE;
			};

			this.clearSelection();
			return Clutter.EVENT_PROPAGATE;
		}, this._dismissOwner);
	};

	_disconnectOutsideClick() {
		global.stage.disconnectObject(this._dismissOwner);
	};

	_hasOverlapRect(widget, rect) {
		const gap = this._layout.widgetGap;
		const margin = this._layout.edgeMargin;
		return this._layout.widgets.some(other =>
			other !== widget && rectsOverlap(rect, rectForWidget(other, margin), gap));
	};

	_hasOverlap(widget) {
		return this._hasOverlapRect(widget, rectForWidget(widget, this._layout.edgeMargin));
	};

	_updateBorderColor(view, overlapping = false, theme = null, rect = null) {
		if (!view?.editBorder) return;

		const resolvedTheme = theme ?? this._previewTheme ?? this._theme.current();
		const color = overlapping ? '#e01b24' : resolvedTheme.accent;
		const hasSelection = Boolean(this._selectedWidgetId);
		const isSelected = view.widget.id === this._selectedWidgetId;
		const borderWidth = overlapping || isSelected ? 3 : 2;
		const width = rect?.width ?? view.widget.width ?? 216;
		const height = rect?.height ?? view.widget.height ?? 216;
		const radius = effectiveBorderRadius(resolvedTheme.radius, width, height);
		const style = `border-width: ${borderWidth}px; border-color: ${color}; border-radius: ${radius}px;`;
		if (view._borderStyle !== style) {
			view._borderStyle = style;
			view.editBorder.set_style(style);
		};
		const nextOpacity = !hasSelection || isSelected || overlapping ? 255 : 140;
		if (view.editBorder.opacity !== nextOpacity) {
			view.editBorder.opacity = nextOpacity;
		};
	};

	_syncSelectionBorders(theme = null) {
		if (!this._renderer) return;
		const resolvedTheme = theme ?? this._theme.current();
		for (const view of this._renderer.views.values()) {
			this._updateBorderColor(view, false, resolvedTheme);
		};
	};

	makeDraggable(view) {
		const {actor, widget} = view;
		let drag = null;

		const finishDrag = () => {
			if (!drag) return;

			const {actorX, actorY, moved, theme} = drag;
			drag = null;
			this.cancelDrag();
			this._updateBorderColor(view, false, theme);

			if (moved) {
				const prevWidth = widget.width;
				const prevHeight = widget.height;
				if (widget.customFit) {
					widget.customFit = false;
				};
				this._layout.clampWidget(widget);
				if (this._hasOverlap(widget)) {
					widget.x = actorX;
					widget.y = actorY;
				} else {
					this._layout.fitAdjacentEdges(widget);
				};
				if (widget.width !== prevWidth || widget.height !== prevHeight) {
					this._layout.commitWidgetPosition(widget);
					this._renderer.recreateWidget(widget);
				} else {
					this._renderer.animateWidget(widget, true);
					if (widget.x !== actorX || widget.y !== actorY) {
						this._layout.commitWidgetPosition(widget);
					};
				};
			};

			if (moved || this._selectedWidgetId !== widget.id || !this._zoomControl?.visible) {
				this.selectWidget(widget.id);
			};
		};

		const moveDrag = event => {
			if (!drag) return;

			const [stageX, stageY] = event.get_coords();
			if (!drag.moved && Math.hypot(stageX - drag.stageX, stageY - drag.stageY) < DRAG_THRESHOLD) {
				return;
			};
			if (!drag.moved) {
				drag.moved = true;
				this._zoomControl?.hide();
			};

			const snapped = this._layout.snapDragPosition(
				widget,
				drag.actorX + stageX - drag.stageX,
				drag.actorY + stageY - drag.stageY);

			widget.x = snapped.x;
			widget.y = snapped.y;
			actor.set_position(widget.x, widget.y);
			this._updateBorderColor(view, this._hasOverlap(widget), drag.theme);
			this.syncControls(widget);
		};

		actor.connectObject('captured-event', (_source, event) => {
			if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== 1) {
				return Clutter.EVENT_PROPAGATE;
			};

			if (!this._renderer.editMode) {
				return Clutter.EVENT_PROPAGATE;
			};

			this.cancelDrag();
			if (this._selectedWidgetId !== widget.id || !this._zoomControl?.visible) {
				this.selectWidget(widget.id);
			};

			const [stageX, stageY] = event.get_coords();
			drag = {
				stageX,
				stageY,
				actorX: widget.x,
				actorY: widget.y,
				moved: false,
				theme: this._previewTheme ?? this._theme.current(),
			};

			raiseActor(actor);
			this.syncControls(widget);
			if (this._zoomControl?.visible) {
				raiseActor(this._zoomControl.actor);
			};

			global.stage.connectObject('captured-event', (_stage, capturedEvent) => {
				if (!drag) {
					return Clutter.EVENT_PROPAGATE;
				};

				const eventType = capturedEvent.type();
				const isMotion = eventType === Clutter.EventType.MOTION || eventType === Clutter.EventType.MOTION_NOTIFY;
				const isRelease = eventType === Clutter.EventType.BUTTON_RELEASE;

				if (isMotion) {
					moveDrag(capturedEvent);
					return Clutter.EVENT_STOP;
				};

				if (isRelease) {
					finishDrag();
					return Clutter.EVENT_STOP;
				};

				return Clutter.EVENT_PROPAGATE;
			}, this._dragOwner);

			return Clutter.EVENT_STOP;
		}, this);
	};

	cancelDrag() {
		global.stage.disconnectObject(this._dragOwner);
	};
};
