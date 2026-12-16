import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {
	HORIZONTAL,
	VERTICAL,
	createBlurEffect,
	setScrollViewChild,
} from '../../compatibility.js';
import {ease} from '../../utils/animation.js';
import {setButtonStyle} from '../../utils/buttonStyle.js';
import {cssColorToRgba, parseCssColor} from '../../utils/colors.js';
import {clipRounded} from '../../utils/roundedClip.js';
import {surfaceStyle} from '../../utils/widget.js';
import {
	MAX_TASK_ENTRY_CHARS,
	MAX_TASK_WORDS,
	analyzeTaskWords,
	circleSizeStyle,
	darkenPopupBackground,
	escapePangoText,
} from './helpers.js';

const POPUP_OPEN_MS = 170;
const POPUP_CLOSE_MS = 130;

function textOnAccentColor(hex) {
	const {r, g, b} = parseCssColor(hex);
	const lum = 0.299 * r + 0.587 * g + 0.114 * b;
	return lum > 0.55 ? 'rgba(30,30,30,0.92)' : 'rgba(255,255,255,0.95)';
}

function measureWrappedTextHeight(text, widthPx, fontSizePx) {
	const ctx = PangoCairo.font_map_get_default().create_context();
	const layout = Pango.Layout.new(ctx);
	layout.set_width(Math.max(40, widthPx) * Pango.SCALE);
	layout.set_wrap(Pango.WrapMode.WORD_CHAR);
	layout.set_font_description(Pango.FontDescription.from_string(`Sans ${fontSizePx}px`));
	layout.set_text(String(text || ' '), -1);
	const [, height] = layout.get_pixel_size();
	return Math.max(fontSizePx + 6, height + 8);
}

function createCircleIconButton({iconName, iconSize, buttonSize, iconColor, accessibleName, baseBg = 'transparent', hoverBg}) {
	const button = new St.Button({
		style_class: 'widget-action-button widget-todo-popup-icon-button',
		child: new St.Icon({
			icon_name: iconName,
			icon_size: iconSize,
			style: `color: ${iconColor};`,
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
		}),
		reactive: true,
		can_focus: true,
		x_expand: false,
		y_expand: false,
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
		accessible_name: accessibleName,
		style: `${baseBg !== 'transparent' ? `background-color: ${baseBg}; ` : ''}${circleSizeStyle(buttonSize)}`,
	});
	setButtonStyle(button, button.style, hoverBg);
	return button;
}

function bindPopupButton(button, callback, owner) {
	const trigger = () => {
		if (button.reactive === false) {
			return false;
		}
		callback();
		return true;
	};
	button.connectObject(
		'captured-event', (_actor, event) => {
			const eventType = event.type();
			if (eventType === Clutter.EventType.BUTTON_PRESS) {
				if (event.get_button() !== 1) {
					return Clutter.EVENT_PROPAGATE;
				}
				return trigger() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
			}
			if (eventType === Clutter.EventType.TOUCH_BEGIN) {
				return trigger() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
			}
			return Clutter.EVENT_PROPAGATE;
		},
		'key-press-event', (_actor, event) => {
			const sym = event.get_key_symbol();
			if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
				return trigger() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
			}
			return Clutter.EVENT_PROPAGATE;
		},
		owner
	);
}

export class TodoPopup {
	constructor() {
		this._overlay = null;
		this._cardContainer = null;
		this._closingOverlays = new Set();
		this._scrollIdleId = 0;
		this._focusActor = null;
	}

	get isOpen() {
		return Boolean(this._overlay);
	}

	openView({task, theme, onDelete}) {
		if (!task) return;
		this._open({mode: 'view', task, theme, onDelete});
	}

	openCompose({theme, onSave}) {
		this._open({mode: 'compose', theme, onSave});
	}

