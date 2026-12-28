import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';
import {HORIZONTAL, VERTICAL, setScrollViewChild} from '../../compatibility.js';
import {parseCssColor} from '../../utils/colors.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {MusicGlyph} from './icons.js';

function canonicalRgb(cssColor) {
	const c = parseCssColor(cssColor);
	return [
		Math.round(Math.max(0, Math.min(255, c.r * 255))),
		Math.round(Math.max(0, Math.min(255, c.g * 255))),
		Math.round(Math.max(0, Math.min(255, c.b * 255))),
	];
};

function colorToHex(rgb) {
	const hex = n => Math.round(Math.max(0, Math.min(255, n * 255))).toString(16).padStart(2, '0');
	return `#${hex(rgb.r)}${hex(rgb.g)}${hex(rgb.b)}`;
};

function mixRgbHex(a, b, t) {
	const clamped = Math.max(0, Math.min(1, t));
	const hex = n => Math.round(Math.max(0, Math.min(255, n * 255))).toString(16).padStart(2, '0');
	return `#${hex(a.r + (b.r - a.r) * clamped)}${hex(a.g + (b.g - a.g) * clamped)}${hex(a.b + (b.b - a.b) * clamped)}`;
};

function formatWordAnimatedMarkup(row, positionMs, brightRgb, dimRgb, brightHex, dimHex) {
	const words = row?.preparedWords;
	if (!words || words.length === 0) {
		return row?.plainMarkup ?? '';
	};

	if (positionMs < words[0].startMs) return row.allDimMarkup;
	if (positionMs >= words[words.length - 1].endMs) return row.allBrightMarkup;

	const joiner = row.wordJoiner ?? ' ';
	return words.map(word => {
		const progress = Math.max(0, Math.min(1, (positionMs - word.startMs) / word.duration));
		if (progress <= 0) {
			return `<span foreground="${dimHex}">${word.escaped}</span>`;
		};
		if (progress >= 1) {
			return `<span foreground="${brightHex}">${word.escaped}</span>`;
		};
		const stepHex = mixRgbHex(dimRgb, brightRgb, 0.25 + progress * 0.75);
		return `<span foreground="${stepHex}">${word.escaped}</span>`;
	}).join(joiner);
};

function stateForOffset(offset) {
	if (offset === 0) return 'active';
	if (offset === 1) return 'next';
	if (offset === 2 || offset === -1) return 'near';
	return offset < 0 ? 'past' : 'future';
};

