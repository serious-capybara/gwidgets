import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {surfaceStyle, watchSettings} from '../../utils/widget.js';
import {SUPPORTED_RATIOS} from '../../utils/widgetSize.js';
import {VERTICAL, HORIZONTAL} from '../../compatibility.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {getDataDir, loadJsonFromFileAsync, saveJsonToFileAsync} from '../../utils/storage.js';
import {getSharedHttpSession} from '../../utils/http.js';
import {cssColorToRgba} from '../../utils/colors.js';
import {
	profileUrlFor,
	normalizeUsername,
	isValidUsername,
	storageId,
	fetchGithubContributions,
	loadGithubAvatar,
	clearGithubCache,
} from './api.js';
import {
	formatCount,
	computeStats,
	computeGithubLayout,
	createHeatmapView,
	createStatsView,
} from './heatmap.js';

export const type = 'github';
export const label = 'GitHub Activity';
export const stylesheet = 'widgets/github/stylesheet.css';
export const defaultSize = '20:9';
export const supportedSizes = SUPPORTED_RATIOS;

const REFRESH_INTERVAL = 600;

function settingBoolean(settings, key, fallback = false) {
	return settings?.get_boolean(key) ?? fallback;
};

function settingString(settings, key) {
	return settings?.get_string(key) ?? '';
};

export function cleanup() {
	clearGithubCache();
};

export function style(theme) {
	return surfaceStyle(theme);
};

export function formatCommitBadge(yearTotal, metrics) {
	const countText = formatCount(yearTotal);
	const availW = metrics?.layout?.badgeAvailW ?? 0;
	const font = metrics?.layout?.badge ?? 10;
	if (availW >= Math.ceil(font * 6.0)) {
		return _('%s commits').format(countText);
	};
	return countText;
};

function configureSingleLine(labelWidget, ellipsize = Pango.EllipsizeMode.END) {
	labelWidget.clutter_text.line_wrap = false;
	labelWidget.clutter_text.single_line_mode = true;
	labelWidget.clutter_text.ellipsize = ellipsize;
};

