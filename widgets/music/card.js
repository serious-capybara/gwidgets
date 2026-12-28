import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {surfaceStyle} from '../../utils/widget.js';
import {clipRounded} from '../../utils/roundedClip.js';
import {HORIZONTAL, VERTICAL, createBlurEffect} from '../../compatibility.js';
import {warn} from '../../logger.js';
import {parseCssColor} from '../../utils/colors.js';
import {setButtonStyle} from '../../utils/buttonStyle.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {safeArtworkUri, loadArtworkContentAsync, watchArtworkFile} from './artwork.js';
import {boundedPosition, formatUs} from './helpers.js';
import {cornerSafePadding, widgetTypography} from '../../utils/widgetSize.js';
import {MusicGlyph} from './icons.js';
import {createLyricsView} from './lyricsView.js';

function rgbaCss(cssColor, alpha) {
	const {r, g, b} = parseCssColor(cssColor);
	return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
};

function mediaColors(theme) {
	const blur = Boolean(theme.blur);
	return {
		foreground: theme.text ?? (theme.dark ? '#ffffff' : '#241f31'),
		secondary: theme.muted ?? (theme.dark ? '#c0bfbc' : '#5e5c64'),
		accent: theme.accent ?? '#3584e4',
		backdrop: blur ? 'transparent' : (theme.dark ? 'rgb(22, 24, 32)' : 'rgb(244, 245, 249)'),
		tintStart: blur
			? (theme.dark ? 'rgba(18, 20, 28, 0.20)' : 'rgba(255, 255, 255, 0.28)')
			: (theme.dark ? 'rgba(20, 24, 36, 0.62)' : 'rgba(255, 255, 255, 0.74)'),
		tintEnd: blur
			? (theme.dark ? 'rgba(10, 12, 18, 0.38)' : 'rgba(244, 245, 249, 0.46)')
			: (theme.dark ? 'rgba(8, 11, 18, 0.84)' : 'rgba(244, 245, 249, 0.90)'),
	};
};

function createBackdropActor(content, width, height, opacity = 135) {
	if (!content) return null;
	try {
		const actor = new St.Widget({
			style_class: 'widget-music-backdrop-art',
			x_expand: false,
			y_expand: false,
			opacity,
		});
		actor.set_content(content);
		actor.set_size(Math.round(width), Math.round(height));
		actor.add_effect(createBlurEffect({
			brightness: 1,
			radius: Math.max(24, Math.min(46, Math.round(Math.min(width, height) * 0.14))),
			mode: Shell.BlurMode.ACTOR,
		}));
		return actor;
	} catch (error) {
		warn('music-artwork', `Could not create backdrop artwork: ${error.message}`);
		return null;
	};
};

function replaceActor(parent, current, replacement) {
	if (current) {
		current.destroy();
	};
	if (replacement) {
		parent.insert_child_at_index(replacement, 0);
	};
	return replacement;
};

export function style(theme) {
	const background = theme.blur
		? theme.background
		: theme.dark
			? 'rgb(18, 20, 27)'
			: theme.background;
	return surfaceStyle(theme, {background, color: mediaColors(theme).foreground});
};

function createControlButton(kind, iconSize = 18, buttonSize = 32, color = '#ffffff') {
	const icon = new MusicGlyph(kind, iconSize, color, 1);
	const button = new St.Button({
		style_class: 'widget-music-button',
		can_focus: true,
		reactive: true,
		track_hover: true,
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
	});

	button._iconSize = iconSize;
	button.set_child(icon);
	button.set_size(buttonSize, buttonSize);

	return {button, icon};
};

function recolorIcon(target, color, alpha = 1) {
	target.icon.setGlyph(null, color, alpha);
};

function fitControlSizes(maxWidth, count, baseCtrl, basePlay, baseGap) {
	let ctrl = baseCtrl;
	let play = basePlay;
	let gap = baseGap;
	const total = () => (count - 1) * ctrl + play + (count - 1) * gap;

	if (total() > maxWidth) {
		const scale = maxWidth / Math.max(1, total());
		ctrl = Math.max(18, Math.floor(ctrl * scale));
		play = Math.max(24, Math.floor(play * scale));
		gap = Math.max(2, Math.floor(gap * scale));
	};

	while (total() > maxWidth && gap > 1) gap--;
	while (total() > maxWidth && ctrl > 16) ctrl--;
	while (total() > maxWidth && play > 22) play--;

	return {ctrl, play, gap};
};

