import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {hasSetting} from '../compatibility.js';
import {surfaceStyle} from '../utils/widget.js';
import {
	DEFAULT_FONT_BODY,
	DEFAULT_FONT_SUBTITLE,
	DEFAULT_FONT_TITLE,
	effectiveBorderRadius,
} from '../utils/widgetSize.js';
import {BlurMyShellBridge} from './blurMyShell.js';
import {WIDGETS} from './catalog.js';


const ACCENT_COLORS = {
	blue: '#3584e4',
	teal: '#2190a4',
	green: '#3a944a',
	yellow: '#c88800',
	orange: '#ed5b00',
	red: '#e62d42',
	pink: '#d56199',
	purple: '#9141ac',
	slate: '#6f8396',
};

function accentColor(settings) {
	const accent = hasSetting(settings, 'accent-color') ? settings.get_string('accent-color') : 'blue';

	return ACCENT_COLORS[accent] ?? ACCENT_COLORS.blue;
};

function darkStyleEnabled(interfaceSettings, layoutSettings) {
	const mode = hasSetting(layoutSettings, 'style-theme-mode')
		? layoutSettings.get_string('style-theme-mode')
		: 'system';
	if (mode === 'dark')
		return true;
	if (mode === 'light')
		return false;
	return interfaceSettings.get_string('color-scheme') === 'prefer-dark';
};

function readFontSetting(settings, key, fallback) {
	if (!settings?.settings_schema?.has_key(key)) {
		return fallback;
	};
	return settings.get_int(key);
};

export class DesktopTheme {
	constructor(settings) {
		this._layoutSettings = settings;
		this._interfaceSettings = null;
		this._bmsBridge = new BlurMyShellBridge();
		this._changeTimerId = 0;
		this._onChanged = null;
	};

	enable(onChanged, onAccentChanged) {
		this._onChanged = onChanged;
		const scheduleChange = () => this._scheduleChanged();
		this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
		this._interfaceSettings.connectObject('changed::color-scheme', scheduleChange, this);

		if (hasSetting(this._interfaceSettings, 'accent-color')) {
			this._interfaceSettings.connectObject('changed::accent-color', () => {
				scheduleChange();
				onAccentChanged(this.accent);
			}, this);
		};
		this._layoutSettings.connectObject(
			'changed::style-border-radius', scheduleChange,
			'changed::style-background-blur', scheduleChange,
			'changed::style-theme-mode', scheduleChange,
			'changed::style-blur-my-shell-sync', scheduleChange,
			this);
		for (const fontKey of ['font-title-size', 'font-subtitle-size', 'font-body-size']) {
			if (this._layoutSettings.settings_schema?.has_key(fontKey)) {
				this._layoutSettings.connectObject(`changed::${fontKey}`, scheduleChange, this);
			};
		};
		this._bmsBridge.enable(() => {
			if (this._isBmsSyncEnabled())
				scheduleChange();
		});
	};

	_scheduleChanged() {
		if (this._changeTimerId) {
			return;
		};
		this._changeTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
			this._changeTimerId = 0;
			this._onChanged?.();
			return GLib.SOURCE_REMOVE;
		});
	};

	destroy() {
		if (this._changeTimerId) {
			GLib.Source.remove(this._changeTimerId);
			this._changeTimerId = 0;
		};
		this._onChanged = null;
		this._bmsBridge.destroy();
		this._interfaceSettings?.disconnectObject(this);
		this._layoutSettings.disconnectObject(this);
		this._interfaceSettings = null;
		this._layoutSettings = null;
	};

	_isBmsSyncEnabled() {
		return hasSetting(this._layoutSettings, 'style-blur-my-shell-sync') &&
			this._layoutSettings.get_boolean('style-blur-my-shell-sync');
	};

	get accent() {
		return accentColor(this._interfaceSettings);
	};

	current() {
		const dark = darkStyleEnabled(this._interfaceSettings, this._layoutSettings);
		const syncBms = this._isBmsSyncEnabled();
		const bmsState = syncBms ? this._bmsBridge.state(dark) : null;
		const blur = syncBms && bmsState?.installed
			? bmsState.blur
			: this._layoutSettings.get_boolean('style-background-blur');

		let background = dark ? '#242424' : '#ffffff';
		if (blur) {
			if (bmsState?.pipelineAvailable) {
				background = dark ? 'rgba(24, 24, 24, 0.28)' : 'rgba(255, 255, 255, 0.28)';
			} else if (bmsState?.tint) {
				const {r, g, b, a} = bmsState.tint;
				const alpha = Math.min(0.75, Math.max(0.28, a));
				background = `rgba(${r}, ${g}, ${b}, ${alpha})`;
			} else {
				background = dark ? 'rgba(36, 36, 36, 0.68)' : 'rgba(255, 255, 255, 0.68)';
			}
		}

		return {
			dark,
			blur,
			bms: {
				enabled: syncBms,
				installed: bmsState?.installed ?? false,
				pipelineAvailable: bmsState?.pipelineAvailable ?? false,
				pipelineId: bmsState?.pipelineId ?? null,
				radius: bmsState?.radius ?? 18,
				brightness: bmsState?.brightness ?? 1.0,
				tint: bmsState?.tint ?? null,
				attachPipeline: bmsState?.pipelineAvailable
					? targetActor => this._bmsBridge.attachPipeline(targetActor, bmsState.pipelineId)
					: null,
			},
			accent: accentColor(this._interfaceSettings),
			background,
			border: dark ? '#3d3d3d' : '#deddda',
			text: dark ? '#ffffff' : '#241f31',
			muted: dark ? '#c0bfbc' : '#5e5c64',
			radius: this._layoutSettings.get_int('style-border-radius'),
			fonts: {
				title: readFontSetting(this._layoutSettings, 'font-title-size', DEFAULT_FONT_TITLE),
				subtitle: readFontSetting(this._layoutSettings, 'font-subtitle-size', DEFAULT_FONT_SUBTITLE),
				body: readFontSetting(this._layoutSettings, 'font-body-size', DEFAULT_FONT_BODY),
			},
		};
	};

	styleForWidget(widget, theme = this.current()) {
		const effectiveTheme = widget?.width && widget?.height
			? {...theme, radius: effectiveBorderRadius(theme.radius, widget.width, widget.height)}
			: theme;
		return WIDGETS.get(widget.type)?.style?.(effectiveTheme) ?? surfaceStyle(effectiveTheme);
	};
};
