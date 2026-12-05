import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {surfaceStyle} from '../../utils/widget.js';
import {SUPPORTED_RATIOS} from '../../utils/widgetSize.js';
import {VERTICAL, HORIZONTAL, setScrollViewChild} from '../../compatibility.js';
import {setButtonStyle} from '../../utils/buttonStyle.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {getDataDir, loadJsonFromFileAsync, saveJsonToFile, safeStorageId} from '../../utils/storage.js';
import {parseCssColor, cssColorToRgba} from '../../utils/colors.js';

export const type = 'todo';
export const label = 'Task';
export const stylesheet = 'widgets/todo/stylesheet.css';
export const defaultSize = '4:3';
export const supportedSizes = SUPPORTED_RATIOS;

const DEFAULT_TASKS = [
	{text: 'Make tea', done: false},
	{text: 'Make cake', done: false},
	{text: 'Linux os', done: false},
];

const defaultTaskText = text => ({
	'Make tea': _('Make tea'),
	'Make cake': _('Make cake'),
	'Linux os': _('Linux os'),
}[text] ?? text);

function textOnAccentColor(hex) {
	const {r, g, b} = parseCssColor(hex);
	const lum = 0.299 * r + 0.587 * g + 0.114 * b;
	return lum > 0.55 ? 'rgba(30,30,30,0.92)' : 'rgba(255,255,255,0.95)';
}

function layoutMetrics(_sizeKey, width, height) {
	const aspect = width / Math.max(1, height);
	const bodyPad = Math.min(width, height) < 130 ? 12 : Math.min(width, height) < 185 ? 20 : 30;
	if (width >= 320 && aspect >= 1.55) {
		const scale = Math.max(0.72, Math.min(1.65, width / 460, height / 220));
		const px = v => Math.max(1, Math.round(v * scale));
		return {
			mode: 'medium',
			bodyPadding: bodyPad,
			leftColWidth: px(106),
			titleFont: px(19),
			countFont: px(34),
			addBtnSize: px(36),
			addIconSize: px(18),
			rowRadius: px(12),
			rowPadV: px(9),
			rowPadH: px(12),
			rowGap: px(8),
			textFont: px(14),
			checkSize: px(18),
			checkIconSize: px(12),
			delSize: px(24),
			delIconSize: px(14),
			confirmSize: px(26),
		};
	}

	if (width < 165 || height < 165) {
		const s = Math.max(0.48, Math.min(width, height) / 160);
		return {
			mode: 'small',
			bodyPadding: bodyPad,
			leftColWidth: 0,
			titleFont: Math.max(9, Math.round(14 * s)),
			countFont: Math.max(8, Math.round(11 * s)),
			addBtnSize: Math.max(16, Math.round(26 * s)),
			addIconSize: Math.max(10, Math.round(14 * s)),
			rowRadius: Math.max(6, Math.round(10 * s)),
			rowPadV: Math.max(3, Math.round(6 * s)),
			rowPadH: Math.max(5, Math.round(9 * s)),
			rowGap: Math.max(3, Math.round(6 * s)),
			textFont: Math.max(8, Math.round(12 * s)),
			checkSize: Math.max(11, Math.round(15 * s)),
			checkIconSize: Math.max(7, Math.round(10 * s)),
			delSize: Math.max(14, Math.round(20 * s)),
			delIconSize: Math.max(9, Math.round(12 * s)),
			confirmSize: Math.max(16, Math.round(22 * s)),
		};
	}

	if (height >= 290 && width >= 260) {
		const s = Math.max(1, Math.min(1.45, Math.min(width, height) / 360));
		const px = v => Math.round(v * s);
		return {
			mode: 'large',
			bodyPadding: bodyPad,
			leftColWidth: 0,
			titleFont: px(22),
			countFont: px(13),
			addBtnSize: px(36),
			addIconSize: px(18),
			rowRadius: px(14),
			rowPadV: px(10),
			rowPadH: px(14),
			rowGap: px(8),
			textFont: px(15),
			checkSize: px(20),
			checkIconSize: px(13),
			delSize: px(26),
			delIconSize: px(15),
			confirmSize: px(28),
		};
	}

	return {
		mode: 'small',
		bodyPadding: bodyPad,
		leftColWidth: 0,
		titleFont: 16,
		countFont: 12,
		addBtnSize: 30,
		addIconSize: 16,
		rowRadius: 11,
		rowPadV: 8,
		rowPadH: 11,
		rowGap: 7,
		textFont: 13,
		checkSize: 16,
		checkIconSize: 11,
		delSize: 22,
		delIconSize: 13,
		confirmSize: 24,
	};
}

