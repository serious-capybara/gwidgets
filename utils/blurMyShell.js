import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export function hasBmsKey(settings, key) {
	return Boolean(settings?.settings_schema?.has_key(key));
}

export const BMS_EXTENSION_UUID = 'blur-my-shell@aunetx';
export const BMS_ROOT_SCHEMA = 'org.gnome.shell.extensions.blur-my-shell';
export const BMS_WINDOW_LIST_SCHEMA = 'org.gnome.shell.extensions.blur-my-shell.window-list';

export const BMS_WATCHED_WINDOW_LIST_KEYS = [
	'blur',
	'pipeline',
	'pipeline-auto-mode',
	'pipeline-light',
	'pipeline-dark',
];

function schemaDirectories() {
	return [
		GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', BMS_EXTENSION_UUID, 'schemas']),
		`/usr/local/share/gnome-shell/extensions/${BMS_EXTENSION_UUID}/schemas`,
		`/usr/share/gnome-shell/extensions/${BMS_EXTENSION_UUID}/schemas`,
	];
}

export function lookupBmsSchema(schemaId) {
	const defaultSource = Gio.SettingsSchemaSource.get_default();
	const defaultSchema = defaultSource?.lookup(schemaId, true);
	if (defaultSchema)
		return defaultSchema;

	for (const dir of schemaDirectories()) {
		const compiled = GLib.build_filenamev([dir, 'gschemas.compiled']);
		if (!GLib.file_test(compiled, GLib.FileTest.EXISTS))
			continue;
		try {
			const source = Gio.SettingsSchemaSource.new_from_directory(dir, defaultSource, false);
			const schema = source.lookup(schemaId, true);
			if (schema)
				return schema;
		} catch {
			// Skip unreadable or incompatible schema directory
		}
	}
	return null;
}

export function createBmsSettings(schemaId) {
	const schema = lookupBmsSchema(schemaId);
	return schema ? new Gio.Settings({settings_schema: schema}) : null;
}

export function resolveBmsPipelineId(windowListSettings, isDark) {
	if (!windowListSettings)
		return 'pipeline_default';

	if (hasBmsKey(windowListSettings, 'pipeline-auto-mode') &&
		windowListSettings.get_boolean('pipeline-auto-mode')) {
		const autoKey = isDark ? 'pipeline-dark' : 'pipeline-light';
		if (hasBmsKey(windowListSettings, autoKey))
			return windowListSettings.get_string(autoKey) || 'pipeline_default';
	}

	return hasBmsKey(windowListSettings, 'pipeline')
		? (windowListSettings.get_string('pipeline') || 'pipeline_default')
		: 'pipeline_default';
}

function clampRadius(value) {
	const num = Number(value);
	if (!Number.isFinite(num))
		return 18;
	return Math.max(4, Math.min(48, Math.round(num)));
}

export function parseBmsPipelineStyle(rootSettings, pipelineId) {
	const defaults = {
		name: pipelineId === 'pipeline_default_light' ? 'Default (Light mode)' : 'Default',
		radius: 18,
		brightness: 1.0,
		tint: null,
	};
	if (!rootSettings || !hasBmsKey(rootSettings, 'pipelines'))
		return defaults;

	try {
		const pipelines = rootSettings.get_value('pipelines')?.recursiveUnpack();
		const entry = pipelines?.[pipelineId];
		if (!entry)
			return defaults;

		const result = {
			name: typeof entry.name === 'string' ? entry.name : pipelineId,
			radius: 18,
			brightness: 1.0,
			tint: null,
		};

		const effects = Array.isArray(entry.effects) ? entry.effects : [];
		for (const effect of effects) {
			const params = effect?.params ?? {};
			if ('unscaled_radius' in params)
				result.radius = clampRadius(params.unscaled_radius);
			else if ('radius' in params)
				result.radius = clampRadius(params.radius);

			if ('brightness' in params) {
				const b = Number(params.brightness);
				if (Number.isFinite(b))
					result.brightness = Math.max(0.2, Math.min(1.5, b));
			}

			if (effect?.type === 'color' && Array.isArray(params.color) && params.color.length >= 4) {
				const [r, g, b, a] = params.color.map(Number);
				if ([r, g, b, a].every(Number.isFinite) && a > 0) {
					result.tint = {
						r: Math.max(0, Math.min(255, Math.round(r * 255))),
						g: Math.max(0, Math.min(255, Math.round(g * 255))),
						b: Math.max(0, Math.min(255, Math.round(b * 255))),
						a: Math.max(0, Math.min(1, a)),
					};
				}
			}
		}

		return result;
	} catch {
		return defaults;
	}
}

/** Synchronizes widget corner radius and outer edge-shadow visibility onto Blur My Shell pipeline effects. */
export function configurePipelineEffects(pipeline, {cornerRadius = null, stroke = true} = {}) {
	const hideStroke = stroke === false;
	const resolvedRadius = Number.isFinite(cornerRadius) ? Math.max(0, cornerRadius) : null;

	for (const effect of pipeline?.effects ?? []) {
		if (effect._bms_effect_type === 'refraction' && effect._bms_pixelize_role !== 'refraction-blur') {
			if (resolvedRadius !== null && 'corner_radius' in effect)
				effect.corner_radius = resolvedRadius;
			if ('corners_top' in effect)
				effect.corners_top = true;
			if ('corners_bottom' in effect)
				effect.corners_bottom = true;
			if ('edge_shadow' in effect) {
				const configuredShadow = effect._bms_effect_params?.edge_shadow
					?? effect.constructor?.default_params?.edge_shadow
					?? 0.7;
				effect.edge_shadow = hideStroke ? 0 : configuredShadow;
			}
		} else if (effect._bms_effect_type === 'corner') {
			if (resolvedRadius !== null && 'radius' in effect)
				effect.radius = resolvedRadius;
		}
	}
}
