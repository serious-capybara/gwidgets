import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';
import {surfaceStyle} from '../../utils/widget.js';
import {ease} from '../../utils/animation.js';
import {SUPPORTED_RATIOS, widgetTypography} from '../../utils/widgetSize.js';
import {VERTICAL, HORIZONTAL, setScrollViewChild} from '../../compatibility.js';
import {setButtonStyle} from '../../utils/buttonStyle.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {getDataDir, loadJsonFromFileAsync, saveJsonToFileAsync, safeStorageId} from '../../utils/storage.js';
import {parseCssColor, cssColorToRgba} from '../../utils/colors.js';
import {
	MAX_PREVIEW_LINES,
	circleSizeStyle,
	computeTodoLayout,
	escapePangoText,
	truncateTaskPreviewText,
} from './helpers.js';
import {TodoPopup} from './popup.js';

export const type = 'todo';
export const label = 'Task';
export const stylesheet = 'widgets/todo/stylesheet.css';
export const defaultSize = '4:3';
export const supportedSizes = SUPPORTED_RATIOS;

const DELETE_ROW_DURATION_MS = 140;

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

export function style(theme) {
	return surfaceStyle(theme);
}

export function render({body, widget, theme, sizeForWidget, editMode = false, isPreview = false}) {
	const accentHex = theme.accent || '#3584e4';
	const accentRgb = parseCssColor(accentHex);
	const accentBytes = `${Math.round(accentRgb.r * 255)},${Math.round(accentRgb.g * 255)},${Math.round(accentRgb.b * 255)}`;
	const accentStyle = `color: ${accentHex};`;
	const textColor = theme.text;
	const mutedColor = theme.muted || cssColorToRgba(textColor, 0.62);
	const rowBg = `background-color: ${cssColorToRgba(textColor, 0.08)};`;
	const addBtnBg = `background-color: rgba(${accentBytes}, 0.18);`;
	const addBtnHoverBg = `rgba(${accentBytes}, 0.30)`;

	const [refW, refH] = sizeForWidget ? sizeForWidget(widget) : [288, 216];
	const typo = widgetTypography(refW, refH, theme);
	const m = computeTodoLayout(refW, refH, theme, typo);

	const pangoContext = PangoCairo.font_map_get_default().create_context();
	const measureLayout = Pango.Layout.new(pangoContext);
	measureLayout.set_width(Math.max(16, m.textWidth) * Pango.SCALE);
	measureLayout.set_wrap(Pango.WrapMode.WORD_CHAR);
	measureLayout.set_ellipsize(Pango.EllipsizeMode.NONE);
	measureLayout.set_height(-1);
	measureLayout.set_font_description(Pango.FontDescription.from_string(`Sans ${m.textFont}px`));

	const todosFilePath = isPreview
		? null
		: GLib.build_filenamev([
			getDataDir('todos'),
			`todo-${safeStorageId(widget?.id)}.json`,
		]);

	let tasks = DEFAULT_TASKS.map(t => ({...t, text: defaultTaskText(t.text)}));
	let tasksLoaded = false;
	const queuedTasks = [];
	const rowByTask = new WeakMap();
	const deletingTasks = new WeakSet();
	const cancellable = new Gio.Cancellable();
	const state = {scrollIdleId: 0, pendingDeletes: 0, destroyed: false};
	const popup = isPreview ? null : new TodoPopup();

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
		reactive: !isPreview && !editMode,
		can_focus: !isPreview && !editMode,
		x_expand: false,
		y_expand: false,
		x_align: m.mode === 'medium' ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
		y_align: Clutter.ActorAlign.CENTER,
		accessible_name: _('Add task'),
		style: `${addBtnBg} ${circleSizeStyle(m.addBtnSize)}`,
	});
	setButtonStyle(addButton, addButton.style, addBtnHoverBg);

	const countLabel = new St.Label({
		style_class: m.mode === 'medium' ? 'widget-todo-count' : 'widget-todo-count-badge',
		text: String(tasks.filter(t => !t.done).length),
		y_align: Clutter.ActorAlign.CENTER,
	});
	countLabel.clutter_text.line_wrap = false;
	countLabel.clutter_text.single_line_mode = true;
	countLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

	if (m.mode === 'medium') {
		const leftColumn = new St.BoxLayout({
			...VERTICAL,
			y_expand: true,
			style: `width: ${m.leftColWidth}px;`,
		});
		mainBox.add_child(leftColumn);

		const titleLabel = new St.Label({
			style_class: 'widget-todo-title',
			text: _('Tasks'),
			style: `font-size: ${m.titleFont}px; color: ${textColor};`,
		});
		titleLabel.clutter_text.line_wrap = false;
		titleLabel.clutter_text.single_line_mode = true;
		titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		leftColumn.add_child(titleLabel);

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
			style: `padding-bottom: ${m.headerPadBottom}px; spacing: ${m.rowGap}px;`,
		});
		const headerLeft = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			style: `spacing: ${m.mode === 'small' ? Math.min(6, m.rowGap) : 8}px;`,
		});
		if (m.showHeaderIcon) {
			headerLeft.add_child(new St.Icon({
				icon_name: 'view-list-symbolic',
				icon_size: m.headerIconSize,
				style: accentStyle,
				y_align: Clutter.ActorAlign.CENTER,
			}));
		}
		const titleLabel = new St.Label({
			style_class: 'widget-todo-title',
			text: _('Tasks'),
			x_expand: m.mode === 'large',
			style: `font-size: ${m.titleFont}px; color: ${textColor};`,
			y_align: Clutter.ActorAlign.CENTER,
		});
		titleLabel.clutter_text.line_wrap = false;
		titleLabel.clutter_text.single_line_mode = true;
		titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		headerLeft.add_child(titleLabel);
		if (m.showCountBadge) {
			countLabel.style = `font-size: ${m.countFont}px; color: ${accentHex}; background-color: rgba(${accentBytes}, 0.16); padding: 2px ${m.listWidth < 120 ? 5 : 8}px;`;
			headerLeft.add_child(countLabel);
		}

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
	body.set_clip_to_allocation(true);

	const save = () => {
		if (todosFilePath) {
			saveJsonToFileAsync(todosFilePath, {tasks});
		}
	};

	const findTaskIndex = (task, fallbackIndex) => {
		let idx = tasks.indexOf(task);
		if (idx < 0 && tasks[fallbackIndex]?.text === task.text)
			idx = fallbackIndex;
		return idx;
	};

	const updateTaskText = (task, fallbackIndex, nextText) => {
		const idx = findTaskIndex(task, fallbackIndex);
		if (idx === -1 || tasks[idx].text === nextText) return;
		tasks[idx].text = nextText;
		save();
		renderTasks();
	};

	const deleteTask = (task, fallbackIndex) => {
		const idx = findTaskIndex(task, fallbackIndex);
		if (idx === -1) return;

		const targetTask = tasks[idx];
		if (deletingTasks.has(targetTask)) return;
		deletingTasks.add(targetTask);

		tasks.splice(idx, 1);
		save();
		updateCounter();

		const row = !isPreview ? rowByTask.get(targetTask) : null;
		if (!row || !row.get_stage() || state.destroyed) {
			if (!state.pendingDeletes) {
				renderTasks();
			}
			return;
		}

		rowByTask.delete(targetTask);
		row.reactive = false;
		row.set_pivot_point(0.5, 0.5);
		row.remove_all_transitions();
		state.pendingDeletes++;
		let deleteDone = false;
		const finishDelete = shouldRender => {
			if (deleteDone) return;
			deleteDone = true;
			state.pendingDeletes = Math.max(0, state.pendingDeletes - 1);
			if (shouldRender && !state.destroyed && state.pendingDeletes === 0) {
				renderTasks();
			}
		};
		row.connectObject('destroy', () => finishDelete(false), row);

		ease(row, {
			opacity: 0,
			translation_x: 14,
			scale_x: 0.95,
			scale_y: 0.95,
			duration: DELETE_ROW_DURATION_MS,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			onComplete: () => finishDelete(true),
		});
	};

	function buildTaskRow(task, rowIndex) {
		const row = new St.BoxLayout({
			...HORIZONTAL,
			x_expand: true,
			reactive: !isPreview && !editMode,
			can_focus: !isPreview && !editMode,
			accessible_name: task.text,
			style: `${rowBg} border-radius: ${m.rowRadius}px; padding: ${m.rowPadV}px ${m.rowPadH}px; spacing: ${m.rowGap}px;`,
		});

		const checkbox = new St.Button({
			style_class: `widget-action-button widget-task-checkbox widget-todo-checkbox${task.done ? '' : ' widget-todo-checkbox-unchecked'}`,
			reactive: true,
			can_focus: true,
			accessible_name: task.done ? _('Mark task active') : _('Mark task done'),
			x_expand: false,
			y_expand: false,
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
			style: task.done
				? `background-color: ${accentHex}; border-color: transparent; ${circleSizeStyle(m.checkSize)}`
				: `border-color: ${cssColorToRgba(textColor, 0.38)}; ${circleSizeStyle(m.checkSize)}`,
		});
		setButtonStyle(checkbox, checkbox.style,
			task.done ? null : cssColorToRgba(textColor, 0.08));

		if (task.done) {
			checkbox.child = new St.Icon({
				icon_name: 'object-select-symbolic',
				icon_size: m.checkIconSize,
				style: `color: ${textOnAccentColor(accentHex)};`,
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
			});
		}

		const previewText = truncateTaskPreviewText(measureLayout, task.text, MAX_PREVIEW_LINES);
		const escaped = escapePangoText(previewText);
		const labelText = task.done ? `<s>${escaped}</s>` : escaped;

		const textLabel = new St.Label({
			style_class: task.done ? 'widget-todo-task-done' : 'widget-todo-task-text',
			x_expand: true,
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
			accessible_name: _('Delete task'),
			child: new St.Icon({
				icon_name: 'window-close-symbolic',
				icon_size: m.delIconSize,
				style: `color: ${textColor};`,
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
			}),
			reactive: true,
			can_focus: true,
			x_expand: false,
			y_expand: false,
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
			style: circleSizeStyle(m.delSize),
		});
		setButtonStyle(deleteButton, deleteButton.style, cssColorToRgba(textColor, 0.12));
		deleteButton.connectObject('clicked', () => deleteTask(task, rowIndex), deleteButton);

		if (!isPreview && !editMode) {
			let lastClickAt = 0;
			let lastClickX = 0;
			let lastClickY = 0;
			const openRowPopup = () => popup?.openView({
				task,
				theme,
				onEdit: nextText => updateTaskText(task, rowIndex, nextText),
				onDelete: () => deleteTask(task, rowIndex),
			});
			row.connectObject('button-press-event', (_actor, event) => {
				if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
				const source = event.get_source?.();
				if (source && (source === checkbox || source === deleteButton ||
					checkbox.contains(source) || deleteButton.contains(source))) {
					return Clutter.EVENT_PROPAGATE;
				}
				const [x, y] = event.get_coords();
				const now = GLib.get_monotonic_time() / 1000;
				const nativeDouble = typeof event.get_click_count === 'function' && event.get_click_count() === 2;
				const timedDouble = now - lastClickAt <= 400 && Math.hypot(x - lastClickX, y - lastClickY) <= 12;
				if (nativeDouble || timedDouble) {
					lastClickAt = 0;
					openRowPopup();
					return Clutter.EVENT_STOP;
				}
				lastClickAt = now;
				lastClickX = x;
				lastClickY = y;
				return Clutter.EVENT_PROPAGATE;
			}, 'key-press-event', (_actor, event) => {
				const sym = event.get_key_symbol();
				if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
					openRowPopup();
					return Clutter.EVENT_STOP;
				}
				return Clutter.EVENT_PROPAGATE;
			}, row);
		}

		row.add_child(checkbox);
		row.add_child(textLabel);
		row.add_child(deleteButton);
		rowByTask.set(task, row);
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
		if (m.columns > 1) {
			for (let index = 0; index < tasks.length; index += m.columns) {
				const gridRow = new St.BoxLayout({
					...HORIZONTAL,
					x_expand: true,
					style: `spacing: ${m.columnGap}px;`,
				});
				for (let col = 0; col < m.columns; col++) {
					const taskIndex = index + col;
					if (taskIndex < tasks.length) {
						gridRow.add_child(buildTaskRow(tasks[taskIndex], taskIndex));
					} else {
						gridRow.add_child(new St.Widget({x_expand: true}));
					}
				}
				taskList.add_child(gridRow);
			}
		} else {
			tasks.forEach((task, index) => taskList.add_child(buildTaskRow(task, index)));
		}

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

	addButton.connectObject('clicked', () => {
		if (isPreview || editMode || !popup) return;
		popup.openCompose({
			theme,
			onSave: text => {
				const item = {text, done: false};
				tasks.push(item);
				if (tasksLoaded) {
					save();
				} else {
					queuedTasks.push(item);
				}
				renderTasks(true);
			},
		});
	}, addButton);

	mainBox.connectObject('destroy', () => {
		state.destroyed = true;
		if (state.scrollIdleId) {
			GLib.Source.remove(state.scrollIdleId);
			state.scrollIdleId = 0;
		}
		popup?.close(true);
		cancellable.cancel();
	}, mainBox);

	if (isPreview) {
		renderTasks();
		return;
	}

	loadJsonFromFileAsync(todosFilePath, (savedData, loadError) => {
		tasksLoaded = true;
		if (savedData && Array.isArray(savedData.tasks)) {
			tasks = savedData.tasks
				.filter(t => t && typeof t.text === 'string')
				.map(t => ({text: t.text, done: !!t.done}));
			if (queuedTasks.length > 0) {
				tasks.push(...queuedTasks);
				save();
			}
		} else {
			if (queuedTasks.length > 0) {
				tasks.push(...queuedTasks);
			}
			if (!loadError || queuedTasks.length > 0) {
				save();
			}
		}

		renderTasks(queuedTasks.length > 0);
	}, cancellable);
}
