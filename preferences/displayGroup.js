import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

const MODE_KEY = 'secondary-monitor-mode';
const TARGET_KEY = 'secondary-monitor-target';
const CONNECTORS_KEY = 'secondary-monitor-connectors';
const BLUR_KEY = 'secondary-monitor-blur';
const RUNTIME_DISPLAYS_KEY = 'runtime-displays-json';
const MODES = ['off', 'mirror', 'clone'];
const TARGETS = ['all', 'selected'];

const hasKey = (settings, key) => Boolean(settings?.settings_schema?.has_key(key));
const setLabel = (widget, label) => (widget.update_property([Gtk.AccessibleProperty.LABEL], [label]), widget);

function parseRuntimeDisplays(raw) {
	try {
		const parsed = raw ? JSON.parse(raw) : [];
		if (!Array.isArray(parsed)) return [];
		const seen = new Set();
		return parsed.reduce((acc, d) => {
			const connector = d && typeof d === 'object' ? String(d.connector ?? '').trim() : '';
			if (!connector || seen.has(connector)) return acc;
			seen.add(connector);
			acc.push({
				connector, displayName: String(d.displayName ?? '').trim(),
				width: Math.max(0, Math.round(Number(d.width) || 0)),
				height: Math.max(0, Math.round(Number(d.height) || 0)),
				isPrimary: Boolean(d.isPrimary), isVirtual: Boolean(d.isVirtual),
			});
			return acc;
		}, []);
	} catch { return []; }
}

const readSavedConnectors = settings => hasKey(settings, CONNECTORS_KEY)
	? [...new Set(settings.get_strv(CONNECTORS_KEY).map(s => String(s ?? '').trim()).filter(Boolean))] : [];

function buildMonitorEntries(settings, _) {
	const live = hasKey(settings, RUNTIME_DISPLAYS_KEY) ? parseRuntimeDisplays(settings.get_string(RUNTIME_DISPLAYS_KEY)) : [];
	const saved = readSavedConnectors(settings), savedSet = new Set(saved), liveByConn = new Map(live.map(d => [d.connector, d]));
	const entries = live.filter(d => !d.isPrimary).map(d => {
		const title = !d.displayName || d.displayName === d.connector ? d.connector : `${d.displayName} (${d.connector})`;
		const dims = d.width > 0 && d.height > 0 ? `${d.width}x${d.height}` : '';
		const subtitle = d.isVirtual ? (dims ? `${dims} · ${_('Wireless / Virtual')}` : _('Wireless / Virtual')) : (dims || _('Connected display'));
		return {connector: d.connector, title, subtitle, active: savedSet.has(d.connector)};
	});
	// Keep saved offline connectors visible so stale entries can still be unchecked cleanly.
	for (const connector of saved) {
		const match = liveByConn.get(connector);
		if (match && !match.isPrimary) continue;
		entries.push({connector, title: connector, subtitle: match?.isPrimary ? _('Currently set as primary monitor') : _('Not currently connected'), active: true});
	}
	return entries;
}

const createComboRow = (title, subtitle, labels, tooltip) => setLabel(
	new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(labels), use_markup: false, tooltip_text: tooltip}),
	title
);

function createEmptyRow(title, subtitle) {
	const row = setLabel(new Adw.ActionRow({title, subtitle, sensitive: false, activatable: false, use_markup: false}), title);
	row.add_prefix(new Gtk.Image({icon_name: 'video-display-symbolic'}));
	return row;
}

