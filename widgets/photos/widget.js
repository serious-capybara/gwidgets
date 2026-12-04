import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {HORIZONTAL, VERTICAL} from '../../compatibility.js';
import {ease} from '../../utils/animation.js';
import {surfaceStyle} from '../../utils/widget.js';
import {cleanupPhotoStore, filePath, safeImageUri} from './photoStore.js';
import {SlideshowController} from './slideshow.js';

export const type = 'photos';
export const label = 'Photos';
export const stylesheet = 'widgets/photos/stylesheet.css';
export const defaultSize = 'medium';
export const supportedSizes = ['small', 'medium', 'large'];
export const surface = {blur: false, clipContent: true};

const CROSSFADE_DURATION_MS = 320;
const CONTROLS_FADE_MS = 150;

function createOverlayButton(iconName, accessibleName) {
	const icon = new St.Icon({
		icon_name: iconName,
		icon_size: 15,
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
	});

	const button = new St.Button({
		style_class: 'widget-photos-control-button',
		child: icon,
		reactive: false,
		can_focus: true,
		track_hover: true,
		accessible_name: accessibleName,
	});

	return {button, icon};
}

const PhotoFrame = GObject.registerClass(
	class PhotoFrame extends St.Widget {
		_init(widgetId, radius, settings, editMode) {
			super._init({
				style_class: 'widget-photo',
				layout_manager: new Clutter.BinLayout(),
				style: `border-radius: ${radius}px;`,
				x_expand: true,
				y_expand: true,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.FILL,
				clip_to_allocation: true,
				reactive: !editMode,
				track_hover: !editMode,
			});

			this._radius = radius;
			this._editMode = Boolean(editMode);
			this._currentPath = null;
			this._currentUri = null;
			this._hasLoadedOnce = false;
			this._canNavigate = false;

			this._backLayer = this._createPhotoLayer();
			this._frontLayer = this._createPhotoLayer();
			this.add_child(this._backLayer);
			this.add_child(this._frontLayer);

			this._emptyBox = this._createEmptyState();
			this.add_child(this._emptyBox);

			this._controlsBar = null;
			this._prevButton = null;
			this._playButton = null;
			this._playIcon = null;
			this._nextButton = null;

			if (!this._editMode) {
				this._initOverlayControls();
			};

			this._controller = new SlideshowController(widgetId, settings, state => this._onStateUpdate(state));
			this.connectObject('destroy', () => this._onDestroy(), this);
			this._controller.start();
		};

		_createPhotoLayer() {
			return new St.Widget({
				style_class: 'widget-photo-layer',
				style: `border-radius: ${this._radius}px;`,
				x_expand: true,
				y_expand: true,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.FILL,
			});
		};

		_createEmptyState() {
			const box = new St.BoxLayout({
				...VERTICAL,
				style_class: 'widget-photo-empty',
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
				visible: false,
			});

			box.add_child(new St.Icon({
				icon_name: 'folder-pictures-symbolic',
				style_class: 'widget-photo-empty-icon',
				icon_size: 36,
				x_align: Clutter.ActorAlign.CENTER,
			}));
			box.add_child(new St.Label({
				text: _('No photos found'),
				style_class: 'widget-photo-empty-title',
				x_align: Clutter.ActorAlign.CENTER,
			}));
			box.add_child(new St.Label({
				text: _('Add photos in Preferences'),
				style_class: 'widget-photo-empty-subtitle',
				x_align: Clutter.ActorAlign.CENTER,
			}));

			return box;
		};

		_initOverlayControls() {
			this._controlsBar = new St.BoxLayout({
				...HORIZONTAL,
				style_class: 'widget-photos-controls',
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.END,
				opacity: 0,
				visible: false,
			});

			const prev = createOverlayButton('go-previous-symbolic', _('Previous photo'));
			const play = createOverlayButton('media-playback-start-symbolic', _('Toggle slideshow'));
			const next = createOverlayButton('go-next-symbolic', _('Next photo'));

			this._prevButton = prev.button;
			this._playButton = play.button;
			this._playIcon = play.icon;
			this._nextButton = next.button;

			this._controlsBar.add_child(this._prevButton);
			this._controlsBar.add_child(this._playButton);
			this._controlsBar.add_child(this._nextButton);
			this.add_child(this._controlsBar);

			this._prevButton.connectObject('clicked', () => this._controller?.previous(), this);
			this._playButton.connectObject('clicked', () => this._controller?.toggleSlideshow(), this);
			this._nextButton.connectObject('clicked', () => this._controller?.next(), this);

			const syncHover = () => this._syncControlsVisibility();
			this.connectObject('notify::hover', syncHover, this);
			this._prevButton.connectObject('notify::hover', syncHover, this);
			this._playButton.connectObject('notify::hover', syncHover, this);
			this._nextButton.connectObject('notify::hover', syncHover, this);
		};

		_syncControlsVisibility() {
			if (!this._controlsBar) {
				return;
			};

			if (!this._canNavigate) {
				this._controlsBar.visible = false;
				this._controlsBar.opacity = 0;
				this._setControlButtonsReactive(false);
				return;
			};

			this._controlsBar.visible = true;
			const hovered = this.hover ||
				this._prevButton.hover ||
				this._playButton.hover ||
				this._nextButton.hover;

			this._setControlButtonsReactive(hovered);
			ease(this._controlsBar, {
				opacity: hovered ? 255 : 0,
				duration: CONTROLS_FADE_MS,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
		};

		_setControlButtonsReactive(reactive) {
			if (this._prevButton) {
				this._prevButton.reactive = reactive;
			};
			if (this._playButton) {
				this._playButton.reactive = reactive;
			};
			if (this._nextButton) {
				this._nextButton.reactive = reactive;
			};
		};

		_onStateUpdate({file, slideshowEnabled, canNavigate}) {
			this._setFile(file);
			this._canNavigate = Boolean(canNavigate);

			if (this._playIcon && this._playButton) {
				this._playIcon.icon_name = slideshowEnabled
					? 'media-playback-pause-symbolic'
					: 'media-playback-start-symbolic';
				this._playButton.accessible_name = slideshowEnabled
					? _('Pause slideshow')
					: _('Start slideshow');
			};

			this._syncControlsVisibility();
		};

		_layerStyleForUri(uri) {
			const imageRule = uri ? `background-image: url(${JSON.stringify(uri)}); ` : '';
			return `${imageRule}border-radius: ${this._radius}px;`;
		};

		_setFile(file) {
			const nextPath = filePath(file);
			const nextUri = safeImageUri(file);

			if (nextPath === this._currentPath && nextUri === this._currentUri && this._hasLoadedOnce) {
				return;
			};

			const previousUri = this._currentUri;
			const hadImage = Boolean(previousUri);
			this._currentPath = nextPath;
			this._currentUri = nextUri;
			this._hasLoadedOnce = true;

			if (!nextUri) {
				this._backLayer.set_style(this._layerStyleForUri(null));
				this._frontLayer.set_style(this._layerStyleForUri(null));
				this._frontLayer.opacity = 255;
				this._emptyBox.visible = true;
				return;
			};

			this._emptyBox.visible = false;

			if (hadImage) {
				this._backLayer.set_style(this._layerStyleForUri(previousUri));
				this._frontLayer.set_style(this._layerStyleForUri(nextUri));
				this._frontLayer.opacity = 0;
				ease(this._frontLayer, {
					opacity: 255,
					duration: CROSSFADE_DURATION_MS,
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				});
			} else {
				this._backLayer.set_style(this._layerStyleForUri(null));
				this._frontLayer.set_style(this._layerStyleForUri(nextUri));
				this._frontLayer.opacity = 255;
			};
		};

		_onDestroy() {
			this.disconnectObject(this);
			this._prevButton?.disconnectObject(this);
			this._playButton?.disconnectObject(this);
			this._nextButton?.disconnectObject(this);

			this._controller?.destroy();
			this._controller = null;

			this._backLayer?.set_style(null);
			this._frontLayer?.set_style(null);
			this._backLayer = null;
			this._frontLayer = null;
			this._emptyBox = null;
			this._controlsBar = null;
			this._prevButton = null;
			this._playButton = null;
			this._playIcon = null;
			this._nextButton = null;
			this._currentPath = null;
			this._currentUri = null;
			this.set_style(null);
		};
	}
);

export function style(theme) {
	return surfaceStyle(theme, {background: null, border: false});
}

export function render({body, widget, theme, settings, editMode}) {
	const frame = new PhotoFrame(widget?.id, theme.radius, settings, editMode);

	body.add_style_class_name('widget-photos-body');
	body.set_clip_to_allocation(true);
	body.add_child(frame);
}

export function cleanup() {
	cleanupPhotoStore();
}
