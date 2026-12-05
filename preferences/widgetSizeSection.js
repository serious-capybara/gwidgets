import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import {SUPPORTED_RATIOS, normalizeRatio} from '../utils/widgetSize.js';
import {getPlacedWidgets, updatePlacedWidget} from './helpers.js';

export function createWidgetLayoutRows(settings, widgetRecord, _) {
	const widgetId = widgetRecord.id;
	const defaultRatio = widgetRecord.size ?? '1:1';
	let currentRatio = normalizeRatio(widgetRecord.size, defaultRatio);
	let syncing = false;

	const ratioRow = new Adw.ActionRow({
		title: _('Aspect ratio'),
		subtitle: _('Switch between square, 4:3, portrait 3:4, or wide 20:9'),
	});

	const ratioBox = new Gtk.Box({
		orientation: Gtk.Orientation.HORIZONTAL,
		valign: Gtk.Align.CENTER,
		css_classes: ['linked'],
	});

	const ratioButtons = new Map();
	for (const ratio of SUPPORTED_RATIOS) {
		const btn = new Gtk.ToggleButton({
			label: ratio,
			active: ratio === currentRatio,
			valign: Gtk.Align.CENTER,
		});
		btn.connect('toggled', () => {
			if (syncing)
				return;
			if (!btn.get_active()) {
				if (currentRatio === ratio) {
					syncing = true;
					btn.set_active(true);
					syncing = false;
				}
				return;
			}
			currentRatio = ratio;
			syncing = true;
			for (const [otherRatio, otherBtn] of ratioButtons) {
				if (otherRatio !== ratio && otherBtn.get_active())
					otherBtn.set_active(false);
			}
			syncing = false;
			updatePlacedWidget(settings, widgetId, {size: currentRatio});
		});
		ratioButtons.set(ratio, btn);
		ratioBox.append(btn);
	}
	ratioRow.add_suffix(ratioBox);

	const layoutSignalId = settings.connect('changed::layout-json', () => {
		const latest = getPlacedWidgets(settings).find(w => w.id === widgetId);
		if (!latest)
			return;
		const nextRatio = normalizeRatio(latest.size, currentRatio);
		if (nextRatio === currentRatio)
			return;
		currentRatio = nextRatio;
		syncing = true;
		for (const [r, b] of ratioButtons)
			b.set_active(r === currentRatio);
		syncing = false;
	});

	ratioRow.connect('destroy', () => {
		settings.disconnect(layoutSignalId);
	});

	return [ratioRow];
}

export function createSingleInstanceLayoutGroup({settings, type, defaultRatio = '1:1', _}) {
	const group = new Adw.PreferencesGroup({
		title: _('Aspect Ratio'),
	});

	let activeRows = [];
	let lastWidgetId = null;

	const syncGroup = () => {
		const placed = getPlacedWidgets(settings).find(w => w.type === type) ?? null;
		const nextId = placed?.id ?? null;
		if (nextId === lastWidgetId && activeRows.length > 0)
			return;

		for (const row of activeRows)
			group.remove(row);
		activeRows = [];
		lastWidgetId = nextId;

		if (!placed) {
			group.set_description(_('Place this widget from the gallery (Super+W) to adjust its ratio.'));
			const emptyRow = new Adw.ActionRow({
				title: _('Not placed on desktop'),
				subtitle: _('Open the widget gallery (Super+W) to add this widget.'),
			});
			group.add(emptyRow);
			activeRows.push(emptyRow);
			return;
		}

		group.set_description(_('Choose this widget’s aspect ratio here. Select any widget in Super+W edit mode to adjust its zoom.'));
		const rows = createWidgetLayoutRows(settings, {
			...placed,
			size: normalizeRatio(placed.size, defaultRatio),
		}, _);
		for (const row of rows) {
			group.add(row);
			activeRows.push(row);
		}
	};

	syncGroup();
	const layoutId = settings.connect('changed::layout-json', syncGroup);
	group.connect('destroy', () => settings.disconnect(layoutId));

	return group;
}