export function createCard(theme, createLabel, widgetWidth, widgetHeight, blurredBackground = true) {
	const colors = mediaColors(theme);
	const width = Math.max(64, widgetWidth);
	const height = Math.max(64, widgetHeight);
	const aspect = width / height;
	const minSide = Math.min(width, height);
	const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
	const typo = widgetTypography(width, height, theme);

	const tiny = width < 110 || height < 115 || (width <= 125 && height <= 125);
	const radius = theme.radius ?? 24;
	const cornerPad = Number.isFinite(theme.cornerPadding)
		? theme.cornerPadding
		: cornerSafePadding(width, height, radius, theme?.stroke !== false);
	const pad = tiny
		? Math.max(8, Math.round(cornerPad * 0.72))
		: Math.max(clamp(Math.round(minSide * 0.068), 9, 22), cornerPad);
	const baseGap = tiny ? 4 : clamp(Math.round(minSide * 0.044), 6, 15);
	const availableWidth = Math.max(44, width - pad * 2);
	const availableHeight = Math.max(44, height - pad * 2);

	const wideCoverCandidate = clamp(Math.min(availableHeight, Math.round(availableWidth * 0.40)), 52, availableHeight);
	const wideCandidate = !tiny && (
		(aspect >= 1.50 && availableWidth >= 240)
		|| (aspect >= 1.24 && availableHeight >= 210 && (availableWidth - wideCoverCandidate - baseGap) >= 180)
	);
	const mode = tiny
		? 'tiny'
		: wideCandidate
			? 'wide'
			: (aspect >= 0.92 && availableHeight < 225) || aspect >= 1.08
				? 'header'
				: 'portrait';
	const narrowPortrait = mode === 'portrait' && availableWidth < 138;
	const gap = mode === 'portrait' ? clamp(Math.round(minSide * 0.036), 4, 13) : baseGap;

	const titleFont = typo.title;
	const artistFont = typo.subheading;
	const timeFont = typo.caption;
	const titleH = Math.ceil(titleFont * 1.35);
	const artistH = Math.ceil(artistFont * 1.3);
	const timeH = Math.ceil(timeFont * 1.3);
	const roomy = minSide >= 260;

	let cover = 0;
	if (mode === 'wide') {
		cover = wideCoverCandidate;
	} else if (mode === 'header') {
		const maxCoverW = Math.max(28, Math.min(104, Math.round(availableWidth * 0.34)));
		cover = clamp(Math.round(availableHeight * 0.36), Math.min(38, maxCoverW), maxCoverW);
	} else if (mode === 'portrait') {
		cover = narrowPortrait
			? clamp(Math.round(Math.min(availableWidth * 0.42, availableHeight * 0.30)), 32, 50)
			: clamp(Math.round(Math.min(availableWidth * 0.46, availableHeight * 0.32)), 48, 184);
	};

	const timelineWidth = mode === 'wide' ? Math.max(80, availableWidth - cover - gap) : availableWidth;
	const controlsWidth = timelineWidth;
	const bottomControlCount = (narrowPortrait || mode === 'tiny' || controlsWidth < 118) ? 3 : 5;
	const fitted = fitControlSizes(
		controlsWidth,
		bottomControlCount,
		clamp(Math.round(25 * typo.scale), 20, 44),
		clamp(Math.round(34 * typo.scale), 26, 56),
		roomy ? 8 : 4
	);
	const ctrlBtnSize = fitted.ctrl;
	const playBtnSize = fitted.play;
	const ctrlGap = fitted.gap;
	const cornerBtnSize = clamp(Math.round(cover * 0.48), 18, 26);

	const barHeight = clamp(Math.round(minSide * 0.022), 4, 7);
	const thumbSize = clamp(Math.round(barHeight * 2.15), 10, 15);
	const sliderBlockH = Math.max(barHeight, thumbSize) + 8;
	const baseBodyH = mode === 'wide'
		? (titleH + artistH + 2 + playBtnSize + gap * 2)
		: mode === 'header'
			? (Math.max(cover, titleH + artistH + 2) + playBtnSize + gap * 2)
			: ((mode === 'portrait' ? cover + gap : 0) + titleH + artistH + 2 + playBtnSize + gap * 2);
	const timelineMinH = sliderBlockH + gap;
	const showTimeline = !tiny && (mode === 'wide' ? timelineWidth >= 130 : true) &&
		(availableHeight >= baseBodyH + timelineMinH);
	const showTimeLabels = showTimeline && timelineWidth >= 116 &&
		(availableHeight >= baseBodyH + timelineMinH + timeH + 4);

	const card = {};
	const borderInset = theme?.stroke !== false ? 2 : 0;
	const innerWidth = Math.max(1, width - borderInset);
	const innerHeight = Math.max(1, height - borderInset);
	const backdropInset = 48;

	card.container = new St.Widget({
		style_class: theme.dark ? 'widget-music-theme-dark' : 'widget-music-theme-light',
		layout_manager: new Clutter.BinLayout(),
		x_expand: true,
		y_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.FILL,
		clip_to_allocation: true,
		style: `border-radius: ${radius}px;`,
	});
	card.container.set_size(innerWidth, innerHeight);

	card.backdrop = new St.Widget({
		style_class: 'widget-music-backdrop',
		layout_manager: new Clutter.FixedLayout(),
		x_expand: true,
		y_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.FILL,
		clip_to_allocation: true,
		style: `background-color: ${colors.backdrop}; border-radius: ${radius}px;`,
	});
	card.backdrop.set_size(innerWidth, innerHeight);
	card.backdropArt = null;
	card._backgroundEnabled = blurredBackground;

	card.tint = new St.Widget({
		style_class: 'widget-music-tint',
		style: `background-gradient-start: ${colors.tintStart}; background-gradient-end: ${colors.tintEnd}; border-radius: ${radius}px;`,
		x_expand: true,
		y_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.FILL,
	});

	card.ambientTint = new St.Widget({
		style_class: 'widget-music-ambient-tint',
		style: `background-gradient-start: ${rgbaCss(colors.accent, theme.dark ? 0.10 : 0.08)}; background-gradient-end: rgba(0, 0, 0, 0); border-radius: ${radius}px;`,
		x_expand: true,
		y_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.FILL,
		visible: !theme.blur,
	});

	card._artUri = null;
	card._artTrackKey = '';

	const syncBackdropVisibility = () => {
		card.backdrop.visible = Boolean(card.backdropArt);
		card.tint.visible = Boolean(card.backdropArt);
		card.ambientTint.visible = !card.backdropArt && !theme.blur;
	};
	syncBackdropVisibility();

	card.content = new St.BoxLayout({
		...(mode === 'wide' ? HORIZONTAL : VERTICAL),
		x_expand: true,
		y_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.CENTER,
		style: `spacing: ${gap}px; padding: ${pad}px;`,
	});
	card.container.add_child(card.backdrop);
	card.container.add_child(card.tint);
	card.container.add_child(card.ambientTint);
	card.container.add_child(card.content);

	const coverRadius = Math.max(8, Math.round(Math.max(1, cover) * 0.14));
	const coverGradStart = rgbaCss(colors.accent, theme.dark ? 0.24 : 0.16);
	const coverGradEnd = theme.dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(36, 31, 49, 0.04)';

	card.coverBox = new St.Widget({
		layout_manager: new Clutter.BinLayout(),
		style_class: 'widget-music-cover-box',
		style: `border-radius: ${coverRadius}px; background-gradient-start: ${coverGradStart}; background-gradient-end: ${coverGradEnd};`,
	});
	card.coverBox.set_size(cover, cover);
	card.coverBox.x_expand = false;
	card.coverBox.y_expand = false;
	card.coverBox.x_align = Clutter.ActorAlign.CENTER;
	card.coverBox.y_align = Clutter.ActorAlign.CENTER;
	card.coverArt = null;

	const emblemSize = Math.max(16, Math.round(cover * 0.44));
	card.cover = new MusicGlyph('cover-emblem', emblemSize, colors.foreground, 0.78);
	card.coverBox.add_child(card.cover);

	let coverCancellable = null;
	let backdropCancellable = null;
	let coverToken = 0;
	let backdropToken = 0;
	let artworkWatcher = null;
	let destroyed = false;

	const refreshCoverArtwork = ({clearFirst = true} = {}) => {
		coverCancellable?.cancel();
		coverCancellable = null;
		const uri = card._artUri;
		const trackKeySnapshot = card._artTrackKey;
		const token = ++coverToken;
		if (destroyed || !uri || cover <= 0) {
			if (!destroyed && card.coverBox) {
				card.coverArt = replaceActor(card.coverBox, card.coverArt, null);
				card.cover.visible = true;
			};
			return;
		};

		if (clearFirst) {
			card.coverArt = replaceActor(card.coverBox, card.coverArt, null);
			card.cover.visible = true;
		};

		const coverSize = Math.round(cover);
		const cancellable = new Gio.Cancellable();
		coverCancellable = cancellable;
		loadArtworkContentAsync(
			uri,
			coverSize,
			coverSize,
			cancellable,
			{cacheKey: trackKeySnapshot}
		).then(content => {
			if (destroyed || cancellable.is_cancelled() || token !== coverToken || !card.coverBox) return;
			if (!content) {
				card.coverArt = replaceActor(card.coverBox, card.coverArt, null);
				card.cover.visible = true;
				return;
			};

			const coverActor = new St.Widget({
				style_class: 'widget-music-cover-art',
				x_expand: true,
				y_expand: true,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.FILL,
			});
			coverActor.set_size(coverSize, coverSize);
			coverActor.set_content(content);
			clipRounded(coverActor, coverRadius, 0);
			card.coverArt = replaceActor(card.coverBox, card.coverArt, coverActor);
			card.cover.visible = false;
		}).catch(() => {
			if (destroyed || cancellable.is_cancelled() || token !== coverToken || !card.coverBox) return;
			card.coverArt = replaceActor(card.coverBox, card.coverArt, null);
			card.cover.visible = true;
		});
	};

	const refreshBackdropArtwork = ({clearFirst = true} = {}) => {
		backdropCancellable?.cancel();
		backdropCancellable = null;
		const uri = card._artUri;
		const trackKeySnapshot = card._artTrackKey;
		const token = ++backdropToken;
		if (destroyed || !uri || !card._backgroundEnabled) {
			if (!destroyed && card.backdrop) {
				card.backdropArt = replaceActor(card.backdrop, card.backdropArt, null);
				syncBackdropVisibility();
			};
			return;
		};

		if (clearFirst) {
			card.backdropArt = replaceActor(card.backdrop, card.backdropArt, null);
			syncBackdropVisibility();
		};

		const backdropW = width + backdropInset * 2;
		const backdropH = height + backdropInset * 2;
		const backdropAlpha = theme.blur ? 70 : 135;
		const cancellable = new Gio.Cancellable();
		backdropCancellable = cancellable;
		loadArtworkContentAsync(
			uri,
			Math.max(1, Math.round(backdropW * 0.5)),
			Math.max(1, Math.round(backdropH * 0.5)),
			cancellable,
			{cacheKey: trackKeySnapshot}
		).then(content => {
			if (destroyed || cancellable.is_cancelled() || token !== backdropToken || !card.backdrop) return;
			if (!content) {
				card.backdropArt = replaceActor(card.backdrop, card.backdropArt, null);
				syncBackdropVisibility();
				return;
			};

			const actor = createBackdropActor(content, backdropW, backdropH, backdropAlpha);
			if (actor) actor.set_position(-backdropInset, -backdropInset);
			card.backdropArt = replaceActor(card.backdrop, card.backdropArt, actor);
			syncBackdropVisibility();
		}).catch(() => {
			if (destroyed || cancellable.is_cancelled() || token !== backdropToken || !card.backdrop) return;
			card.backdropArt = replaceActor(card.backdrop, card.backdropArt, null);
			syncBackdropVisibility();
		});
	};

	card.refreshArtwork = function () {
		refreshCoverArtwork();
		refreshBackdropArtwork();
	};

	card.showArt = function (artUrl, trackKey = null) {
		if (destroyed) return;
		const uri = safeArtworkUri(artUrl);
		const nextTrackKey = trackKey ?? '';
		if (uri === card._artUri && nextTrackKey === card._artTrackKey) return;

		card._artUri = uri;
		card._artTrackKey = nextTrackKey;
		coverCancellable?.cancel();
		coverCancellable = null;
		backdropCancellable?.cancel();
		backdropCancellable = null;
		coverToken++;
		backdropToken++;
		artworkWatcher?.destroy();
		artworkWatcher = null;

		// Clear old artwork immediately so previous tracks never linger while decoding
		card.coverArt = replaceActor(card.coverBox, card.coverArt, null);
		card.cover.visible = true;
		card.backdropArt = replaceActor(card.backdrop, card.backdropArt, null);
		syncBackdropVisibility();

		if (uri && uri.startsWith('file://')) {
			artworkWatcher = watchArtworkFile(uri, () => {
				refreshCoverArtwork({clearFirst: false});
				refreshBackdropArtwork({clearFirst: false});
			});
		};
		card.refreshArtwork();
	};

	card.setBlurredBackground = function (enabled) {
		const next = Boolean(enabled);
		if (next === card._backgroundEnabled) return;
		card._backgroundEnabled = next;
		refreshBackdropArtwork({clearFirst: true});
	};

	const centeredText = mode === 'portrait' || mode === 'tiny';
	card.title = createLabel('', 'widget-music-title', `font-size: ${titleFont}px; color: ${colors.foreground};`);
	card.title.clutter_text.single_line_mode = true;
	card.title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
	if (centeredText) {
		card.title.x_align = Clutter.ActorAlign.FILL;
		card.title.clutter_text.line_alignment = Pango.Alignment.CENTER;
	};

	card.artist = createLabel('', 'widget-music-artist', `font-size: ${artistFont}px; color: ${colors.secondary};`);
	card.artist.clutter_text.single_line_mode = true;
	card.artist.clutter_text.ellipsize = Pango.EllipsizeMode.END;
	if (centeredText) {
		card.artist.x_align = Clutter.ActorAlign.FILL;
		card.artist.clutter_text.line_alignment = Pango.Alignment.CENTER;
	};

	const textWidth = mode === 'header'
		? Math.max(40, availableWidth - cover - gap)
		: mode === 'wide'
			? timelineWidth
			: availableWidth;
	const textBox = new St.BoxLayout({
		...VERTICAL,
		width: textWidth,
		x_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.CENTER,
		clip_to_allocation: true,
		style: 'spacing: 2px;',
	});
	textBox.add_child(card.title);
	textBox.add_child(card.artist);

	const trackWidth = Math.max(40, timelineWidth - 4);
	card._contentWidth = timelineWidth;
	card._trackWidth = trackWidth;
	card._lastLength = 0;

	card.times = new St.BoxLayout({
		x_expand: true,
		style_class: 'widget-music-times',
	});
	card.timeElapsed = createLabel('0:00', 'widget-music-time', `font-size: ${timeFont}px; color: ${colors.secondary};`);
	card.timeElapsed.x_align = Clutter.ActorAlign.START;
	card.timeTotal = createLabel('0:00', 'widget-music-time', `font-size: ${timeFont}px; color: ${colors.secondary};`);
	card.timeTotal.x_align = Clutter.ActorAlign.END;
	card.times.add_child(card.timeElapsed);
	card.times.add_child(card.timeTotal);

	card.slider = new St.Button({
		style_class: 'widget-music-slider',
		can_focus: true,
		reactive: true,
		x_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		track_hover: true,
	});
	card.slider.set_width(timelineWidth);
	card.slider.set_height(barHeight + 12);

	card.track = new St.Widget({
		style_class: 'widget-music-track',
		width: trackWidth,
		style: `border-radius: ${barHeight / 2}px; min-height: ${barHeight}px; height: ${barHeight}px;`,
	});
	card.fill = new St.Widget({
		style_class: 'widget-music-fill',
		style: `background-color: ${colors.accent}; border-radius: ${barHeight / 2}px;`,
	});
	card.fill.set_size(0, barHeight);
	card.thumb = new St.Widget({
		style_class: 'widget-music-thumb',
		style: `width: ${thumbSize}px; height: ${thumbSize}px; border-radius: ${Math.round(thumbSize / 2)}px; background-color: ${colors.accent};`,
	});
	card.thumb.set_position(0, Math.round((barHeight - thumbSize) / 2));
	card.track.add_child(card.fill);
	card.track.add_child(card.thumb);
	card.slider.set_child(card.track);

	card.fractionForEvent = function (event) {
		const [stageX] = event.get_coords();
		const [trackX] = card.track.get_transformed_position();
		const [measuredWidth] = card.track.get_transformed_size();
		const w = measuredWidth > 0 ? measuredWidth : card._trackWidth;
		if (w <= 0) return null;
		const fraction = (stageX - trackX) / w;
		return Math.max(0, Math.min(1, fraction));
	};

	let lastFillWidth = -1;
	let lastThumbX = -1;
	let pendingFraction = 0;

	const renderTrackProgress = fraction => {
		const f = Math.max(0, Math.min(1, fraction ?? 0));
		pendingFraction = f;
		if (card._lyricsMode) return;
		const tw = card.track.get_width() > 0 ? card.track.get_width() : card._trackWidth;
		const fillWidth = Math.max(0, Math.min(tw, Math.round(tw * f)));
		const maxThumbX = Math.max(thumbSize / 2, tw - thumbSize / 2);
		const thumbX = Math.round(Math.max(thumbSize / 2, Math.min(maxThumbX, fillWidth)) - thumbSize / 2);
		if (fillWidth !== lastFillWidth) {
			lastFillWidth = fillWidth;
			card.fill.set_size(fillWidth, barHeight);
		};
		if (thumbX !== lastThumbX) {
			lastThumbX = thumbX;
			card.thumb.set_position(thumbX, Math.round((barHeight - thumbSize) / 2));
		};
	};

	card.preview = function (fraction) {
		const f = Math.max(0, Math.min(1, fraction ?? 0));
		const length = card._lastLength || 0;
		const elapsed = formatUs(Math.round(length * f));
		if (card._ui) card._ui.elapsed = elapsed;
		card.timeElapsed.text = elapsed;
		renderTrackProgress(f);
	};

	const secIconSize = Math.round((narrowPortrait ? cornerBtnSize : ctrlBtnSize) * 0.56);
	const skipIconSize = Math.round(ctrlBtnSize * 0.58);
	const playIconSize = Math.round(playBtnSize * 0.54);

	card.btnLoop = createControlButton('repeat', secIconSize, narrowPortrait ? cornerBtnSize : ctrlBtnSize, colors.foreground);
	card.btnPrev = createControlButton('prev', skipIconSize, ctrlBtnSize, colors.foreground);
	card.btnPlay = createControlButton('play', playIconSize, playBtnSize, colors.foreground);
	card.btnPlay.button.add_style_class_name('widget-music-button-primary');
	card.btnNext = createControlButton('next', skipIconSize, ctrlBtnSize, colors.foreground);
	card.btnLyrics = createControlButton('lyrics', Math.round((narrowPortrait || mode === 'tiny' ? cornerBtnSize : ctrlBtnSize) * 0.58),
		narrowPortrait || mode === 'tiny' ? Math.max(20, Math.min(ctrlBtnSize, cornerBtnSize)) : ctrlBtnSize, colors.foreground);

	const primaryActiveBg = rgbaCss(colors.accent, theme.dark ? 0.28 : 0.20);
	const primaryActiveBorder = rgbaCss(colors.accent, theme.dark ? 0.55 : 0.45);
	const primaryHoverBg = rgbaCss(colors.accent, theme.dark ? 0.40 : 0.30);
	setButtonStyle(card.btnPlay.button, `background-color: ${primaryActiveBg}; border-color: ${primaryActiveBorder};`, primaryHoverBg);

	card.controls = new St.BoxLayout({
		width: controlsWidth,
		x_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.CENTER,
		style: `spacing: ${ctrlGap}px;`,
	});
	card.controls.add_child(new St.Widget({x_expand: true, style_class: 'widget-music-controls-spacer'}));
	if (!narrowPortrait && mode !== 'tiny') {
		card.controls.add_child(card.btnLoop.button);
	};
	card.controls.add_child(card.btnPrev.button);
	card.controls.add_child(card.btnPlay.button);
	card.controls.add_child(card.btnNext.button);
	if (!narrowPortrait && mode !== 'tiny') {
		card.controls.add_child(card.btnLyrics.button);
	};
	card.controls.add_child(new St.Widget({x_expand: true, style_class: 'widget-music-controls-spacer'}));

	if (mode === 'wide') {
		card.column = new St.BoxLayout({
			...VERTICAL,
			width: timelineWidth,
			x_expand: true,
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.CENTER,
			clip_to_allocation: true,
			style: `spacing: ${roomy ? 8 : 5}px;`,
		});
		card.column.add_child(textBox);
		card.column.add_child(card.slider);
		card.column.add_child(card.times);
		card.column.add_child(card.controls);
		card.content.add_child(card.coverBox);
		card.content.add_child(card.column);
	} else if (mode === 'header') {
		const headerRow = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.CENTER,
			style: `spacing: ${gap}px;`,
		});
		headerRow.add_child(card.coverBox);
		headerRow.add_child(textBox);

		card.content.add_child(headerRow);
		card.content.add_child(card.slider);
		card.content.add_child(card.times);
		card.content.add_child(card.controls);
	} else if (mode === 'portrait') {
		if (narrowPortrait) {
			const topRow = new St.BoxLayout({
				...HORIZONTAL,
				x_expand: true,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.CENTER,
				style: 'spacing: 4px;',
			});
			card.btnLoop.button.y_align = Clutter.ActorAlign.START;
			card.btnLyrics.button.y_align = Clutter.ActorAlign.START;
			topRow.add_child(card.btnLoop.button);
			topRow.add_child(new St.Widget({x_expand: true}));
			topRow.add_child(card.coverBox);
			topRow.add_child(new St.Widget({x_expand: true}));
			topRow.add_child(card.btnLyrics.button);
			card.content.add_child(topRow);
		} else {
			card.content.add_child(card.coverBox);
		};
		card.content.add_child(textBox);
		card.content.add_child(card.slider);
		card.content.add_child(card.times);
		card.content.add_child(card.controls);
	} else {
		const tinyTop = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.CENTER,
		});
		tinyTop.add_child(new St.Widget({x_expand: true}));
		tinyTop.add_child(card.btnLyrics.button);
		card.btnLoop.button.hide();
		card.content.add_child(tinyTop);
		card.content.add_child(textBox);
		card.content.add_child(card.controls);
	};

	if (!showTimeline) {
		card.slider.hide();
		card.times.hide();
	} else if (!showTimeLabels) {
		card.times.hide();
	};

	card.lyricsView = createLyricsView({
		width,
		height,
		borderInset,
		pad,
		compact: availableHeight < 170,
		tiny,
		colors,
		accent: colors.accent,
		typo,
		createLabel,
	});
	card.container.add_child(card.lyricsView.actor);

	// Preserve compatibility getters/callbacks used by Controller
	card.btnBack = card.lyricsView.btnBack;
	card.lyricsTitle = card.lyricsView.title;
	card._lyricsMode = false;

	card.isLyricsMode = () => card._lyricsMode;

	card.setLyrics = (entries, synced = false) => {
		card.lyricsView.setLyrics(entries, {synced, isMessage: false});
	};

	card.setLyricsMessage = kind => {
		card.lyricsView.setMessage(kind);
	};

	card.setActiveLyric = (index, positionMs = 0) => {
		card.lyricsView.syncPlayback(index, positionMs);
	};

	card.setLyricsMode = enabled => {
		const changed = card.lyricsView.setMode(enabled);
		if (!changed) return;
		card._lyricsMode = card.lyricsView.mode;
		card.content.visible = !card._lyricsMode;
		if (!card._lyricsMode) {
			renderTrackProgress(pendingFraction);
		};
	};

	card.destroy = () => {
		destroyed = true;
		coverToken++;
		backdropToken++;
		coverCancellable?.cancel();
		coverCancellable = null;
		backdropCancellable?.cancel();
		backdropCancellable = null;
		artworkWatcher?.destroy();
		artworkWatcher = null;
		card.lyricsView?.destroy();
	};

	card._ui = {};

	const setLabelText = (key, labelWidget, value) => {
		if (card._ui[key] === value) return;
		card._ui[key] = value;
		labelWidget.text = value;
	};

	const setButtonState = (key, target, reactive, opacity) => {
		const cacheKey = `${key}:${reactive}:${opacity}`;
		if (card._ui[key] === cacheKey) return;
		card._ui[key] = cacheKey;
		target.button.reactive = reactive;
		target.button.opacity = opacity;
	};

	card.update = function ({
		title, artist, artUrl, playing, position, length, canControl, canPrev, canNext, canPlay, canPause,
		loop = 'None', canSeek = false, lyricSeekable = true, seekPreview = false, loopSupported = true,
		forcePrev = false, forceNext = false, remoteActive = false, playerIdentity = null, trackKey = null,
	}) {
		const hasTitle = Boolean(title && title.length > 0);
		const hasTrack = hasTitle || Boolean(remoteActive) || Boolean(playing);
		const control = canControl !== false || canPlay || canPause || canPrev || canNext || canSeek;
		const effectiveTrackKey = hasTrack ? (trackKey ?? `${hasTitle ? title : ''}\0${artist ?? ''}`) : '';

		if (hasTrack) {
			const fallbackTitle = remoteActive ? _('Connected device') : (playerIdentity || _('Playing media'));
			const fallbackArtist = remoteActive ? _('Playing on phone') : _('Active playback');
			setLabelText('title', card.title, hasTitle ? title : fallbackTitle);
			setLabelText('artist', card.artist, artist || (hasTitle ? _('Unknown artist') : fallbackArtist));
		} else {
			setLabelText('title', card.title, _('Nothing playing'));
			setLabelText('artist', card.artist, _('Start playback in a media app'));
			setLabelText('elapsed', card.timeElapsed, '0:00');
			setLabelText('total', card.timeTotal, '0:00');
			renderTrackProgress(0);
			if (card._ui.thumbOp !== 0) {
				card._ui.thumbOp = 0;
				card.thumb.opacity = 0;
			};
		};
		card.showArt(hasTrack ? artUrl : null, effectiveTrackKey);

		const displayLength = hasTrack ? length : 0;
		const displayPosition = boundedPosition(position, displayLength);
		card._lastLength = displayLength;
		setLabelText('total', card.timeTotal, displayLength > 0 ? formatUs(displayLength) : '0:00');

		if (!seekPreview) {
			setLabelText('elapsed', card.timeElapsed, hasTrack ? formatUs(displayPosition) : '0:00');
			renderTrackProgress(displayLength > 0 ? displayPosition / displayLength : 0);
			const nextThumbOp = hasTrack && displayLength > 0 ? 255 : 0;
			if (card._ui.thumbOp !== nextThumbOp) {
				card._ui.thumbOp = nextThumbOp;
				card.thumb.opacity = nextThumbOp;
			};
		};

		const loopOk = loopSupported !== false;
		const prevEnabled = hasTrack && control && (!!canPrev || forcePrev);
		const nextEnabled = hasTrack && control && (!!canNext || forceNext);
		const playEnabled = hasTrack && control && (playing ? (!!canPause || canControl !== false) : (!!canPlay || canControl !== false));

		setButtonState('loop', card.btnLoop, hasTrack && control && loopOk, !hasTrack ? 120 : loopOk ? (control ? 255 : 110) : 70);
		setButtonState('prev', card.btnPrev, prevEnabled, prevEnabled ? 255 : 110);
		setButtonState('play', card.btnPlay, playEnabled, playEnabled ? 255 : 130);
		setButtonState('next', card.btnNext, nextEnabled, nextEnabled ? 255 : 110);

		const fallbackLyricsTitle = remoteActive ? _('Connected device') : (playerIdentity || _('Playing media'));
		setLabelText('lyricsTitle', card.lyricsTitle, hasTitle ? title : (hasTrack ? fallbackLyricsTitle : _('Lyrics')));
		setButtonState('lyrics', card.btnLyrics, true, hasTrack ? 255 : 210);
		recolorIcon(card.btnLyrics, hasTrack ? colors.foreground : colors.secondary, hasTrack ? 1 : 0.92);

		const playKind = playing ? 'pause' : 'play';
		card.btnPlay.icon.setGlyph(playKind, colors.foreground, 1);
		card.lyricsView.btnPlay.icon.setGlyph(playKind, colors.foreground, 1);
		setButtonState('lyricsPlay', card.lyricsView.btnPlay, playEnabled, playEnabled ? 255 : 110);

		const seekable = hasTrack && control && (length > 0 || playing) && (canSeek || canPlay || canPause) && lyricSeekable !== false;
		const sliderState = `${seekable}:${hasTrack ? 255 : 95}`;
		if (card._ui.slider !== sliderState) {
			card._ui.slider = sliderState;
			card.slider.reactive = seekable;
			card.slider.opacity = hasTrack ? 255 : 95;
		};
		card.lyricsView.setSeekable(Boolean(lyricSeekable));

		const loopState = `${loop}:${control}`;
		if (card._ui.loopStyle !== loopState) {
			card._ui.loopStyle = loopState;
			if (loop === 'Track') {
				card.btnLoop.icon.setGlyph('repeat-one', colors.accent, 1);
				card.btnLoop.button.add_style_pseudo_class('checked');
			} else if (loop === 'Playlist') {
				card.btnLoop.icon.setGlyph('repeat', colors.accent, 1);
				card.btnLoop.button.add_style_pseudo_class('checked');
			} else {
				card.btnLoop.icon.setGlyph('repeat', control ? colors.foreground : colors.secondary, control ? 0.95 : 0.65);
				card.btnLoop.button.remove_style_pseudo_class('checked');
			};
		};
	};

	card.update({
		title: null,
		artist: null,
		artUrl: null,
		playing: false,
		position: 0,
		length: 0,
		canControl: false,
		canPrev: false,
		canNext: false,
		canPlay: false,
		canPause: false,
		loop: 'None',
		canSeek: false,
	});

	return card;
};