export function render({body, widget, theme, sizeForWidget, settings, refresh, editMode = false, isPreview = false}) {
	if (!isPreview) {
		watchSettings(body, settings, ['github-username', 'github-use-green'], refresh);
	};

	const useGreen = settingBoolean(settings, 'github-use-green');
	const [refW, refH] = sizeForWidget ? sizeForWidget(widget) : [480, 216];
	const metrics = computeGithubLayout(refW, refH, theme, useGreen, {editMode, isPreview});
	const {textColor, mutedColor, levelColors, emptyCellColor, isMini, stackedHeader, showFooter, legendMode, layout} = metrics;
	const textRgba = a => cssColorToRgba(textColor, a);
	const avatarSize = layout.avatar;

	const dataFilePath = GLib.build_filenamev([getDataDir('github'), `github-${storageId(widget?.id)}.json`]);
	const configuredUsername = normalizeUsername(settingString(settings, 'github-username'));
	const settingsUsername = isValidUsername(configuredUsername) ? configuredUsername : '';
	let username = settingsUsername;

	const state = {
		timerId: null,
		editing: false,
		requestGeneration: 0,
		cancellable: new Gio.Cancellable(),
		deferredRefresh: false,
		nextFetchAtMs: 0,
	};
	let session = isPreview ? null : getSharedHttpSession();
	let latestByDate = new Map();

	body.set_clip_to_allocation(true);

	const mainBox = new St.BoxLayout({
		...VERTICAL,
		x_expand: true,
		y_expand: true,
		style: `spacing: ${layout.spacing}px;`,
	});
	body.add_child(mainBox);

	const headerBox = new St.BoxLayout({
		...HORIZONTAL,
		x_align: Clutter.ActorAlign.FILL,
		x_expand: true,
		style: `spacing: ${layout.headerGap}px;${!stackedHeader && layout.editRightReserve > 0 ? ` padding-right: ${layout.editRightReserve}px;` : ''}`,
	});

	const avatarInitialsLabel = new St.Label({
		style_class: 'widget-github-bold',
		text: '',
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
		style: `font-size: ${Math.max(6, Math.round(avatarSize * 0.4))}px; color: ${textColor};`,
	});

	const avatarWidget = new St.Bin({
		style_class: 'widget-github-avatar',
		child: avatarInitialsLabel,
		reactive: true,
		can_focus: true,
		track_hover: true,
		accessible_name: _('Open GitHub profile'),
		style: `background-color: ${textRgba(0.15)}; width: ${avatarSize}px; height: ${avatarSize}px;`,
		y_align: Clutter.ActorAlign.CENTER,
		x_expand: false,
	});

	const usernameLabel = new St.Label({
		style_class: 'widget-github-bold',
		text: _('Click to set username'),
		x_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.CENTER,
		style: `font-size: ${layout.username}px; color: ${textColor};${stackedHeader && layout.editRightReserve > 0 ? ` padding-right: ${layout.editRightReserve}px;` : ''}`,
		reactive: true,
		can_focus: true,
		accessible_name: _('Edit GitHub username'),
	});
	configureSingleLine(usernameLabel, Pango.EllipsizeMode.END);

	const usernameEntry = new St.Entry({
		can_focus: true,
		x_expand: true,
		y_align: Clutter.ActorAlign.CENTER,
		style: `font-size: ${layout.username}px; color: ${textColor}; width: ${stackedHeader ? layout.entryWidth : Math.max(40, layout.entryWidth - avatarSize - layout.headerGap)}px;`,
	});
	usernameEntry.hide();

	const badgeEllipsize = layout.badgeAvailW >= Math.ceil(layout.badge * 2.6)
		? Pango.EllipsizeMode.NONE
		: Pango.EllipsizeMode.END;
	const badgeLabel = new St.Label({
		style_class: stackedHeader ? 'widget-github-secondary' : 'widget-github-bold',
		text: '',
		x_expand: false,
		x_align: stackedHeader ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
		y_align: Clutter.ActorAlign.CENTER,
		style: `font-size: ${layout.badge}px; color: ${stackedHeader ? mutedColor : textColor};${stackedHeader && layout.row2EditReserve > 0 ? ` padding-right: ${layout.row2EditReserve}px;` : ''}`,
	});
	configureSingleLine(badgeLabel, badgeEllipsize);

	const statusFont = layout.footerFont || Math.max(8, layout.badge);
	const statusLabel = new St.Label({
		style_class: 'widget-github-secondary',
		text: isMini ? _('Set user') : _('Click username to configure'),
		x_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		y_align: Clutter.ActorAlign.CENTER,
		style: `font-size: ${statusFont}px; color: ${mutedColor};`,
	});
	configureSingleLine(statusLabel, Pango.EllipsizeMode.END);
	const setStatus = text => {
		statusLabel.text = text;
	};

	let headerTitleCol = null;
	if (stackedHeader) {
		headerTitleCol = new St.BoxLayout({
			...VERTICAL,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
			style: 'spacing: 2px;',
		});
		headerTitleCol.add_child(usernameLabel);
		headerTitleCol.add_child(badgeLabel);
		headerBox.add_child(avatarWidget);
		headerBox.add_child(headerTitleCol);
		headerBox.add_child(usernameEntry);
	} else {
		headerBox.add_child(avatarWidget);
		headerBox.add_child(usernameLabel);
		headerBox.add_child(usernameEntry);
		headerBox.add_child(badgeLabel);
	};
	mainBox.add_child(headerBox);

	const heatmap = createHeatmapView({
		metrics,
		useGreen,
		emptyCellColor,
		ownerActor: mainBox,
	});
	mainBox.add_child(heatmap.actor);

	const statsView = createStatsView(metrics);
	if (statsView) mainBox.add_child(statsView.actor);

	if (showFooter) {
		const footerBox = new St.BoxLayout({
			...HORIZONTAL,
			x_align: Clutter.ActorAlign.FILL,
			x_expand: true,
			style: 'spacing: 6px;',
		});
		footerBox.add_child(statusLabel);

		if (legendMode !== 'none') {
			const legendBox = new St.BoxLayout({
				y_align: Clutter.ActorAlign.CENTER,
				x_align: Clutter.ActorAlign.END,
				x_expand: false,
				style_class: 'widget-github-legend',
			});
			const legendFont = layout.footerFont || 10;
			const legendCellSize = Math.max(5, Math.min(11, Math.round(legendFont * 0.82)));
			if (legendMode === 'full') {
				legendBox.add_child(new St.Label({
					style_class: 'widget-github-secondary widget-github-legend-less',
					text: _('Less'),
					y_align: Clutter.ActorAlign.CENTER,
					style: `font-size: ${legendFont}px; color: ${mutedColor};`,
				}));
			};
			for (const color of [emptyCellColor, ...levelColors.slice().reverse()]) {
				legendBox.add_child(new St.Widget({
					style_class: 'widget-github-legend-cell',
					y_align: Clutter.ActorAlign.CENTER,
					style: `background-color: ${color}; width: ${legendCellSize}px; height: ${legendCellSize}px;`,
				}));
			};
			if (legendMode === 'full') {
				legendBox.add_child(new St.Label({
					style_class: 'widget-github-secondary widget-github-legend-more',
					text: _('More'),
					y_align: Clutter.ActorAlign.CENTER,
					style: `font-size: ${legendFont}px; color: ${mutedColor};`,
				}));
			};
			footerBox.add_child(legendBox);
		};
		mainBox.add_child(footerBox);
	};

	const renderContributionStats = byDate => {
		if (statsView) statsView.renderStats(computeStats(byDate));
	};

	const loadAvatar = () => {
		if (state.cancellable.is_cancelled()) return;
		if (!isValidUsername(username)) {
			avatarInitialsLabel.text = '?';
			avatarInitialsLabel.show();
			avatarWidget.set_style(`background-color: ${textRgba(0.15)}; width: ${avatarSize}px; height: ${avatarSize}px;`);
			return;
		};

		const requestedUsername = username;
		const avatarPath = GLib.build_filenamev([getDataDir('github'), `avatar-${requestedUsername}.png`]);
		const applyAvatarUri = uri => {
			avatarInitialsLabel.hide();
			avatarWidget.set_style(`background-image: url("${uri}"); width: ${avatarSize}px; height: ${avatarSize}px;`);
		};
		const applyInitials = initials => {
			avatarInitialsLabel.text = initials;
			avatarInitialsLabel.show();
			avatarWidget.set_style(`background-color: ${textRgba(0.15)}; width: ${avatarSize}px; height: ${avatarSize}px;`);
		};

		if (!session) {
			applyInitials(requestedUsername.slice(0, 2).toUpperCase());
			return;
		};

		loadGithubAvatar({
			session,
			username: requestedUsername,
			avatarPath,
			cancellable: state.cancellable,
			isCurrentUser: () => requestedUsername === username,
			onCachedOrSaved: applyAvatarUri,
			onInitials: applyInitials,
		});
	};

	const updateHeader = () => {
		usernameLabel.text = username || _('Click to set username');
		loadAvatar();
	};

	const fetchContributions = () => {
		if (!session || state.cancellable.is_cancelled() || !isValidUsername(username)) return;
		setStatus(isMini ? '…' : _('Fetching…'));

		const requestedUsername = username;
		const requestGeneration = ++state.requestGeneration;

		fetchGithubContributions(
			session,
			requestedUsername,
			state.cancellable,
			() => !state.cancellable.is_cancelled() && requestGeneration === state.requestGeneration &&
				requestedUsername === username && mainBox.get_parent() === body,
			({byDate, yearTotal}) => {
				badgeLabel.text = formatCommitBadge(yearTotal, metrics);
				const now = GLib.DateTime.new_now_local();
				setStatus(isMini ? now.format('%H:%M') : _('Synced %s').format(now.format('%H:%M')));
				latestByDate = byDate;
				heatmap.renderMatrix(byDate);
				saveJsonToFileAsync(dataFilePath, {
					username: requestedUsername,
					fetchedAt: Date.now(),
					total: {parsed: yearTotal},
					contributions: [...byDate.entries()].map(([date, count]) => ({date, count})),
				}, state.cancellable);
				renderContributionStats(byDate);
			},
			() => {
				const cached = latestByDate.size > 0;
				setStatus(isMini
					? (cached ? _('Cached') : _('Error'))
					: (cached ? _('Offline — cached') : _('Error loading')));
			}
		);
	};

	const startEdit = () => {
		if (state.editing) return;
		state.editing = true;
		usernameEntry.text = username;
		if (stackedHeader && headerTitleCol) {
			avatarWidget.hide();
			headerTitleCol.hide();
		} else {
			usernameLabel.hide();
		};
		usernameEntry.show();
		global.stage.set_key_focus(usernameEntry);
	};

	const endEdit = commit => {
		if (!state.editing) return;
		state.editing = false;
		const submitted = normalizeUsername(usernameEntry.get_text());
		usernameEntry.hide();
		if (stackedHeader && headerTitleCol) {
			avatarWidget.show();
			headerTitleCol.show();
		} else {
			usernameLabel.show();
		};
		if (global.stage.get_key_focus() === usernameEntry) {
			global.stage.set_key_focus(null);
		};
		if (!commit || submitted === username) return;
		if (!isValidUsername(submitted)) {
			setStatus(_('Invalid GitHub username'));
			return;
		};
		if (settings) {
			settings.set_string('github-username', submitted);
			return;
		};
		username = submitted;
		state.requestGeneration++;
		latestByDate = new Map();
		badgeLabel.text = '';
		saveJsonToFileAsync(dataFilePath, {username}, state.cancellable);
		updateHeader();
		heatmap.renderMatrix(new Map());
		renderContributionStats(new Map());
		fetchContributions();
	};

	usernameLabel.connectObject('button-press-event', (_actor, event) => {
		if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
		startEdit();
		return Clutter.EVENT_STOP;
	}, 'key-press-event', (_actor, event) => {
		const sym = event.get_key_symbol();
		if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
			startEdit();
			return Clutter.EVENT_STOP;
		};
		return Clutter.EVENT_PROPAGATE;
	}, mainBox);

	const openProfile = () => {
		if (!isValidUsername(username)) return false;
		Gio.AppInfo.launch_default_for_uri_async(profileUrlFor(username), null, null, (_source, result) => {
			try {
				Gio.AppInfo.launch_default_for_uri_finish(result);
			} catch (error) {
				console.warn(`Could not open GitHub profile: ${error.message}`);
			};
		});
		return true;
	};

	avatarWidget.connectObject('button-release-event', (_actor, event) => {
		if (event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
		return openProfile() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
	}, 'key-press-event', (_actor, event) => {
		const sym = event.get_key_symbol();
		if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
			return openProfile() ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
		};
		return Clutter.EVENT_PROPAGATE;
	}, mainBox);

	usernameEntry.clutter_text.connectObject('key-press-event', (_actor, event) => {
		const sym = event.get_key_symbol();
		if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
			endEdit(true);
			return Clutter.EVENT_STOP;
		};
		if (sym === Clutter.KEY_Escape) {
			endEdit(false);
			return Clutter.EVENT_STOP;
		};
		return Clutter.EVENT_PROPAGATE;
	}, mainBox);
	usernameEntry.clutter_text.connectObject('key-focus-out', () => endEdit(false), mainBox);

	const scheduleTimer = (delaySeconds = REFRESH_INTERVAL) => {
		if (isPreview) return;
		if (state.timerId) {
			GLib.Source.remove(state.timerId);
			state.timerId = null;
		};
		const safeDelay = Math.max(1, Math.ceil(delaySeconds));
		state.nextFetchAtMs = Date.now() + safeDelay * 1000;
		if (!mainBox.mapped) {
			state.deferredRefresh = true;
			return;
		};
		state.timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, safeDelay, () => {
			state.timerId = null;
			if (state.cancellable.is_cancelled() || mainBox.get_parent() !== body) {
				return GLib.SOURCE_REMOVE;
			};
			if (!mainBox.mapped) {
				state.deferredRefresh = true;
				return GLib.SOURCE_REMOVE;
			};
			fetchContributions();
			scheduleTimer(REFRESH_INTERVAL);
			return GLib.SOURCE_REMOVE;
		});
	};

	mainBox.connectObject('notify::mapped', () => {
		if (state.cancellable.is_cancelled() || mainBox.get_parent() !== body) return;
		if (mainBox.mapped) {
			if (!isPreview && username && (state.deferredRefresh || (state.nextFetchAtMs > 0 && Date.now() >= state.nextFetchAtMs))) {
				state.deferredRefresh = false;
				fetchContributions();
				scheduleTimer(REFRESH_INTERVAL);
			} else if (!isPreview && username && !state.timerId && state.nextFetchAtMs > 0) {
				scheduleTimer((state.nextFetchAtMs - Date.now()) / 1000);
			};
		} else if (state.timerId) {
			GLib.Source.remove(state.timerId);
			state.timerId = null;
			state.deferredRefresh = true;
		};
	}, mainBox);

	mainBox.connectObject('destroy', () => {
		if (state.cancellable.is_cancelled()) return;
		state.requestGeneration++;
		if (state.timerId) {
			GLib.Source.remove(state.timerId);
			state.timerId = null;
		};
		heatmap.destroy();
		usernameLabel.disconnectObject(mainBox);
		avatarWidget.disconnectObject(mainBox);
		usernameEntry.clutter_text.disconnectObject(mainBox);
		state.cancellable.cancel();
		session = null;
		latestByDate.clear();
		if (global.stage.get_key_focus() === usernameEntry) {
			global.stage.set_key_focus(null);
		};
	}, mainBox);

	const loadContributionsCache = data => {
		if (!data || !Array.isArray(data.contributions) || data.username !== username) return false;
		const cached = new Map();
		for (const d of data.contributions) {
			if (d && typeof d.date === 'string') {
				cached.set(d.date, Number(d.count) || 0);
			};
		};
		if (cached.size === 0) return false;

		latestByDate = cached;
		heatmap.renderMatrix(cached);
		const yearKeys = Object.keys(data.total || {});
		const latestYear = yearKeys.length ? yearKeys[yearKeys.length - 1] : null;
		const sumAll = [...cached.values()].reduce((a, b) => a + b, 0);
		const yearTotal = latestYear !== null ? (data.total[latestYear] ?? sumAll) : sumAll;
		badgeLabel.text = formatCommitBadge(yearTotal, metrics);
		setStatus(isMini ? _('Cached') : _('Cached offline'));
		renderContributionStats(cached);
		const fetchedAt = Number(data.fetchedAt);
		return Number.isFinite(fetchedAt) ? Math.max(0, Date.now() - fetchedAt) : null;
	};

	heatmap.renderMatrix(null);
	renderContributionStats(new Map());
	updateHeader();

	if (isPreview) {
		setStatus(isMini ? _('Preview') : _('GitHub Activity'));
		return;
	};

	loadJsonFromFileAsync(dataFilePath, (savedData, loadError) => {
		if (state.cancellable.is_cancelled() || mainBox.get_parent() !== body) return;

		if (!settingsUsername && savedData && typeof savedData.username === 'string') {
			const savedUsername = normalizeUsername(savedData.username);
			if (isValidUsername(savedUsername)) {
				username = savedUsername;
				updateHeader();
			};
		};

		if (username) {
			const cacheAgeMs = loadContributionsCache(savedData);
			const ttlMs = REFRESH_INTERVAL * 1000;
			if (cacheAgeMs === false || cacheAgeMs === null || cacheAgeMs >= ttlMs) {
				fetchContributions();
				scheduleTimer(REFRESH_INTERVAL);
			} else {
				scheduleTimer((ttlMs - cacheAgeMs) / 1000);
			};
		} else if (!loadError) {
			saveJsonToFileAsync(dataFilePath, {username}, state.cancellable);
		};
	}, state.cancellable);
};