	close(immediate = false) {
		if (this._scrollIdleId) {
			GLib.Source.remove(this._scrollIdleId);
			this._scrollIdleId = 0;
		}
		if (immediate && this._closingOverlays.size > 0) {
			for (const closing of [...this._closingOverlays]) {
				this._closingOverlays.delete(closing);
				closing.destroy();
			}
		}
		const overlay = this._overlay;
		const cardContainer = this._cardContainer;
		const focusActor = this._focusActor;
		this._overlay = null;
		this._cardContainer = null;
		this._focusActor = null;
		if (!overlay) return;

		global.stage.disconnectObject(overlay);
		Main.overview.disconnectObject(overlay);
		Main.layoutManager.disconnectObject(overlay);

		const currentFocus = global.stage.get_key_focus();
		if (currentFocus && (currentFocus === focusActor || overlay.contains(currentFocus))) {
			global.stage.set_key_focus(null);
		}

		if (immediate || !cardContainer || !overlay.get_stage()) {
			overlay.destroy();
			return;
		}

		overlay.reactive = false;
		cardContainer.reactive = false;
		this._closingOverlays.add(overlay);
		overlay.connectObject('destroy', () => {
			this._closingOverlays.delete(overlay);
		}, overlay);

		cardContainer.remove_all_transitions();
		cardContainer.set_pivot_point(0.5, 0.5);
		ease(cardContainer, {
			opacity: 0,
			scale_x: 0.94,
			scale_y: 0.94,
			translation_y: 6,
			duration: POPUP_CLOSE_MS,
			mode: Clutter.AnimationMode.EASE_IN_QUAD,
			onComplete: () => {
				if (this._closingOverlays.delete(overlay)) {
					overlay.destroy();
				}
			},
		});
	}

