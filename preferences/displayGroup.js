import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

const MODE_KEY = 'monitor-display-mode';
const BUILTIN_KEY = 'builtin-monitor-connector';
const RUNTIME_DISPLAYS_KEY = 'runtime-displays-json';
const MODES = ['all', 'built-in', 'external'];
const AUTO_CONNECTOR = 'auto';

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
				connector,
				displayName: String(d.displayName ?? '').trim(),
				isBuiltin: Boolean(d.isBuiltin),
			});
			return acc;
		}, []);
	} catch {
		return [];
	}
}

function formatDisplayLabel(display) {
	if (!display.displayName || display.displayName === display.connector) return display.connector;
	return `${display.connector} · ${display.displayName}`;
}

function buildBuiltinOptions(settings, _) {
	const live = hasKey(settings, RUNTIME_DISPLAYS_KEY)
		? parseRuntimeDisplays(settings.get_string(RUNTIME_DISPLAYS_KEY))
		: [];
	const saved = hasKey(settings, BUILTIN_KEY)
		? (settings.get_string(BUILTIN_KEY).trim() || AUTO_CONNECTOR)
		: AUTO_CONNECTOR;
	const options = [
		{value: AUTO_CONNECTOR, label: _('Built-in')},
		...live.map(d => ({value: d.connector, label: formatDisplayLabel(d)})),
	];
	// Keep an offline saved connector selectable so unplugging a display does not reset user choice.
	if (saved !== AUTO_CONNECTOR && !live.some(d => d.connector === saved)) {
		options.push({value: saved, label: _('%s (Disconnected)').replace('%s', saved)});
	}
	return {options, saved};
}

function createEmptyRow(title, subtitle) {
	const row = setLabel(new Adw.ActionRow({
		title, subtitle, sensitive: false, activatable: false, use_markup: false,
	}), title);
	row.add_prefix(new Gtk.Image({
		icon_name: 'video-display-symbolic',
		accessible_role: Gtk.AccessibleRole.PRESENTATION,
	}));
	return row;
}

export function createDisplayGroup({settings, _}) {
	const title = _('Monitors');
	const group = setLabel(new Adw.PreferencesGroup({
		title: GLib.markup_escape_text(title, -1),
		description: GLib.markup_escape_text(
			_('Choose which wired or wireless monitors display your desktop widgets.'),
			-1,
		),
	}), title);

	if (!hasKey(settings, MODE_KEY)) {
		group.add(createEmptyRow(
			_('Monitor settings unavailable'),
			_('Reload GNOME Shell or recompile extension schemas to configure monitors.'),
		));
		return {group, destroy: () => {}};
	}

	let destroyed = false;
	let syncing = false;
	let builtinOptions = [];
	let lastBuiltinSignature = '';
	let groupDestroyId = 0;

	const modeRow = setLabel(new Adw.ComboRow({
		title: _('Monitor(s)'),
		subtitle: _('Monitors that display desktop widgets.'),
		model: Gtk.StringList.new([_('All'), _('Built-in'), _('External')]),
		use_markup: false,
		tooltip_text: _('Choose which monitors display your desktop widgets'),
	}), _('Monitor(s)'));

	const builtinRow = setLabel(new Adw.ComboRow({
		title: _('Built-in monitor'),
		subtitle: _('Name of the built-in monitor.'),
		model: Gtk.StringList.new([_('Built-in')]),
		use_markup: false,
		tooltip_text: _('Choose which monitor is treated as the built-in monitor'),
	}), _('Built-in monitor'));
	builtinRow.set_sensitive(hasKey(settings, BUILTIN_KEY));

	group.add(modeRow);
	group.add(builtinRow);

	const syncModeRow = () => {
		if (destroyed) return;
		const rawMode = settings.get_string(MODE_KEY);
		const modeIdx = Math.max(0, MODES.indexOf(rawMode));
		syncing = true;
		try {
			if (modeRow.get_selected() !== modeIdx) modeRow.set_selected(modeIdx);
		} finally {
			syncing = false;
		}
	};

	const syncBuiltinRow = () => {
		if (destroyed) return;
		const {options, saved} = buildBuiltinOptions(settings, _);
		const signature = options.map(o => `${o.value}\0${o.label}`).join('\n');
		const targetIdx = Math.max(0, options.findIndex(o => o.value === saved));
		syncing = true;
		try {
			// Skip resetting the StringList when entries are unchanged to avoid dropdown flicker.
			if (signature !== lastBuiltinSignature) {
				builtinRow.set_model(Gtk.StringList.new(options.map(o => o.label)));
				lastBuiltinSignature = signature;
				builtinOptions = options;
			}
			if (builtinRow.get_selected() !== targetIdx) builtinRow.set_selected(targetIdx);
		} finally {
			syncing = false;
		}
	};

	const syncAll = () => {
		syncModeRow();
		syncBuiltinRow();
	};
	syncAll();

	const modeSelectedId = modeRow.connect('notify::selected', () => {
		if (destroyed || syncing || !hasKey(settings, MODE_KEY)) return;
		const nextMode = MODES[modeRow.get_selected()] ?? MODES[0];
		if (settings.get_string(MODE_KEY) !== nextMode) settings.set_string(MODE_KEY, nextMode);
	});

	const builtinSelectedId = builtinRow.connect('notify::selected', () => {
		if (destroyed || syncing || !hasKey(settings, BUILTIN_KEY)) return;
		const selected = builtinOptions[builtinRow.get_selected()]?.value ?? AUTO_CONNECTOR;
		if (settings.get_string(BUILTIN_KEY) !== selected) settings.set_string(BUILTIN_KEY, selected);
	});

	const settingsSignals = [
		hasKey(settings, MODE_KEY) ? settings.connect(`changed::${MODE_KEY}`, syncModeRow) : 0,
		hasKey(settings, BUILTIN_KEY) ? settings.connect(`changed::${BUILTIN_KEY}`, syncBuiltinRow) : 0,
		hasKey(settings, RUNTIME_DISPLAYS_KEY) ? settings.connect(`changed::${RUNTIME_DISPLAYS_KEY}`, syncBuiltinRow) : 0,
	].filter(Boolean);

	const destroy = () => {
		if (destroyed) return;
		destroyed = true;
		if (groupDestroyId) {
			group.disconnect(groupDestroyId);
			groupDestroyId = 0;
		}
		modeRow.disconnect(modeSelectedId);
		builtinRow.disconnect(builtinSelectedId);
		for (const id of settingsSignals) settings.disconnect(id);
		settingsSignals.length = 0;
		builtinOptions = [];
	};

	groupDestroyId = group.connect('destroy', destroy);
	return {group, destroy};
}