export function createLyricsView({
	width,
	height,
	borderInset = 2,
	pad,
	compact,
	tiny,
	colors,
	typo,
	createLabel,
}) {
	const view = {};
	const lyricFont = Math.max(10, typo.body);
	const activeFont = lyricFont + (tiny ? 2 : 3);
	const titleFont = Math.max(10, typo.subheading);
	const footerFont = Math.max(8, typo.caption);
	const headerBtnSize = Math.max(22, Math.min(36, Math.round(24 * typo.scale)));
	const lyricsGap = compact || tiny ? 4 : 6;
	const lyricsSpacing = tiny ? 4 : compact ? 6 : 9;
	const narrow = width < 185;
	const padH = narrow ? Math.max(6, Math.min(pad, 10)) : pad;
	const vPad = narrow ? 4 : 5;
	const hPad = narrow ? 6 : 10;
	const rowWidth = Math.max(48, width - padH * 2 - 6);
	const labelWidth = Math.max(36, rowWidth - hPad * 2 - 2);

	const pangoContext = PangoCairo.font_map_get_default().create_context();
	const measureLayout = Pango.Layout.new(pangoContext);
	measureLayout.set_wrap(Pango.WrapMode.WORD_CHAR);
	measureLayout.set_alignment(Pango.Alignment.CENTER);
	const fontDescs = new Map();
	const getFontDesc = (px, bold) => {
		const key = `${px}:${bold ? 1 : 0}`;
		let fd = fontDescs.get(key);
		if (!fd) {
			fd = Pango.FontDescription.from_string(`Sans ${bold ? 'Bold ' : ''}${px}px`);
			fontDescs.set(key, fd);
		};
		return fd;
	};
	const measureTextHeight = (text, px, bold) => {
		measureLayout.set_width(Math.max(24, labelWidth) * Pango.SCALE);
		measureLayout.set_font_description(getFontDesc(px, bold));
		measureLayout.set_text(text || ' ', -1);
		const [, h] = measureLayout.get_pixel_size();
		const lineCount = Math.max(1, measureLayout.get_line_count());
		return Math.max(Math.round(px * 1.45), h + 4 + lineCount * 2);
	};

	const [fgR, fgG, fgB] = canonicalRgb(colors.foreground);
	const fgRgba = alpha => `rgba(${fgR}, ${fgG}, ${fgB}, ${alpha})`;
	const brightRgb = parseCssColor(colors.foreground);
	const brightLuma = 0.299 * brightRgb.r + 0.587 * brightRgb.g + 0.114 * brightRgb.b;
	const fallbackBackdrop = brightLuma < 0.5 ? '#ebedf2' : '#202630';
	const dimRgb = parseCssColor(mixRgbHex(parseCssColor(colors.backdrop === 'transparent' ? fallbackBackdrop : colors.backdrop), brightRgb, 0.56));
	const brightHex = colorToHex(brightRgb);
	const dimHex = colorToHex(dimRgb);

	view.actor = new St.BoxLayout({
		...VERTICAL,
		style_class: 'widget-music-lyrics-container',
		x_expand: true,
		y_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.FILL,
		clip_to_allocation: true,
		visible: false,
		style: `spacing: ${lyricsGap}px; padding: ${pad}px ${padH}px;`,
	});
	view.actor.set_size(Math.max(1, width - borderInset), Math.max(1, height - borderInset));

	view.header = new St.BoxLayout({
		...HORIZONTAL,
		x_expand: true,
		y_expand: false,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.CENTER,
		style: 'spacing: 6px;',
	});
	view.header.set_height(headerBtnSize);

	const makeHeaderButton = (glyphKind, iconSize) => {
		const glyph = new MusicGlyph(glyphKind, iconSize, colors.foreground, 1);
		const button = new St.Button({
			style_class: 'widget-music-button widget-music-lyrics-header-button',
			can_focus: true,
			reactive: true,
			track_hover: true,
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
			child: glyph,
		});
		button.set_size(headerBtnSize, headerBtnSize);
		return {button, icon: glyph};
	};

	view.btnBack = makeHeaderButton('back', Math.round(headerBtnSize * 0.62));
	view.btnPlay = makeHeaderButton('play', Math.round(headerBtnSize * 0.56));

	view.title = createLabel('', 'widget-music-lyrics-title', `font-size: ${titleFont}px; color: ${colors.foreground};`);
	view.title.x_expand = true;
	view.title.x_align = Clutter.ActorAlign.FILL;
	view.title.y_align = Clutter.ActorAlign.CENTER;
	view.title.clutter_text.single_line_mode = true;
	view.title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
	view.title.clutter_text.line_alignment = Pango.Alignment.CENTER;

	view.header.add_child(view.btnBack.button);
	view.header.add_child(view.title);
	view.header.add_child(view.btnPlay.button);

	const vfadeOffset = Math.max(12, Math.min(26, Math.round(height * 0.11)));
	view.scroll = new St.ScrollView({
		style_class: 'widget-music-lyrics-scroll vfade',
		overlay_scrollbars: true,
		enable_mouse_scrolling: true,
		x_expand: true,
		y_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.FILL,
		style: `-st-vfade-offset: ${vfadeOffset}px;`,
	});
	view.scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);

	view.list = new St.BoxLayout({
		...VERTICAL,
		x_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		style: `spacing: ${lyricsSpacing}px; padding: 4px 2px;`,
	});
	setScrollViewChild(view.scroll, view.list);

	view.footer = createLabel(
		_('LRCLIB • Tap a lyric to seek'),
		'widget-music-lyrics-footer',
		`font-size: ${footerFont}px; color: ${colors.secondary};`
	);
	view.footer.x_align = Clutter.ActorAlign.CENTER;
	view.footer.x_expand = true;
	view.footer.y_expand = false;
	view.footer.clutter_text.single_line_mode = true;
	view.footer.clutter_text.ellipsize = Pango.EllipsizeMode.END;
	view.footer.clutter_text.line_alignment = Pango.Alignment.CENTER;

	view.actor.add_child(view.header);
	view.actor.add_child(view.scroll);
	if (!tiny && height >= 165) {
		view.actor.add_child(view.footer);
	} else {
		view.footer.hide();
	};

	view.lines = [];
	view.lineEntries = [];
	view.synced = false;
	view.isMessage = true;
	view.seekable = true;
	view.mode = false;
	view.activeIndex = -1;
	view._snapPending = true;
	view._needsCenter = false;
	view._relayoutPending = false;
	view._boundAdjustment = null;
	view._retryCenterId = 0;
	view._manualScrollUntil = 0;
	view._editMode = false;
	view._onLyricClicked = null;

	const updateFooterText = () => {
		if (view.isMessage) {
			view.footer.text = _('Lyrics powered by LRCLIB');
		} else if (!view.synced) {
			view.footer.text = _('LRCLIB • Unsynced lyrics');
		} else if (!view.seekable) {
			view.footer.text = _('Device playback • Seeking unsupported');
		} else {
			view.footer.text = _('LRCLIB • Tap a lyric to seek');
		};
	};

	view.setSeekable = canSeek => {
		const next = Boolean(canSeek);
		if (next === view.seekable) return;
		view.seekable = next;
		updateFooterText();
	};

	view.scroll.connectObject('scroll-event', () => {
		view._manualScrollUntil = GLib.get_monotonic_time() + 2600000;
		return Clutter.EVENT_PROPAGATE;
	}, view.scroll);

	view.adjustment = () => {
		return 'get_vadjustment' in view.scroll
			? view.scroll.get_vadjustment()
			: view.scroll.get_vscroll_bar().get_adjustment();
	};

	const scheduleCenter = () => {
		if (view._retryCenterId || !view.mode) return;
		view._retryCenterId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
			view._retryCenterId = 0;
			view._relayoutPending = false;
			if (view.mode && view._needsCenter) view.centerActive();
			return GLib.SOURCE_REMOVE;
		});
	};

	const bindAdjustment = () => {
		const adj = view.adjustment();
		if (!adj || adj === view._boundAdjustment) return adj;
		view._boundAdjustment?.disconnectObject(view.scroll);
		view._boundAdjustment = adj;
		adj.connectObject(
			'notify::page-size', () => {
				if (view.mode && view._needsCenter && adj.page_size > 0) scheduleCenter();
			},
			'notify::upper', () => {
				if (view.mode && view._needsCenter && adj.page_size > 0) scheduleCenter();
			},
			view.scroll
		);
		return adj;
	};

	view.list.connectObject('notify::allocation', () => {
		view._relayoutPending = false;
		if (view.mode && view._needsCenter) view.centerActive();
	}, view.list);

	const styleLineState = (index, stateKind) => {
		const row = view.lines[index];
		if (!row) return false;
		const {button, label} = row;
		row.stateKind = stateKind;
		label.opacity = 255;

		let heightChanged = false;
		const applyHeight = textH => {
			if (row.appliedHeight === textH) return;
			heightChanged = true;
			row.appliedHeight = textH;
			label.set_height(textH);
			button.set_height(textH + vPad * 2 + 2);
		};

		if (stateKind === 'active') {
			button.add_style_class_name('widget-music-lyric-active');
			label.add_style_class_name('widget-music-lyric-active');
			applyHeight(row.activeHeight);
			label.style = `font-size: ${activeFont}px; font-weight: 800; color: ${colors.foreground};`;
			return heightChanged;
		};

		button.remove_style_class_name('widget-music-lyric-active');
		label.remove_style_class_name('widget-music-lyric-active');

		if (row.hovered) {
			applyHeight(row.boldHeight);
			label.style = `font-size: ${lyricFont}px; font-weight: 700; color: ${colors.foreground}; text-shadow: none;`;
		} else if (stateKind === 'plain' || stateKind === 'message') {
			applyHeight(row.baseHeight);
			label.style = `font-size: ${lyricFont}px; font-weight: 500; color: ${fgRgba(stateKind === 'plain' ? 0.90 : 0.80)};`;
		} else {
			applyHeight(row.baseHeight);
			const textAlpha = stateKind === 'next' ? 0.62 : stateKind === 'near' ? 0.40 : 0.25;
			const haloAlpha = stateKind === 'next' ? 0.28 : stateKind === 'near' ? 0.22 : 0.16;
			const blurSize = stateKind === 'next' ? 4 : 5;
			const weight = stateKind === 'next' ? 600 : 500;
			label.style = `font-size: ${lyricFont}px; font-weight: ${weight}; color: ${fgRgba(textAlpha)}; text-shadow: 0 0 ${blurSize}px ${fgRgba(haloAlpha)};`;
		};

		if (row.lastMarkup !== row.plainMarkup) {
			row.lastMarkup = row.plainMarkup;
			label.clutter_text.set_markup(row.plainMarkup);
		};
		return heightChanged;
	};

	const createRow = (lineData, index, isMessage) => {
		const plainText = String(lineData?.text ?? '');
		const plainMarkup = GLib.markup_escape_text(plainText, -1);
		const baseHeight = measureTextHeight(plainText, lyricFont, false);
		const boldHeight = measureTextHeight(plainText, lyricFont, true);
		const activeHeight = measureTextHeight(plainText, activeFont, true);

		const button = new St.Widget({
			layout_manager: new Clutter.BinLayout(),
			style_class: 'widget-music-lyric-button',
			width: rowWidth,
			height: baseHeight + vPad * 2 + 2,
			can_focus: !isMessage && view.synced,
			reactive: !isMessage && view.synced,
			track_hover: !isMessage && view.synced,
			x_expand: false,
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.START,
			style: `padding: ${vPad}px ${hPad}px;`,
		});

		const label = new St.Label({
			style_class: 'widget-music-lyric-line',
			text: plainText,
			width: labelWidth,
			height: baseHeight,
			x_expand: true,
			y_expand: true,
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.CENTER,
			reactive: false,
			style: `font-size: ${lyricFont}px; color: ${colors.foreground};`,
		});

		label.clutter_text.use_markup = true;
		label.clutter_text.line_wrap = true;
		label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
		label.clutter_text.line_alignment = Pango.Alignment.CENTER;
		label.clutter_text.set_markup(plainMarkup);

		button.add_child(label);

		const wordJoiner = lineData?.wordJoiner ?? ' ';
		const preparedWords = Array.isArray(lineData?.words) && lineData.words.length > 0
			? lineData.words.map(w => ({
				escaped: GLib.markup_escape_text(w.text, -1),
				startMs: w.startMs,
				endMs: w.endMs,
				duration: Math.max(80, w.endMs - w.startMs),
			}))
			: null;

		const row = {
			button,
			label,
			data: lineData,
			plainMarkup,
			lastMarkup: plainMarkup,
			wordJoiner,
			preparedWords,
			allDimMarkup: preparedWords
				? preparedWords.map(w => `<span foreground="${dimHex}">${w.escaped}</span>`).join(wordJoiner)
				: plainMarkup,
			allBrightMarkup: preparedWords
				? preparedWords.map(w => `<span foreground="${brightHex}">${w.escaped}</span>`).join(wordJoiner)
				: plainMarkup,
			baseHeight,
			boldHeight,
			activeHeight,
			appliedHeight: baseHeight,
			hovered: false,
			stateKind: 'future',
		};

		if (!isMessage && view.synced) {
			const activate = () => {
				if (view._editMode) return;
				view._manualScrollUntil = 0;
				view._snapPending = false;
				view._onLyricClicked?.(index);
			};

			button.connectObject(
				'enter-event', () => {
					row.hovered = true;
					if (row.stateKind !== 'active') styleLineState(index, row.stateKind);
					return Clutter.EVENT_PROPAGATE;
				},
				'leave-event', () => {
					row.hovered = false;
					if (row.stateKind !== 'active') styleLineState(index, row.stateKind);
					return Clutter.EVENT_PROPAGATE;
				},
				'captured-event', (_src, event) => {
					if (view._editMode) return Clutter.EVENT_PROPAGATE;
					const type = event.type();
					if ((type === Clutter.EventType.BUTTON_PRESS && event.get_button() === 1) ||
						type === Clutter.EventType.TOUCH_BEGIN) {
						activate();
						return Clutter.EVENT_STOP;
					};
					return Clutter.EVENT_PROPAGATE;
				},
				'key-press-event', (_src, event) => {
					const sym = event.get_key_symbol();
					if (!view._editMode && [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(sym)) {
						activate();
						return Clutter.EVENT_STOP;
					};
					return Clutter.EVENT_PROPAGATE;
				},
				button
			);
		};

		return row;
	};

	view.setLyrics = function (entries, {synced = false, isMessage = false} = {}) {
		view.list.destroy_all_children();
		view.lines = [];
		view.lineEntries = Array.isArray(entries) ? entries : [];
		view.synced = Boolean(synced);
		view.isMessage = Boolean(isMessage);
		view.activeIndex = -1;
		view._snapPending = true;
		view._needsCenter = true;
		view._relayoutPending = false;
		view._manualScrollUntil = 0;

		const viewportH = Math.max(60, height - pad * 2 - headerBtnSize - (view.footer.visible ? footerFont + 14 : 8));
		updateFooterText();

		if (isMessage) {
			const msgHeight = measureTextHeight(view.lineEntries[0]?.text ?? '', lyricFont, false) + vPad * 2;
			view.list.add_child(new St.Widget({height: Math.max(4, Math.round((viewportH - msgHeight) / 2))}));
		} else if (synced) {
			view.list.add_child(new St.Widget({height: Math.max(6, Math.round(viewportH * 0.12))}));
		};

		for (let i = 0; i < view.lineEntries.length; i++) {
			const row = createRow(view.lineEntries[i], i, isMessage);
			view.lines.push(row);
			view.list.add_child(row.button);
			const initialState = isMessage ? 'message' : synced ? (i === 0 ? 'next' : i === 1 ? 'near' : 'future') : 'plain';
			styleLineState(i, initialState);
		};

		if (!isMessage && synced) {
			view.list.add_child(new St.Widget({height: Math.max(36, Math.round(viewportH * 0.68))}));
		};

		const adjustment = bindAdjustment();
		if (adjustment) {
			adjustment.remove_transition?.('value');
			adjustment.value = 0;
		};
	};

	view.setMessage = function (kind) {
		const msg = kind === 'loading'
			? _('Loading lyrics…')
			: kind === 'idle'
				? _('Play a song to view synced lyrics')
				: _('No lyrics found for this track');
		view.setLyrics([{text: msg, timeMs: null, words: null}], {synced: false, isMessage: true});
	};

	view.centerActive = function () {
		const adjustment = bindAdjustment();
		if (!adjustment || adjustment.page_size <= 0) {
			view._needsCenter = true;
			scheduleCenter();
			return;
		};

		if (GLib.get_monotonic_time() < view._manualScrollUntil) {
			view._snapPending = false;
			view._needsCenter = false;
			return;
		};

		const row = view.lines[view.activeIndex];
		let target = 0;

		if (row) {
			const box = row.button.get_allocation_box();
			if (box.y2 <= box.y1 || view._relayoutPending) {
				view._needsCenter = true;
				scheduleCenter();
				return;
			};

			const topAnchor = Math.round(adjustment.page_size * 0.22);
			target = box.y1 - topAnchor;
		};

		target = Math.max(0, Math.min(target, Math.max(0, adjustment.upper - adjustment.page_size)));
		const snap = view._snapPending;
		view._snapPending = false;
		view._needsCenter = false;

		if (snap) {
			adjustment.remove_transition?.('value');
			adjustment.value = target;
		} else if (Math.abs(adjustment.value - target) >= 1) {
			adjustment.ease(target, {duration: 280, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
		};
	};

	view.syncPlayback = function (index, positionMs) {
		const changed = index !== view.activeIndex;
		if (changed) {
			const prev = view.activeIndex;
			view.activeIndex = index;

			const touched = new Set();
			if (prev === -1) {
				for (let k = 0; k <= 2 && k < view.lines.length; k++) touched.add(k);
			};
			for (let k = prev - 6; k <= prev + 7; k++) {
				if (k >= 0 && k < view.lines.length) touched.add(k);
			};
			for (let k = index - 6; k <= index + 7; k++) {
				if (k >= 0 && k < view.lines.length) touched.add(k);
			};
			let resized = false;
			for (const i of touched) {
				if (styleLineState(i, stateForOffset(i - index))) resized = true;
			};

			view._needsCenter = true;
			if (resized) {
				view._relayoutPending = true;
				view.list.queue_relayout();
			};
			if (view.mode) {
				if (resized) {
					scheduleCenter();
				} else {
					view.centerActive();
				};
			};
		} else if (view._needsCenter && view.mode) {
			view.centerActive();
		};

		if (view.mode && view.synced && index >= 0 && index < view.lines.length) {
			const activeRow = view.lines[index];
			const markup = formatWordAnimatedMarkup(activeRow, positionMs, brightRgb, dimRgb, brightHex, dimHex);
			if (activeRow.lastMarkup !== markup) {
				activeRow.lastMarkup = markup;
				activeRow.label.clutter_text.set_markup(markup);
			};
		};
	};

	view.setMode = function (enabled) {
		const next = Boolean(enabled);
		if (next === view.mode) return false;
		view.mode = next;
		view.actor.visible = next;
		if (next) {
			view._manualScrollUntil = 0;
			view._snapPending = true;
			view._needsCenter = true;
			view.actor.queue_relayout();
			view.centerActive();
		};
		return true;
	};

	view.destroy = function () {
		if (view._retryCenterId) {
			GLib.Source.remove(view._retryCenterId);
			view._retryCenterId = 0;
		};
		view._boundAdjustment?.disconnectObject(view.scroll);
		view._boundAdjustment = null;
		view.list?.disconnectObject(view.list);
		view.scroll?.disconnectObject(view.scroll);
		view.lines = [];
		view.lineEntries = [];
		view.fontDescs?.clear();
		view._onLyricClicked = null;
	};

	view.setMessage('idle');
	return view;
};
