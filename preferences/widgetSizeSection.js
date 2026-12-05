import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {
	DEFAULT_ZOOM,
	MAX_ZOOM,
	MIN_ZOOM,
	SUPPORTED_RATIOS,
	ZOOM_STEP,
	computeWidgetDimensions,
	normalizeRatio,
	normalizeZoom,
	vhPercentForZoom,
} from '../utils/widgetSize.js';
import {getPlacedWidgets, updatePlacedWidget} from './helpers.js';

function getPreviewMonitorBounds() {
	try {
		const display = Gdk.Display.get_default();
		const monitors = display?.get_monitors?.();
		const first = monitors?.get_item?.(0);
		const geo = first?.get_geometry?.();
		if (geo && geo.width > 0 && geo.height > 0) {
			return {
				monitorWidth: geo.width,
				monitorHeight: geo.height,
				panelHeight: 32,
				gap: 20,
			};
		}
	} catch {
		// Headless/fallback dimensions below
	}
	return {monitorWidth: 1920, monitorHeight: 1080, panelHeight: 32, gap: 20};
}

function formatZoomSubtitle(ratio, zoom, _) {
	const z = normalizeZoom(zoom);
	const vh = vhPercentForZoom(z);
	const [w, h] = computeWidgetDimensions(ratio, z, getPreviewMonitorBounds());
	const tag = z === DEFAULT_ZOOM ? _('Default') : z === MIN_ZOOM ? _('Min') : z === MAX_ZOOM ? _('Max') : `${z}%`;
	return _('%s · %svh height (%d × %d px)')
		.replace('%s', tag)
		.replace('%s', String(vh))
		.replace('%d', String(w))
		.replace('%d', String(h));
}

export function createWidgetLayoutRows(settings, widgetRecord, _) {
	const widgetId = widgetRecord.id;
	const defaultRatio = widgetRecord.size ?? '1:1';
	let currentRatio = normalizeRatio(widgetRecord.size, defaultRatio);
	let currentZoom = normalizeZoom(widgetRecord.zoom, DEFAULT_ZOOM);
	let syncing = false;
	let commitTimerId = 0;

	const clearPendingCommit = () => {
		if (commitTimerId) {
			GLib.Source.remove(commitTimerId);
			commitTimerId = 0;
		}
	};

	const commitPatch = (patch, immediate = false) => {
		clearPendingCommit();
		if (immediate) {
			updatePlacedWidget(settings, widgetId, patch);
			return;
		}
		commitTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
			commitTimerId = 0;
			updatePlacedWidget(settings, widgetId, {size: currentRatio, zoom: currentZoom});
			return GLib.SOURCE_REMOVE;
		});
	};

	// Ratio segmented toggle row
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
			updateZoomLabelAndSubtitle();
			commitPatch({size: currentRatio, zoom: currentZoom}, true);
		});
		ratioButtons.set(ratio, btn);
		ratioBox.append(btn);
	}
	ratioRow.add_suffix(ratioBox);

	// Zoom slider row
	const zoomRow = new Adw.ActionRow({
		title: _('Size / Zoom'),
	});

	const zoomControls = new Gtk.Box({
		orientation: Gtk.Orientation.HORIZONTAL,
		spacing: 8,
		valign: Gtk.Align.CENTER,
	});

	const adjustment = new Gtk.Adjustment({
		lower: MIN_ZOOM,
		upper: MAX_ZOOM,
		step_increment: ZOOM_STEP,
		page_increment: 10,
		value: currentZoom,
	});
	const scale = new Gtk.Scale({
		orientation: Gtk.Orientation.HORIZONTAL,
		adjustment,
		draw_value: false,
		digits: 0,
		width_request: 165,
		valign: Gtk.Align.CENTER,
	});
	scale.add_mark(MIN_ZOOM, Gtk.PositionType.BOTTOM, null);
	scale.add_mark(DEFAULT_ZOOM, Gtk.PositionType.BOTTOM, null);
	scale.add_mark(MAX_ZOOM, Gtk.PositionType.BOTTOM, null);

	const pctLabel = new Gtk.Label({
		label: `${currentZoom}%`,
		width_chars: 4,
		xalign: 1,
		valign: Gtk.Align.CENTER,
		css_classes: ['numeric', 'caption'],
	});

	const resetButton = new Gtk.Button({
		icon_name: 'edit-undo-symbolic',
		tooltip_text: _('Reset zoom to 50% (20vh)'),
		valign: Gtk.Align.CENTER,
		css_classes: ['flat', 'circular'],
		sensitive: currentZoom !== DEFAULT_ZOOM,
	});

	function updateZoomLabelAndSubtitle() {
		pctLabel.set_label(`${currentZoom}%`);
		zoomRow.set_subtitle(formatZoomSubtitle(currentRatio, currentZoom, _));
		resetButton.set_sensitive(currentZoom !== DEFAULT_ZOOM);
	}
	updateZoomLabelAndSubtitle();

	scale.connect('value-changed', () => {
		if (syncing)
			return;
		const nextZoom = normalizeZoom(adjustment.get_value());
		if (nextZoom === currentZoom)
			return;
		currentZoom = nextZoom;
		updateZoomLabelAndSubtitle();
		commitPatch({size: currentRatio, zoom: currentZoom}, false);
	});

	resetButton.connect('clicked', () => {
		if (currentZoom === DEFAULT_ZOOM)
			return;
		currentZoom = DEFAULT_ZOOM;
		syncing = true;
		adjustment.set_value(DEFAULT_ZOOM);
		syncing = false;
		updateZoomLabelAndSubtitle();
		commitPatch({size: currentRatio, zoom: currentZoom}, true);
	});

	zoomControls.append(scale);
	zoomControls.append(pctLabel);
	zoomControls.append(resetButton);
	zoomRow.add_suffix(zoomControls);

	const layoutSignalId = settings.connect('changed::layout-json', () => {
		const latest = getPlacedWidgets(settings).find(w => w.id === widgetId);
		if (!latest)
			return;
		const nextRatio = normalizeRatio(latest.size, currentRatio);
		const nextZoom = normalizeZoom(latest.zoom, currentZoom);
		if (nextRatio === currentRatio && nextZoom === currentZoom)
			return;
		currentRatio = nextRatio;
		currentZoom = nextZoom;
		syncing = true;
		for (const [r, b] of ratioButtons)
			b.set_active(r === currentRatio);
		adjustment.set_value(currentZoom);
		syncing = false;
		updateZoomLabelAndSubtitle();
	});

	zoomRow.connect('destroy', () => {
		if (commitTimerId) {
			clearPendingCommit();
			updatePlacedWidget(settings, widgetId, {size: currentRatio, zoom: currentZoom});
		}
		settings.disconnect(layoutSignalId);
	});

	return [ratioRow, zoomRow];
}

export function createSingleInstanceLayoutGroup({settings, type, defaultRatio = '1:1', _}) {
	const group = new Adw.PreferencesGroup({
		title: _('Layout and Size'),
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
			group.set_description(_('Place this widget from the gallery (Super+W) to adjust its ratio and zoom.'));
			const emptyRow = new Adw.ActionRow({
				title: _('Not placed on desktop'),
				subtitle: _('Open the widget gallery (Super+W) to add this widget.'),
			});
			group.add(emptyRow);
			activeRows.push(emptyRow);
			return;
		}

		group.set_description(_('Control this widget’s aspect ratio and viewport size (10vh – 65vh height).'));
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