export function createDisplayGroup({settings, _}) {
	const group = new Adw.PreferencesGroup({
		title: GLib.markup_escape_text(_('Extra Monitors (HDMI & Wireless)'), -1),
		description: GLib.markup_escape_text(_('Share desktop widgets onto connected HDMI, USB-C, or wireless displays without altering your primary monitor layout.'), -1),
	});

	if (!hasKey(settings, MODE_KEY)) {
		group.add(createEmptyRow(_('Extra monitor settings unavailable'), _('Reload GNOME Shell or recompile extension schemas to configure extra monitors.')));
		return {group, destroy: () => {}};
	}

	let destroyed = false, syncing = false, dynamicRows = [], dynamicSignals = [];
	let lastSignature = null, blurAttached = false, blurBound = false, groupDestroyId = 0;
	const connectorRows = new Map();

	const modeRow = createComboRow(
		_('Extra monitors'), _('Choose whether widgets appear on connected HDMI, USB-C, or wireless displays'),
		[_('Primary monitor only'), _('Projected layout (matches screen size)'), _('GPU mirror (lowest power for wireless)')],
		_('Choose how widgets are shown on extra monitors')
	);
	const targetRow = createComboRow(
		_('Display selection'), _('Choose whether widgets appear on all extra monitors or only selected ones'),
		[_('All extra monitors'), _('Selected monitors')], _('Select which extra monitors display widgets')
	);
	const blurRow = setLabel(new Adw.SwitchRow({
		title: _('Blur on extra monitors'),
		subtitle: _('Use extra GPU memory for frosted wallpaper blur behind projected widgets'),
		use_markup: false, tooltip_text: _('Enable frosted wallpaper blur behind projected widgets'),
	}), _('Blur on extra monitors'));
	if (hasKey(settings, BLUR_KEY)) { settings.bind(BLUR_KEY, blurRow, 'active', Gio.SettingsBindFlags.DEFAULT); blurBound = true; }
	group.add(modeRow);
	group.add(targetRow);

	const clearDynamicRows = () => {
		for (const [row, id] of dynamicSignals) row.disconnect(id);
		for (const row of dynamicRows) group.remove(row);
		dynamicSignals = []; dynamicRows = []; connectorRows.clear();
	};

	const syncMonitorRows = (mode, target) => {
		if (mode === 'off' || target !== 'selected') {
			if (lastSignature !== 'hidden') {
				clearDynamicRows();
				if (!blurAttached) { group.add(blurRow); blurAttached = true; }
				lastSignature = 'hidden';
			}
			return;
		}
		const entries = buildMonitorEntries(settings, _);
		const signature = entries.length === 0 ? 'empty' : entries.map(e => `${e.connector}\0${e.title}\0${e.subtitle}`).join('\n');
		// Update switches in place so keyboard focus stays intact during toggles.
		if (signature === lastSignature) {
			syncing = true;
			for (const e of entries) { const r = connectorRows.get(e.connector); if (r && r.get_active() !== e.active) r.set_active(e.active); }
			syncing = false;
			return;
		}
		if (blurAttached) { group.remove(blurRow); blurAttached = false; }
		clearDynamicRows();
		if (entries.length === 0) {
			const emptyRow = createEmptyRow(_('No extra monitors detected'), _('Connect an HDMI or wireless display to choose it here.'));
			group.add(emptyRow); dynamicRows.push(emptyRow);
		} else {
			for (const entry of entries) {
				const row = setLabel(new Adw.SwitchRow({
					title: entry.title, subtitle: entry.subtitle, active: entry.active, use_markup: false, tooltip_text: entry.title,
				}), entry.title);
				row.set_sensitive(hasKey(settings, CONNECTORS_KEY));
				const id = row.connect('notify::active', () => {
					if (destroyed || syncing || !hasKey(settings, CONNECTORS_KEY)) return;
					const next = new Set(readSavedConnectors(settings));
					if (row.get_active()) next.add(entry.connector); else next.delete(entry.connector);
					settings.set_strv(CONNECTORS_KEY, [...next]);
				});
				dynamicSignals.push([row, id]); dynamicRows.push(row); connectorRows.set(entry.connector, row); group.add(row);
			}
		}
		group.add(blurRow); blurAttached = true; lastSignature = signature;
	};

	const syncAll = () => {
		if (destroyed) return;
		const rawMode = settings.get_string(MODE_KEY), mode = MODES.includes(rawMode) ? rawMode : 'off';
		const rawTarget = hasKey(settings, TARGET_KEY) ? settings.get_string(TARGET_KEY) : 'all';
		const target = TARGETS.includes(rawTarget) ? rawTarget : 'all';
		syncing = true;
		const modeIdx = MODES.indexOf(mode), targetIdx = TARGETS.indexOf(target);
		if (modeRow.get_selected() !== modeIdx) modeRow.set_selected(modeIdx);
		if (targetRow.get_selected() !== targetIdx) targetRow.set_selected(targetIdx);
		syncing = false;
		targetRow.set_sensitive(mode !== 'off' && hasKey(settings, TARGET_KEY));
		syncMonitorRows(mode, target);
		blurRow.set_sensitive(mode === 'mirror' && hasKey(settings, BLUR_KEY));
	};

	syncAll();
	const bindCombo = (row, key, values) => row.connect('notify::selected', () => {
		if (destroyed || syncing || !hasKey(settings, key)) return;
		const next = values[row.get_selected()] ?? values[0];
		if (settings.get_string(key) !== next) settings.set_string(key, next);
		syncAll();
	});
	const modeSelectedId = bindCombo(modeRow, MODE_KEY, MODES), targetSelectedId = bindCombo(targetRow, TARGET_KEY, TARGETS);
	const settingsSignals = [MODE_KEY, TARGET_KEY, CONNECTORS_KEY, RUNTIME_DISPLAYS_KEY]
		.filter(k => hasKey(settings, k)).map(k => settings.connect(`changed::${k}`, syncAll));

	const destroy = () => {
		if (destroyed) return;
		destroyed = true;
		if (groupDestroyId) { group.disconnect(groupDestroyId); groupDestroyId = 0; }
		modeRow.disconnect(modeSelectedId); targetRow.disconnect(targetSelectedId);
		for (const id of settingsSignals) settings.disconnect(id);
		settingsSignals.length = 0; clearDynamicRows();
		if (blurBound) { Gio.Settings.unbind(blurRow, 'active'); blurBound = false; }
	};
	groupDestroyId = group.connect('destroy', destroy);
	return {group, destroy};
}
