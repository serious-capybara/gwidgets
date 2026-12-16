import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {VERTICAL} from '../../compatibility.js';
import {ease} from '../../utils/animation.js';
import {surfaceStyle} from '../../utils/widget.js';
import {clearScaledImageCache, loadScaledImageContentAsync} from '../../utils/scaledImage.js';
import {SUPPORTED_RATIOS, cornerSafePadding, widgetTypography} from '../../utils/widgetSize.js';
import {cleanupPhotoStore, filePath, safeImageUri} from './photoStore.js';
import {SlideshowController} from './slideshow.js';

export const type = 'photos';
export const label = 'Photos';
export const stylesheet = 'widgets/photos/stylesheet.css';
export const defaultSize = '4:3';
export const supportedSizes = SUPPORTED_RATIOS;
export const surface = {blur: false, clipContent: true};

const CROSSFADE_DURATION_MS = 320;

const PhotoFrame = GObject.registerClass(
	class PhotoFrame extends St.Widget {
		_init(widgetId, radius, settings, isPreview = false, width = 288, height = 216, theme = null) {
			super._init({
				style_class: 'widget-photo',
				layout_manager: new Clutter.BinLayout(),
				style: `border-radius: ${radius}px;`,
				x_expand: true,
				y_expand: true,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.FILL,
				clip_to_allocation: true,
			});

			this._radius = radius;
			this._theme = theme;
			this._targetWidth = Math.max(1, Math.round(width));
			this._targetHeight = Math.max(1, Math.round(height));
			this._currentPath = null;
			this._currentUri = null;
			this._currentContent = null;
			this._hasLoadedOnce = false;
			this._destroyed = false;
			this._loadToken = 0;
			this._imageCancellable = null;

			this._backLayer = this._createPhotoLayer();
			this._frontLayer = this._createPhotoLayer();
			this.add_child(this._backLayer);
			this.add_child(this._frontLayer);

			const minSide = Math.min(width, height);
			this._emptyBox = this._createEmptyState(minSide);
			this.add_child(this._emptyBox);

			this._controller = null;
			this.connectObject('destroy', () => this._onDestroy(), this);
			if (isPreview) {
				this._emptyBox.visible = true;
				return;
			};

			this._controller = new SlideshowController(widgetId, settings, ({file}) => this._setFile(file));
			this.connectObject('notify::mapped', () => {
				this._controller?.setPaused?.(!this.mapped);
			}, this);
			this._controller.start();
			this._controller.setPaused(!this.mapped);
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

		_createEmptyState(minSide = 216) {
			const compact = minSide < 120;
			const typo = widgetTypography(minSide, minSide, this._theme);
			const titleSize = compact ? typo.subheading : typo.title;
			const subtitleSize = typo.body;
			const box = new St.BoxLayout({
				...VERTICAL,
				style_class: 'widget-photo-empty',
				style: `border-radius: ${this._radius}px; ${compact
					? 'padding: 10px; spacing: 3px;'
					: `padding: ${Math.max(12, Math.min(24, cornerSafePadding(minSide, minSide, this._radius, this._theme?.stroke !== false)))}px; spacing: ${Math.max(4, Math.min(10, Math.round(minSide * 0.03)))}px;`}`,
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
				visible: false,
			});

			box.add_child(new St.Icon({
				icon_name: 'folder-pictures-symbolic',
				style_class: 'widget-photo-empty-icon',
				icon_size: Math.max(16, Math.min(56, Math.round(minSide * 0.2))),
				x_align: Clutter.ActorAlign.CENTER,
			}));
			box.add_child(new St.Label({
				text: _('No photos found'),
				style_class: 'widget-photo-empty-title',
				style: `font-size: ${titleSize}px;`,
				x_align: Clutter.ActorAlign.CENTER,
			}));
			if (!compact) {
				box.add_child(new St.Label({
					text: _('Add photos in Preferences'),
					style_class: 'widget-photo-empty-subtitle',
					style: `font-size: ${subtitleSize}px;`,
					x_align: Clutter.ActorAlign.CENTER,
				}));
			};

			return box;
		};

		_layerStyleForUri(uri) {
			const imageRule = uri ? `background-image: url(${JSON.stringify(uri)}); ` : '';
			return `${imageRule}border-radius: ${this._radius}px;`;
		};

		_applyLayerImage(layer, content, uri) {
			if (!layer) return;
			if (content) {
				layer.set_style(this._layerStyleForUri(null));
				layer.set_content(content);
			} else {
				layer.set_content(null);
				layer.set_style(this._layerStyleForUri(uri));
			};
		};

		_clearLayer(layer) {
			if (!layer) return;
			layer.set_content(null);
			layer.set_style(this._layerStyleForUri(null));
		};

		async _setFile(file) {
			const nextPath = filePath(file);
			const nextUri = safeImageUri(file);

			if (nextPath === this._currentPath && nextUri === this._currentUri && this._hasLoadedOnce) {
				return;
			};

			this._imageCancellable?.cancel();
			const cancellable = new Gio.Cancellable();
			this._imageCancellable = cancellable;
			const token = ++this._loadToken;

			if (!nextUri) {
				this._currentPath = nextPath;
				this._currentUri = null;
				this._currentContent = null;
				this._hasLoadedOnce = true;
				this._clearLayer(this._backLayer);
				this._clearLayer(this._frontLayer);
				this._frontLayer.opacity = 255;
				this._emptyBox.visible = true;
				return;
			};

			const content = await loadScaledImageContentAsync(
				nextUri, this._targetWidth, this._targetHeight, cancellable
			);
			if (this._destroyed || cancellable.is_cancelled() || token !== this._loadToken) {
				return;
			};

			const previousUri = this._currentUri;
			const previousContent = this._currentContent;
			const hadImage = Boolean(previousContent || previousUri);
			this._currentPath = nextPath;
			this._currentUri = nextUri;
			this._currentContent = content;
			this._hasLoadedOnce = true;
			this._emptyBox.visible = false;

			if (hadImage) {
				this._applyLayerImage(this._backLayer, previousContent, previousUri);
				this._applyLayerImage(this._frontLayer, content, content ? null : nextUri);
				this._frontLayer.opacity = 0;
				ease(this._frontLayer, {
					opacity: 255,
					duration: CROSSFADE_DURATION_MS,
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
					onComplete: () => {
						if (!this._destroyed && token === this._loadToken) {
							this._clearLayer(this._backLayer);
						};
					},
				});
			} else {
				this._clearLayer(this._backLayer);
				this._applyLayerImage(this._frontLayer, content, content ? null : nextUri);
				this._frontLayer.opacity = 255;
			};
		};

		_onDestroy() {
			this._destroyed = true;
			this._loadToken++;
			this._imageCancellable?.cancel();
			this._imageCancellable = null;
			this.disconnectObject(this);

			this._controller?.destroy();
			this._controller = null;

			this._backLayer?.remove_all_transitions?.();
			this._frontLayer?.remove_all_transitions?.();
			this._clearLayer(this._backLayer);
			this._clearLayer(this._frontLayer);
			this._backLayer?.set_style(null);
			this._frontLayer?.set_style(null);
			this._backLayer = null;
			this._frontLayer = null;
			this._emptyBox = null;
			this._currentPath = null;
			this._currentUri = null;
			this._currentContent = null;
			this.set_style(null);
		};
	}
);

export function style(theme) {
	return `${surfaceStyle(theme, {background: 'transparent', border: false, padding: '0px'})} border-width: 0px;`;
}

export function render({body, widget, theme, settings, sizeForWidget, isPreview = false}) {
	const [width, height] = sizeForWidget ? sizeForWidget(widget) : [288, 216];
	const frame = new PhotoFrame(widget?.id, theme.radius, settings, isPreview, width, height, theme);

	body.add_style_class_name('widget-photos-body');
	body.set_clip_to_allocation(true);
	body.add_child(frame);
}

export function cleanup() {
	cleanupPhotoStore();
	clearScaledImageCache();
}