export function style(theme) {
	return surfaceStyle(theme);
}

export function render({body, widget, theme, sizeForWidget, isPreview = false}) {
	const accentHex = theme.accent || '#3584e4';
	const accentRgb = parseCssColor(accentHex);
	const accentBytes = `${Math.round(accentRgb.r * 255)},${Math.round(accentRgb.g * 255)},${Math.round(accentRgb.b * 255)}`;
	const accentStyle = `color: ${accentHex};`;
	const textColor = theme.text;
	const mutedColor = theme.muted || cssColorToRgba(textColor, 0.62);
	const rowBg = `background-color: ${cssColorToRgba(textColor, 0.08)};`;
	const addBtnBg = `background-color: rgba(${accentBytes}, 0.18);`;
	const addBtnHoverBg = `rgba(${accentBytes}, 0.30)`;
	const entryBorder = `border: 1.5px solid rgba(${accentBytes}, 0.72);`;

	const sizeKey = widget?.size ?? 'medium';
	const [refW, refH] = sizeForWidget ? sizeForWidget(widget) : [288, 216];
	const m = layoutMetrics(sizeKey, refW, refH);
	const bodyPadding = m.bodyPadding ?? 30;
	const listWidth = m.mode === 'medium'
		? Math.max(80, refW - bodyPadding - m.leftColWidth - 12)
		: Math.max(48, refW - bodyPadding);

	const todosFilePath = GLib.build_filenamev([
		getDataDir('todos'),
		`todo-${safeStorageId(widget?.id)}.json`,
	]);

	let tasks = DEFAULT_TASKS.map(t => ({...t, text: defaultTaskText(t.text)}));
	const cancellable = new Gio.Cancellable();
	const state = {entryVisible: false, scrollIdleId: 0};

	const mainBox = new St.BoxLayout({
		...(m.mode === 'medium' ? HORIZONTAL : VERTICAL),
		x_expand: true,
		y_expand: true,
	});
	body.add_child(mainBox);

	const addButton = new St.Button({
		style_class: 'widget-action-button widget-action-button-accent widget-todo-add-button',
		child: new St.Icon({
			icon_name: 'list-add-symbolic',
			icon_size: m.addIconSize,
			style: accentStyle,
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
		}),
		reactive: false,
		can_focus: false,
		x_expand: false,
		y_expand: false,
		x_align: m.mode === 'medium' ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
		y_align: Clutter.ActorAlign.CENTER,
		accessible_name: _('Add task'),
		style: `${addBtnBg} width: ${m.addBtnSize}px; height: ${m.addBtnSize}px;`,
	});
	setButtonStyle(addButton, addButton.style, addBtnHoverBg);

	const countLabel = new St.Label({
		style_class: m.mode === 'medium' ? 'widget-todo-count' : 'widget-todo-count-badge',
		text: String(tasks.filter(t => !t.done).length),
		y_align: Clutter.ActorAlign.CENTER,
	});

	if (m.mode === 'medium') {
		const leftColumn = new St.BoxLayout({
			...VERTICAL,
			y_expand: true,
			style: `width: ${m.leftColWidth}px;`,
		});
		mainBox.add_child(leftColumn);

		leftColumn.add_child(new St.Label({
			style_class: 'widget-todo-title',
			text: _('Tasks'),
			style: `font-size: ${m.titleFont}px; color: ${textColor};`,
		}));

		const counterRow = new St.BoxLayout({
			...HORIZONTAL,
			style_class: 'widget-todo-counter-row',
		});
		counterRow.add_child(new St.Icon({
			icon_name: 'view-list-symbolic',
			icon_size: Math.round(m.addIconSize * 1.15),
			style: accentStyle,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		countLabel.style = `font-size: ${m.countFont}px; color: ${textColor};`;
		counterRow.add_child(countLabel);
		leftColumn.add_child(counterRow);
		leftColumn.add_child(new St.Widget({y_expand: true}));
		leftColumn.add_child(addButton);
	} else {
		const header = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			style: `padding-bottom: ${m.mode === 'small' ? 8 : 12}px; spacing: 8px;`,
		});
		const headerLeft = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			style: `spacing: ${m.mode === 'small' ? 6 : 8}px;`,
		});
		headerLeft.add_child(new St.Icon({
			icon_name: 'view-list-symbolic',
			icon_size: m.mode === 'small' ? 15 : 20,
			style: accentStyle,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		headerLeft.add_child(new St.Label({
			style_class: 'widget-todo-title',
			text: _('Tasks'),
			style: `font-size: ${m.titleFont}px; color: ${textColor};`,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		countLabel.style = `font-size: ${m.countFont}px; color: ${accentHex}; background-color: rgba(${accentBytes}, 0.16);`;
		headerLeft.add_child(countLabel);

		header.add_child(headerLeft);
		header.add_child(addButton);
		mainBox.add_child(header);
	}

	const listColumn = new St.BoxLayout({
		...VERTICAL,
		x_expand: true,
		y_expand: true,
		style: `spacing: ${m.rowGap}px;${m.mode === 'medium' ? ' padding-left: 12px;' : ''}`,
	});
	mainBox.add_child(listColumn);

	const scrollView = new St.ScrollView({
		style_class: 'vfade',
		x_expand: true,
		y_expand: true,
	});
	scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.EXTERNAL);
	listColumn.add_child(scrollView);

	const taskList = new St.BoxLayout({
		...VERTICAL,
		x_expand: true,
		style: `spacing: ${m.rowGap}px;`,
	});
	setScrollViewChild(scrollView, taskList);

	const entryRow = new St.BoxLayout({
		...HORIZONTAL,
		x_expand: true,
		y_align: Clutter.ActorAlign.CENTER,
		style: `${rowBg} ${entryBorder} border-radius: ${m.rowRadius}px; padding: ${Math.max(3, m.rowPadV - 3)}px ${m.rowPadH}px; spacing: 6px;`,
	});

	const taskEntry = new St.Entry({
		style_class: 'widget-todo-entry',
		hint_text: _('New task…'),
		can_focus: true,
		x_expand: true,
		y_align: Clutter.ActorAlign.CENTER,
		style: `color: ${textColor}; font-size: ${m.textFont}px;`,
	});

	const confirmButton = new St.Button({
		style_class: 'widget-action-button widget-todo-confirm-button',
		child: new St.Icon({
			icon_name: 'object-select-symbolic',
			icon_size: m.delIconSize,
			style: `color: ${textOnAccentColor(accentHex)};`,
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
		}),
		reactive: true,
		can_focus: true,
		x_align: Clutter.ActorAlign.END,
		y_align: Clutter.ActorAlign.CENTER,
		accessible_name: _('Save task'),
		style: `background-color: ${accentHex}; width: ${m.confirmSize}px; height: ${m.confirmSize}px;`,
	});
	setButtonStyle(confirmButton, confirmButton.style);

	entryRow.add_child(taskEntry);
	entryRow.add_child(confirmButton);
	entryRow.hide();
	listColumn.add_child(entryRow);
	body.set_clip_to_allocation(true);

	const save = () => saveJsonToFile(todosFilePath, {tasks});

	const textWidth = Math.max(48, listWidth - m.rowPadH * 2 - m.checkSize - m.delSize - m.rowGap * 2 - 4);

	function buildTaskRow(task, rowIndex) {
		const row = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			style: `${rowBg} border-radius: ${m.rowRadius}px; padding: ${m.rowPadV}px ${m.rowPadH}px; spacing: ${m.rowGap}px;`,
		});

		const checkbox = new St.Button({
			style_class: `widget-action-button widget-task-checkbox widget-todo-checkbox${task.done ? '' : ' widget-todo-checkbox-unchecked'}`,
			reactive: true,
			can_focus: true,
			style: task.done
				? `background-color: ${accentHex}; width: ${m.checkSize}px; height: ${m.checkSize}px;`
				: `border-color: ${cssColorToRgba(textColor, 0.38)}; width: ${m.checkSize}px; height: ${m.checkSize}px;`,
			y_align: Clutter.ActorAlign.CENTER,
		});
		setButtonStyle(checkbox, checkbox.style,
			task.done ? null : cssColorToRgba(textColor, 0.08));

		if (task.done) {
			checkbox.child = new St.Icon({
				icon_name: 'object-select-symbolic',
				icon_size: m.checkIconSize,
				style: `color: ${textOnAccentColor(accentHex)};`,
			});
		}

		const escaped = String(task.text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		const labelText = task.done ? `<s>${escaped}</s>` : escaped;

		const textLabel = new St.Label({
			style_class: task.done ? 'widget-todo-task-done' : 'widget-todo-task-text',
			x_expand: true,
			width: textWidth,
			y_align: Clutter.ActorAlign.CENTER,
			style: `font-size: ${m.textFont}px; color: ${task.done ? mutedColor : textColor};`,
		});
		textLabel.clutter_text.use_markup = true;
		textLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
		textLabel.clutter_text.line_wrap = true;
		textLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		textLabel.clutter_text.set_markup(labelText);

		checkbox.connectObject('clicked', () => {
			task.done = !task.done;
			save();
			renderTasks();
		}, checkbox);

		const deleteButton = new St.Button({
			style_class: 'widget-action-button widget-task-delete-button widget-todo-delete-button',
			child: new St.Icon({
				icon_name: 'window-close-symbolic',
				icon_size: m.delIconSize,
				style: `color: ${textColor};`,
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
			}),
			reactive: true,
			can_focus: true,
			style: `width: ${m.delSize}px; height: ${m.delSize}px;`,
			y_align: Clutter.ActorAlign.CENTER,
		});
		setButtonStyle(deleteButton, deleteButton.style, cssColorToRgba(textColor, 0.12));
		deleteButton.connectObject('clicked', () => {
			let idx = tasks.indexOf(task);
			if (idx < 0 && tasks[rowIndex]?.text === task.text)
				idx = rowIndex;
			if (idx !== -1) {
				tasks.splice(idx, 1);
				save();
				renderTasks();
			}
		}, deleteButton);

		row.add_child(checkbox);
		row.add_child(textLabel);
		row.add_child(deleteButton);
		return row;
	}

	function updateCounter() {
		const pendingCount = tasks.filter(t => !t.done).length;
		if (m.mode === 'large') {
			countLabel.text = pendingCount === 1
				? _('1 remaining')
				: _('%s remaining').replace('%s', String(pendingCount));
		} else {
			countLabel.text = String(pendingCount);
		}
	}

	function renderTasks(scrollToBottom = false) {
		updateCounter();
		taskList.destroy_all_children();
		if (tasks.length === 0) {
			taskList.add_child(new St.Label({
				style_class: 'widget-todo-empty',
				text: _('No tasks yet'),
				x_align: Clutter.ActorAlign.CENTER,
				style: `font-size: ${m.textFont}px; color: ${mutedColor}; padding: ${m.rowPadV}px 0;`,
			}));
			return;
		}
		tasks.forEach((task, index) => taskList.add_child(buildTaskRow(task, index)));

		if (scrollToBottom && !state.scrollIdleId) {
			state.scrollIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
				state.scrollIdleId = 0;
				const adj = scrollView.vadjustment ?? scrollView.vscroll?.adjustment;
				if (adj)
					adj.set_value(Math.max(0, adj.upper - adj.page_size));
				return GLib.SOURCE_REMOVE;
			});
		}
	}

	const showEntry = () => {
		state.entryVisible = true;
		entryRow.show();
		global.stage.set_key_focus(taskEntry);
	};

	const hideEntry = () => {
		state.entryVisible = false;
		taskEntry.text = '';
		entryRow.hide();
		if (global.stage.get_key_focus() === taskEntry)
			global.stage.set_key_focus(null);
	};

	const commitTask = () => {
		const text = taskEntry.text.trim();
		if (text !== '') {
			tasks.push({text, done: false});
			save();
			renderTasks(true);
		}
		hideEntry();
	};

	addButton.connectObject('clicked', () => {
		if (!state.entryVisible) {
			showEntry();
			return;
		}
		if (taskEntry.text.trim() !== '') {
			commitTask();
		} else {
			hideEntry();
		}
	}, addButton);

	confirmButton.connectObject('clicked', commitTask, confirmButton);
	taskEntry.clutter_text.connectObject('activate', commitTask, taskEntry);

	taskEntry.clutter_text.connectObject('key-press-event', (_actor, event) => {
		const sym = event.get_key_symbol();
		if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_ISO_Enter) {
			commitTask();
			return Clutter.EVENT_STOP;
		}
		if (sym === Clutter.KEY_Escape) {
			hideEntry();
			return Clutter.EVENT_STOP;
		}
		return Clutter.EVENT_PROPAGATE;
	}, taskEntry);

	mainBox.connectObject('destroy', () => {
		if (state.scrollIdleId) {
			GLib.Source.remove(state.scrollIdleId);
			state.scrollIdleId = 0;
		}
		cancellable.cancel();
		if (global.stage.get_key_focus() === taskEntry)
			global.stage.set_key_focus(null);
	}, mainBox);

	if (isPreview) {
		renderTasks();
		return;
	}

	loadJsonFromFileAsync(todosFilePath, (savedData, loadError) => {
		if (savedData && Array.isArray(savedData.tasks)) {
			tasks = savedData.tasks
				.filter(t => t && typeof t.text === 'string')
				.map(t => ({text: t.text, done: !!t.done}));
		} else if (!loadError) {
			save();
		}

		addButton.reactive = true;
		addButton.can_focus = true;
		renderTasks();
	}, cancellable);
}
