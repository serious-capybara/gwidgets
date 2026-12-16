import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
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

function toClutterColor(cssColor, alphaOverride = null) {
	const ColorClass = Cogl.Color ?? Clutter.Color;
	if (!ColorClass) return null;
	const {r, g, b, a} = parseCssColor(cssColor);
	const alpha = alphaOverride === null ? a : alphaOverride;
	return new ColorClass({
		red: Math.round(r * 255),
		green: Math.round(g * 255),
		blue: Math.round(b * 255),
		alpha: Math.round(Math.max(0, Math.min(1, alpha)) * 255),
	});
}

function applySelectionColors(clutterText, accentHex, textColor) {
	try {
		const selBg = toClutterColor(accentHex, 0.42);
		const selFg = toClutterColor(textColor, 1);
		if (selBg) clutterText.set_selection_color(selBg);
		if (selFg) clutterText.set_selected_text_color(selFg);
	} catch {
	}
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

	openView({task, theme, onEdit = null, onDelete = null}) {
		if (!task) return;
		this._open({mode: 'view', task, theme, onEdit, onDelete});
	}

	openCompose({theme, initialText = '', title = null, submitLabel = null, onSave}) {
		this._open({mode: 'compose', theme, initialText, title, submitLabel, onSave});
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

	_open({mode, task = null, theme = {}, initialText = '', title = null, submitLabel = null, onEdit = null, onDelete = null, onSave = null}) {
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
			style: `${surfaceStyle({...theme, padding: null, background: popupBg, radius: popupRadius})} padding: ${padV}px ${padH}px; spacing: 14px;`,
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
			text: title || (mode === 'compose' ? _('New Task') : _('Task')),
			style: `font-size: 14px; color: ${textColor};`,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		header.add_child(headerLeft);

		const headerActions = new St.BoxLayout({
			...HORIZONTAL,
			y_align: Clutter.ActorAlign.CENTER,
			style: 'spacing: 6px;',
		});

		if (mode === 'view' && onEdit) {
			const editButton = createCircleIconButton({
				iconName: 'document-edit-symbolic',
				iconSize: 15,
				buttonSize: 30,
				iconColor: textColor,
				accessibleName: _('Edit task'),
				baseBg: cssColorToRgba(textColor, 0.08),
				hoverBg: cssColorToRgba(textColor, 0.16),
			});
			bindPopupButton(editButton, () => {
				if (!this._overlay) return;
				this.openCompose({
					theme,
					initialText: task.text,
					title: _('Edit Task'),
					submitLabel: _('Save'),
					onSave: onEdit,
				});
			}, overlay);
			headerActions.add_child(editButton);
		}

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

		let viewControls = null;
		if (mode === 'view') {
			viewControls = this._buildViewBody(cardSurface, {
				overlay,
				task,
				contentWidth,
				bodyFont,
				maxScrollHeight,
				textColor,
				mutedColor,
				accentBytes,
				accentHex,
			});
			this._focusActor = viewControls.clutterText;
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
				initialText,
				submitLabel,
				onSave,
			});
		}

		overlay.add_child(cardContainer);
		Main.uiGroup.add_child(overlay);

		const syncViewHeight = () => {
			if (!viewControls) return;
			const [, natHeight] = viewControls.fullLabel.get_preferred_height(viewControls.textWidth);
			const nextHeight = Math.min(maxScrollHeight, Math.max(52, Math.ceil(natHeight) + 12));
			if (viewControls.scrollView.height !== nextHeight) {
				viewControls.scrollView.height = nextHeight;
			}
		};

		const reposition = () => {
			if (!this._overlay) return;
			syncViewHeight();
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
			const sym = event.get_key_symbol();
			if (sym === Clutter.KEY_Escape) {
				this.close();
				return Clutter.EVENT_STOP;
			}
			if (viewControls) {
				const ctrlHeld = Boolean(event.get_state() & Clutter.ModifierType.CONTROL_MASK);
				if (ctrlHeld && (sym === Clutter.KEY_c || sym === Clutter.KEY_C)) {
					const selected = viewControls.clutterText.get_selection?.() ?? '';
					if (selected) {
						St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, selected);
						return Clutter.EVENT_STOP;
					}
				}
				if (ctrlHeld && (sym === Clutter.KEY_a || sym === Clutter.KEY_A)) {
					viewControls.clutterText.set_selection(0, -1);
					return Clutter.EVENT_STOP;
				}
				if (!ctrlHeld && [Clutter.KEY_Up, Clutter.KEY_Down, Clutter.KEY_Page_Up, Clutter.KEY_Page_Down].includes(sym)) {
					const adj = viewControls.scrollView.vadjustment ?? viewControls.scrollView.vscroll?.adjustment;
					if (adj && adj.upper > adj.page_size) {
						const step = sym === Clutter.KEY_Page_Up || sym === Clutter.KEY_Page_Down
							? Math.max(40, adj.page_size * 0.85)
							: 28;
						const dir = sym === Clutter.KEY_Up || sym === Clutter.KEY_Page_Up ? -1 : 1;
						adj.set_value(Math.max(0, Math.min(adj.upper - adj.page_size, adj.value + dir * step)));
						return Clutter.EVENT_STOP;
					}
				}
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

	_buildViewBody(cardSurface, {overlay, task, contentWidth, bodyFont, maxScrollHeight, textColor, mutedColor, accentBytes, accentHex}) {
		const scrollWidth = Math.max(120, contentWidth);
		const textWidth = Math.max(100, scrollWidth - 26);

		const scrollView = new St.ScrollView({
			style_class: 'vfade widget-todo-popup-scroll',
			x_expand: true,
			y_expand: false,
			height: Math.min(maxScrollHeight, 120),
			reactive: true,
			enable_mouse_scrolling: true,
			overlay_scrollbars: false,
		});
		scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);

		const textWrap = new St.BoxLayout({
			...VERTICAL,
			x_expand: true,
			y_expand: false,
			y_align: Clutter.ActorAlign.START,
			style: 'padding: 2px 6px;',
		});
		const escaped = escapePangoText(task.text);
		const fullLabel = new St.Label({
			style_class: task.done ? 'widget-todo-task-done' : 'widget-todo-task-text',
			x_expand: true,
			y_expand: false,
			y_align: Clutter.ActorAlign.START,
			width: textWidth,
			reactive: true,
			can_focus: true,
			style: `font-size: ${bodyFont}px; color: ${task.done ? mutedColor : textColor};`,
		});
		const clutterText = fullLabel.clutter_text;
		clutterText.use_markup = true;
		clutterText.ellipsize = Pango.EllipsizeMode.NONE;
		clutterText.line_wrap = true;
		clutterText.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		clutterText.selectable = true;
		clutterText.editable = false;
		clutterText.reactive = true;
		clutterText.cursor_visible = false;
		clutterText.set_markup(task.done ? `<s>${escaped}</s>` : escaped);
		applySelectionColors(clutterText, accentHex, textColor);

		clutterText.connectObject('button-press-event', () => {
			if (typeof clutterText.grab_key_focus === 'function') {
				clutterText.grab_key_focus();
			} else {
				global.stage.set_key_focus(clutterText);
			}
			return Clutter.EVENT_PROPAGATE;
		}, overlay);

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

		return {scrollView, fullLabel, clutterText, textWidth};
	}

	_buildComposeBody(cardSurface, {overlay, contentWidth, bodyFont, maxScrollHeight, textColor, mutedColor, accentBytes, accentHex, initialText = '', submitLabel = null, onSave}) {
		const boxHeight = Math.min(maxScrollHeight, 232);
		const inputBg = `background-color: ${cssColorToRgba(textColor, 0.07)};`;
		const inputBorder = `border: 1.5px solid rgba(${accentBytes}, 0.72);`;
		const inputFrame = new St.BoxLayout({
			...VERTICAL,
			style_class: 'widget-todo-popup-input-box',
			x_expand: true,
			reactive: true,
			style: `${inputBg} ${inputBorder} border-radius: 14px; padding: 10px 12px;`,
		});

		const entryWidth = Math.max(140, contentWidth - 48);
		const scrollView = new St.ScrollView({
			style_class: 'vfade widget-todo-popup-scroll',
			x_expand: true,
			y_expand: false,
			height: boxHeight,
			reactive: true,
			enable_mouse_scrolling: true,
			overlay_scrollbars: false,
		});
		scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);

		const entryHolder = new St.BoxLayout({
			...VERTICAL,
			x_expand: true,
			y_expand: false,
			y_align: Clutter.ActorAlign.START,
		});
		const taskEntry = new St.Entry({
			style_class: 'widget-todo-entry widget-todo-popup-entry',
			hint_text: _('Write a task…'),
			can_focus: true,
			x_expand: true,
			y_expand: false,
			width: entryWidth,
			style: `color: ${textColor}; font-size: ${bodyFont}px;`,
		});
		taskEntry.clutter_text.single_line_mode = false;
		taskEntry.clutter_text.line_wrap = true;
		taskEntry.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		applySelectionColors(taskEntry.clutter_text, accentHex, textColor);
		if ('max_length' in taskEntry.clutter_text) {
			taskEntry.clutter_text.max_length = MAX_TASK_ENTRY_CHARS;
		}
		if (initialText) {
			taskEntry.text = initialText;
			taskEntry.clutter_text.set_cursor_position(0);
		}

		entryHolder.add_child(taskEntry);
		setScrollViewChild(scrollView, entryHolder);
		inputFrame.add_child(scrollView);
		cardSurface.add_child(inputFrame);

		inputFrame.connectObject('button-press-event', (_actor, event) => {
			const source = event.get_source?.();
			if (source && !(source === inputFrame || source === entryHolder || source === scrollView)) {
				return Clutter.EVENT_PROPAGATE;
			}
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
			text: submitLabel || _('Add Task'),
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
		const queueCursorScroll = () => {
			if (this._scrollIdleId) return;
			this._scrollIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
				this._scrollIdleId = 0;
				const adj = scrollView.vadjustment ?? scrollView.vscroll?.adjustment;
				if (!adj || adj.upper <= adj.page_size) {
					return GLib.SOURCE_REMOVE;
				}
				const cursorPos = taskEntry.clutter_text.get_cursor_position();
				const [ok, _cx, cy, lineH] = taskEntry.clutter_text.position_to_coords(cursorPos);
				if (ok) {
					const top = Math.max(0, cy + taskEntry.y - 4);
					const bottom = cy + taskEntry.y + Math.max(16, lineH) + 6;
					if (top < adj.value) {
						adj.set_value(top);
					} else if (bottom > adj.value + adj.page_size) {
						adj.set_value(Math.min(adj.upper - adj.page_size, bottom - adj.page_size));
					}
				}
				return GLib.SOURCE_REMOVE;
			});
		};

		const syncComposerState = (scrollToCursor = false) => {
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

			if (scrollToCursor) {
				queueCursorScroll();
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

		syncComposerState(false);
		taskEntry.clutter_text.connectObject(
			'text-changed', () => {
				if (!updatingEntry) syncComposerState(true);
			},
			'cursor-changed', () => {
				if (!updatingEntry) queueCursorScroll();
			},
			'key-press-event', (_actor, event) => {
				const sym = event.get_key_symbol();
				if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_ISO_Enter) {
					if (event.get_state() & Clutter.ModifierType.SHIFT_MASK) {
						return Clutter.EVENT_PROPAGATE;
					}
					submit();
					return Clutter.EVENT_STOP;
				}
				return Clutter.EVENT_PROPAGATE;
			},
			overlay
		);
		bindPopupButton(saveButton, submit, overlay);

		return taskEntry;
	}
}