	_open({mode, task = null, theme = {}, onDelete = null, onSave = null}) {
		this.close(true);

		const monitor = Main.layoutManager.primaryMonitor ?? Main.layoutManager.monitors?.[0];
		if (!monitor) return;

		const accentHex = theme.accent || '#3584e4';
		const accentRgb = parseCssColor(accentHex);
		const accentBytes = `${Math.round(accentRgb.r * 255)},${Math.round(accentRgb.g * 255)},${Math.round(accentRgb.b * 255)}`;
		const textColor = theme.text || (theme.dark ? '#ffffff' : '#241f31');
		const mutedColor = theme.muted || cssColorToRgba(textColor, 0.62);
		const popupRadius = Math.min(28, Math.max(14, Number(theme.radius) || 22));
		const strokeInset = theme.stroke !== false ? 1 : 0;

		const cardWidth = Math.min(540, Math.max(300, Math.round(monitor.width * 0.36)), monitor.width - 48);
		const padH = 20;
		const padV = 18;
		const contentWidth = Math.max(200, cardWidth - padH * 2 - strokeInset * 2);
		const bodyFont = 14;
		const maxScrollHeight = Math.min(340, Math.max(140, Math.round(monitor.height * 0.42)));

		const overlay = new St.Widget({
			style_class: 'widget-todo-popup-backdrop',
			reactive: true,
			can_focus: false,
			x: monitor.x,
			y: monitor.y,
			width: monitor.width,
			height: monitor.height,
			layout_manager: new Clutter.FixedLayout(),
		});
		this._overlay = overlay;

		const cardContainer = new St.Widget({
			layout_manager: new Clutter.BinLayout(),
			clip_to_allocation: true,
			reactive: true,
			width: cardWidth,
		});
		this._cardContainer = cardContainer;

		if (theme.blur) {
			try {
				const blurBg = new St.Widget({
					x_expand: true,
					y_expand: true,
					x_align: Clutter.ActorAlign.FILL,
					y_align: Clutter.ActorAlign.FILL,
				});
				cardContainer.add_child(blurBg);

				blurBg.add_effect(createBlurEffect({
					brightness: theme.bms?.enabled ? (theme.bms.brightness ?? 1) : 1,
					radius: theme.bms?.enabled ? Math.max(18, theme.bms.radius ?? 22) : 22,
					mode: Shell.BlurMode.BACKGROUND,
				}));
				if (strokeInset > 0) {
					clipRounded(blurBg, popupRadius, strokeInset);
				} else {
					clipRounded(cardContainer, popupRadius);
				}
			} catch {
			}
		}

		const popupBg = darkenPopupBackground(
			theme.background || (theme.dark ? '#242424' : '#ffffff')
		);
		const cardSurface = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget widget-todo-popup',
			style: `${surfaceStyle({...theme, background: popupBg, radius: popupRadius})} padding: ${padV}px ${padH}px; spacing: 14px;`,
			x_expand: true,
			y_expand: true,
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.FILL,
			can_focus: true,
		});
		cardContainer.add_child(cardSurface);

		const header = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			style: 'spacing: 10px;',
		});
		const headerLeft = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			style: 'spacing: 8px;',
		});
		headerLeft.add_child(new St.Icon({
			icon_name: 'view-list-symbolic',
			icon_size: 16,
			style: `color: ${accentHex};`,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		headerLeft.add_child(new St.Label({
			style_class: 'widget-todo-title',
			text: mode === 'compose' ? _('New Task') : _('Task'),
			style: `font-size: 14px; color: ${textColor};`,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		header.add_child(headerLeft);

		const headerActions = new St.BoxLayout({
			...HORIZONTAL,
			y_align: Clutter.ActorAlign.CENTER,
			style: 'spacing: 6px;',
		});

		if (mode === 'view' && onDelete) {
			const deleteButton = createCircleIconButton({
				iconName: 'user-trash-symbolic',
				iconSize: 15,
				buttonSize: 30,
				iconColor: textColor,
				accessibleName: _('Delete task'),
				baseBg: cssColorToRgba(textColor, 0.08),
				hoverBg: 'rgba(230, 45, 66, 0.28)',
			});
			bindPopupButton(deleteButton, () => {
				if (!this._overlay) return;
				onDelete();
				this.close();
			}, overlay);
			headerActions.add_child(deleteButton);
		}

		const closeButton = createCircleIconButton({
			iconName: 'window-close-symbolic',
			iconSize: 15,
			buttonSize: 30,
			iconColor: textColor,
			accessibleName: _('Close'),
			baseBg: cssColorToRgba(textColor, 0.08),
			hoverBg: cssColorToRgba(textColor, 0.16),
		});
		bindPopupButton(closeButton, () => this.close(), overlay);
		headerActions.add_child(closeButton);
		header.add_child(headerActions);
		cardSurface.add_child(header);

		if (mode === 'view') {
			this._buildViewBody(cardSurface, {
				task,
				contentWidth,
				bodyFont,
				maxScrollHeight,
				textColor,
				mutedColor,
				accentBytes,
				accentHex,
			});
			this._focusActor = cardSurface;
		} else {
			this._focusActor = this._buildComposeBody(cardSurface, {
				overlay,
				contentWidth,
				bodyFont,
				maxScrollHeight,
				textColor,
				mutedColor,
				accentBytes,
				accentHex,
				onSave,
			});
		}

		overlay.add_child(cardContainer);
		Main.uiGroup.add_child(overlay);

		const reposition = () => {
			if (!this._overlay) return;
			const m = Main.layoutManager.primaryMonitor ?? Main.layoutManager.monitors?.[0];
			if (!m) return;
			if (overlay.x !== m.x || overlay.y !== m.y) {
				overlay.set_position(m.x, m.y);
			}
			if (overlay.width !== m.width || overlay.height !== m.height) {
				overlay.set_size(m.width, m.height);
			}
			const [, natHeight] = cardContainer.get_preferred_height(cardWidth);
			const cardHeight = Math.min(m.height - 64, Math.max(120, natHeight));
			const nextX = Math.round((m.width - cardWidth) / 2);
			const nextY = Math.round((m.height - cardHeight) / 2);
			if (cardContainer.x !== nextX || cardContainer.y !== nextY) {
				cardContainer.set_position(nextX, nextY);
			}
		};
		reposition();

		cardContainer.connectObject(
			'button-press-event', () => Clutter.EVENT_STOP,
			'notify::height', reposition,
			overlay
		);
		overlay.connectObject('button-press-event', () => {
			this.close();
			return Clutter.EVENT_STOP;
		}, overlay);
		global.stage.connectObject('captured-event', (_stage, event) => {
			if (!this._overlay || event.type() !== Clutter.EventType.KEY_PRESS) {
				return Clutter.EVENT_PROPAGATE;
			}
			if (event.get_key_symbol() === Clutter.KEY_Escape) {
				this.close();
				return Clutter.EVENT_STOP;
			}
			return Clutter.EVENT_PROPAGATE;
		}, overlay);
		Main.overview.connectObject('showing', () => this.close(true), overlay);
		Main.layoutManager.connectObject('monitors-changed', reposition, overlay);

		cardContainer.set_pivot_point(0.5, 0.5);
		cardContainer.opacity = 0;
		cardContainer.scale_x = 0.94;
		cardContainer.scale_y = 0.94;
		cardContainer.translation_y = 8;
		ease(cardContainer, {
			opacity: 255,
			scale_x: 1,
			scale_y: 1,
			translation_y: 0,
			duration: POPUP_OPEN_MS,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
		});

		if (this._focusActor) {
			if (typeof this._focusActor.grab_key_focus === 'function') {
				this._focusActor.grab_key_focus();
			} else {
				global.stage.set_key_focus(this._focusActor);
			}
		}
	}

	_buildViewBody(cardSurface, {task, contentWidth, bodyFont, maxScrollHeight, textColor, mutedColor, accentBytes, accentHex}) {
		const scrollWidth = Math.max(120, contentWidth);
		const textWidth = Math.max(100, scrollWidth - 10);
		const measuredHeight = measureWrappedTextHeight(task.text, textWidth, bodyFont);
		const scrollHeight = Math.min(maxScrollHeight, Math.max(52, measuredHeight));

		const scrollView = new St.ScrollView({
			style_class: 'vfade widget-todo-popup-scroll',
			x_expand: true,
			y_expand: false,
			height: scrollHeight,
			enable_mouse_scrolling: true,
		});
		scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);

		const textWrap = new St.BoxLayout({
			...VERTICAL,
			x_expand: true,
			style: 'padding: 2px 4px;',
		});
		const escaped = escapePangoText(task.text);
		const fullLabel = new St.Label({
			style_class: task.done ? 'widget-todo-task-done' : 'widget-todo-task-text',
			x_expand: true,
			width: textWidth,
			style: `font-size: ${bodyFont}px; color: ${task.done ? mutedColor : textColor};`,
		});
		fullLabel.clutter_text.use_markup = true;
		fullLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
		fullLabel.clutter_text.line_wrap = true;
		fullLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		fullLabel.clutter_text.set_markup(task.done ? `<s>${escaped}</s>` : escaped);

		textWrap.add_child(fullLabel);
		setScrollViewChild(scrollView, textWrap);
		cardSurface.add_child(scrollView);

		const wordTotal = analyzeTaskWords(task.text).words;
		const footer = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			style: 'spacing: 8px;',
		});
		const statusText = task.done ? _('Completed') : _('Active');
		footer.add_child(new St.Label({
			style_class: 'widget-todo-popup-badge',
			text: statusText,
			style: `font-size: 11px; color: ${task.done ? mutedColor : accentHex}; background-color: ${task.done ? cssColorToRgba(textColor, 0.08) : `rgba(${accentBytes}, 0.16)`};`,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		footer.add_child(new St.Widget({x_expand: true}));
		footer.add_child(new St.Label({
			style_class: 'widget-todo-word-count',
			text: _('%s/%s words').replace('%s', String(wordTotal)).replace('%s', String(MAX_TASK_WORDS)),
			style: `font-size: 11px; color: ${mutedColor};`,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		cardSurface.add_child(footer);
	}

	_buildComposeBody(cardSurface, {overlay, contentWidth, bodyFont, maxScrollHeight, textColor, mutedColor, accentBytes, accentHex, onSave}) {
		const boxHeight = Math.min(maxScrollHeight, 220);
		const inputBg = `background-color: ${cssColorToRgba(textColor, 0.07)};`;
		const inputBorder = `border: 1.5px solid rgba(${accentBytes}, 0.72);`;
		const inputFrame = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget-todo-popup-input-box',
			x_expand: true,
			reactive: true,
			style: `${inputBg} ${inputBorder} border-radius: 14px; padding: 10px 12px;`,
		});

		const entryWidth = Math.max(140, contentWidth - 32);
		const scrollView = new St.ScrollView({
			style_class: 'vfade widget-todo-popup-scroll',
			x_expand: true,
			y_expand: false,
			height: boxHeight,
			enable_mouse_scrolling: true,
		});
		scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);

		const entryHolder = new St.BoxLayout({
			...VERTICAL,
			x_expand: true,
			y_expand: true,
		});
		const taskEntry = new St.Entry({
			style_class: 'widget-todo-entry widget-todo-popup-entry',
			hint_text: _('Write a task…'),
			can_focus: true,
			x_expand: true,
			width: entryWidth,
			style: `color: ${textColor}; font-size: ${bodyFont}px;`,
		});
		taskEntry.clutter_text.single_line_mode = false;
		taskEntry.clutter_text.line_wrap = true;
		taskEntry.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		if ('max_length' in taskEntry.clutter_text) {
			taskEntry.clutter_text.max_length = MAX_TASK_ENTRY_CHARS;
		}

		entryHolder.add_child(taskEntry);
		setScrollViewChild(scrollView, entryHolder);
		inputFrame.add_child(scrollView);
		cardSurface.add_child(inputFrame);

		inputFrame.connectObject('button-press-event', () => {
			if (typeof taskEntry.grab_key_focus === 'function') {
				taskEntry.grab_key_focus();
			} else {
				global.stage.set_key_focus(taskEntry);
			}
			return Clutter.EVENT_STOP;
		}, overlay);

		const footer = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			style: 'spacing: 10px;',
		});
		const wordCountLabel = new St.Label({
			style_class: 'widget-todo-word-count',
			text: _('%s/%s words').replace('%s', '0').replace('%s', String(MAX_TASK_WORDS)),
			style: `font-size: 11px; color: ${mutedColor};`,
			y_align: Clutter.ActorAlign.CENTER,
		});
		footer.add_child(wordCountLabel);
		footer.add_child(new St.Widget({x_expand: true}));

		const saveIconColor = textOnAccentColor(accentHex);
		const saveContent = new St.BoxLayout({
			...HORIZONTAL,
			y_align: Clutter.ActorAlign.CENTER,
			style: 'spacing: 6px;',
		});
		saveContent.add_child(new St.Icon({
			icon_name: 'object-select-symbolic',
			icon_size: 14,
			style: `color: ${saveIconColor};`,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		saveContent.add_child(new St.Label({
			text: _('Add Task'),
			style: `color: ${saveIconColor}; font-size: 12px; font-weight: 700;`,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		const saveButton = new St.Button({
			style_class: 'widget-action-button widget-todo-popup-save',
			child: saveContent,
			reactive: true,
			can_focus: true,
			y_align: Clutter.ActorAlign.CENTER,
			accessible_name: _('Save task'),
			style: `background-color: ${accentHex}; border-radius: 9999px; padding: 7px 14px;`,
		});
		setButtonStyle(saveButton, saveButton.style);
		footer.add_child(saveButton);
		cardSurface.add_child(footer);

		let updatingEntry = false;
		const syncComposerState = () => {
			const analysis = analyzeTaskWords(taskEntry.text);
			if (analysis.exceeded && !updatingEntry) {
				updatingEntry = true;
				try {
					const prevPos = taskEntry.clutter_text.get_cursor_position();
					const nextPos = prevPos < 0 ? -1 : Math.min(prevPos, analysis.clamped.length);
					taskEntry.text = analysis.clamped;
					taskEntry.clutter_text.set_cursor_position(nextPos);
				} finally {
					updatingEntry = false;
				}
			}
			const atLimit = analysis.words >= MAX_TASK_WORDS;
			wordCountLabel.text = (atLimit ? _('%s/%s max') : _('%s/%s words'))
				.replace('%s', String(analysis.words))
				.replace('%s', String(MAX_TASK_WORDS));
			wordCountLabel.style = `font-size: 11px; color: ${atLimit ? accentHex : mutedColor};`;

			const hasText = analysis.clamped.trim().length > 0;
			saveButton.reactive = hasText;
			saveButton.opacity = hasText ? 255 : 130;

			const cursorPos = taskEntry.clutter_text.get_cursor_position();
			const atEnd = cursorPos < 0 || cursorPos >= analysis.clamped.length;
			if (atEnd && !this._scrollIdleId) {
				this._scrollIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
					this._scrollIdleId = 0;
					const adj = scrollView.vadjustment ?? scrollView.vscroll?.adjustment;
					if (adj) {
						adj.set_value(Math.max(0, adj.upper - adj.page_size));
					}
					return GLib.SOURCE_REMOVE;
				});
			}
		};

		const submit = () => {
			if (!this._overlay) return;
			const {clamped} = analyzeTaskWords(taskEntry.text.trim());
			const text = clamped.trim();
			if (!text) return;
			onSave?.(text);
			this.close();
		};

		syncComposerState();
		taskEntry.clutter_text.connectObject('text-changed', () => {
			if (!updatingEntry) syncComposerState();
		}, overlay);
		taskEntry.clutter_text.connectObject('key-press-event', (_actor, event) => {
			const sym = event.get_key_symbol();
			if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_ISO_Enter) {
				if (event.get_state() & Clutter.ModifierType.SHIFT_MASK) {
					return Clutter.EVENT_PROPAGATE;
				}
				submit();
				return Clutter.EVENT_STOP;
			}
			return Clutter.EVENT_PROPAGATE;
		}, overlay);
		bindPopupButton(saveButton, submit, overlay);

		return taskEntry;
	}
}
