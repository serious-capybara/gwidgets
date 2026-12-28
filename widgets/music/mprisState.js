import {
	monotonicUs,
	variantValue,
	parseMetadata,
	boundedPosition,
	validPlayerPosition,
	evaluateTrackSwitchReset,
} from './helpers.js';

const REBUILD_SNAPSHOT_TTL_US = 15000000;
const TRACK_SWITCH_GUARD_US = 4000000;
const PLAYBACK_SNAPSHOTS = new Map();
const LYRICS_MODE_SNAPSHOTS = new Map();

function clearTrackResetState(ctrl) {
	ctrl._awaitingTrackReset = false;
	ctrl._preSwitchPos = 0;
	ctrl._preSwitchAt = 0;
};

function armTrackResetState(ctrl, preSwitchPos, nowUs) {
	if (!ctrl._awaitingTrackReset) {
		ctrl._preSwitchPos = Math.max(0, Number(preSwitchPos) || 0);
		ctrl._preSwitchAt = nowUs;
		ctrl._awaitingTrackReset = true;
	};
};

function currentLivePosition(ctrl, nowUs) {
	return typeof ctrl._livePosition === 'function' ? ctrl._livePosition(nowUs) : (ctrl._position ?? 0);
};

export function clearPlaybackSnapshots() {
	PLAYBACK_SNAPSHOTS.clear();
	LYRICS_MODE_SNAPSHOTS.clear();
};

export function clearPlayerSnapshot(name) {
	if (name) PLAYBACK_SNAPSHOTS.delete(name);
};

export function savePlaybackSnapshot(ctrl, nowUs = monotonicUs()) {
	if (ctrl?._widgetId && ctrl._card?.isLyricsMode) {
		if (ctrl._card.isLyricsMode()) {
			LYRICS_MODE_SNAPSHOTS.set(ctrl._widgetId, true);
		} else {
			LYRICS_MODE_SNAPSHOTS.delete(ctrl._widgetId);
		};
	};
	if (!ctrl?._name || !ctrl._meta?.title || typeof ctrl._livePosition !== 'function') return;
	PLAYBACK_SNAPSHOTS.set(ctrl._name, {
		name: ctrl._name,
		trackId: ctrl._trackId ?? null,
		title: ctrl._meta.title,
		artist: ctrl._meta.artist ?? null,
		length: ctrl._length,
		position: ctrl._livePosition(nowUs),
		savedAtUs: nowUs,
		playing: Boolean(ctrl._playing),
		status: ctrl._status,
		rate: Math.max(0.1, Number(ctrl._rate) || 1),
		lastRawPos: ctrl._lastRawPos,
		stalePosCount: ctrl._stalePosCount ?? 0,
		awaitingTrackReset: Boolean(ctrl._awaitingTrackReset),
		preSwitchPos: ctrl._preSwitchPos ?? 0,
		preSwitchAt: ctrl._preSwitchAt ?? 0,
	});
};

export function getPlaybackSnapshot(name, nowUs = monotonicUs()) {
	const snap = name ? PLAYBACK_SNAPSHOTS.get(name) : null;
	if (!snap) return null;
	if (nowUs - snap.savedAtUs > REBUILD_SNAPSHOT_TTL_US) {
		PLAYBACK_SNAPSHOTS.delete(name);
		return null;
	};
	return snap;
};

function takePlaybackSnapshot(name, nowUs = monotonicUs()) {
	const snap = getPlaybackSnapshot(name, nowUs);
	if (snap) PLAYBACK_SNAPSHOTS.delete(name);
	return snap;
};

export function takeLyricsModeSnapshot(widgetId) {
	if (!widgetId || !LYRICS_MODE_SNAPSHOTS.has(widgetId)) return false;
	LYRICS_MODE_SNAPSHOTS.delete(widgetId);
	return true;
};

export function createDefaultPlayerFields() {
	return {
		_name: null,
		_position: 0,
		_posAt: 0,
		_length: 0,
		_lastRawPos: null,
		_stalePosCount: 0,
		_seekPollGuardUntil: 0,
		_trackSwitchGuardUntil: 0,
		_awaitingTrackReset: false,
		_preSwitchPos: 0,
		_preSwitchAt: 0,
		_seekTarget: null,
		_meta: {title: null, artist: null, artUrl: null, asText: null},
		_playing: false,
		_status: 'Stopped',
		_canControl: false,
		_canPrev: false,
		_canNext: false,
		_canPlay: false,
		_canPause: false,
		_canSeek: false,
		_loop: 'None',
		_rate: 1,
		_trackId: null,
		_lockedTrackId: null,
		_acceptUntil: 0,
		_loopSupport: null,
		_optimisticUntil: 0,
		_browser: false,
		_remote: false,
		_metaSeq: 0,
	};
};

export function applyPlaybackStatus(ctrl, status) {
	const nowUs = monotonicUs();
	const incomingPlaying = status === 'Playing';

	if (nowUs < ctrl._optimisticUntil) {
		if (incomingPlaying === ctrl._playing) {
			ctrl._optimisticUntil = 0;
		} else {
			ctrl._status = status;
			return;
		};
	};

	if (ctrl._playing && !ctrl._controls?.seeking && ctrl._posAt > 0) {
		ctrl._position = ctrl._livePosition(nowUs);
	};
	ctrl._posAt = nowUs;
	ctrl._status = status;
	ctrl._playing = incomingPlaying;

	if (incomingPlaying) {
		ctrl._acceptUntil = nowUs + 1500000;
		if (!ctrl._browser) ctrl._lastPlayingAt[ctrl._name] = Date.now();
		if (ctrl._browser) ctrl._refreshMeta();
	};
};

export function applyMetadataChange(ctrl, meta) {
	const nowUs = monotonicUs();
	if (!meta.title) {
		if (ctrl._browser && ctrl._status !== 'Stopped' &&
			(ctrl._playing || (ctrl._status === 'Paused' && nowUs >= ctrl._acceptUntil))) {
			return;
		};
		ctrl._meta = {title: null, artist: null, artUrl: null, asText: null};
		ctrl._length = 0;
		ctrl._position = 0;
		ctrl._lockedTrackId = null;
		clearTrackResetState(ctrl);
		ctrl._metaSeq = (ctrl._metaSeq ?? 0) + 1;
		return;
	};

	const displayed = ctrl._meta;
	const sameTrack = meta.title === displayed.title && meta.artist === displayed.artist &&
		(!meta.trackId || !ctrl._trackId || meta.trackId === ctrl._trackId);

	if (ctrl._browser && !ctrl._playing && displayed.title) {
		const pinned = !ctrl._lockedTrackId || !meta.trackId || meta.trackId === ctrl._lockedTrackId;
		const acceptNew = nowUs < ctrl._acceptUntil;
		if (!(pinned && sameTrack) && !acceptNew) return;
		if (!(pinned && sameTrack) && acceptNew) ctrl._acceptUntil = 0;
	};

	if (sameTrack) {
		let mutated = false;
		const prevLength = ctrl._length;
		if (meta.artUrl !== displayed.artUrl) {
			displayed.artUrl = meta.artUrl;
			mutated = true;
		};
		if (meta.asText && !displayed.asText) {
			displayed.asText = meta.asText;
			mutated = true;
		};
		if (meta.length > 0 && meta.length !== ctrl._length) {
			ctrl._length = meta.length;
			ctrl._position = boundedPosition(ctrl._position, ctrl._length);
			ctrl._lyricsCtrl?.reloadForLength?.(displayed);
			if (prevLength > 0 && Math.abs(meta.length - prevLength) >= 2000000) {
				ctrl._scheduleTrackVerifySync?.(250, false);
			};
			mutated = true;
		};
		if (meta.trackId && !ctrl._trackId) {
			ctrl._trackId = meta.trackId;
			mutated = true;
		};
		if (ctrl._browser && !ctrl._lockedTrackId && meta.trackId) ctrl._lockedTrackId = meta.trackId;
		if (mutated) ctrl._metaSeq = (ctrl._metaSeq ?? 0) + 1;
		return;
	};

	const hadPreviousTrack = Boolean(displayed.title);
	const preSwitchLive = hadPreviousTrack && !ctrl._awaitingTrackReset
		? Math.max(currentLivePosition(ctrl, nowUs), ctrl._lastRawPos ?? 0)
		: 0;
	ctrl._meta = {title: meta.title, artist: meta.artist, artUrl: meta.artUrl, asText: meta.asText};
	ctrl._metaSeq = (ctrl._metaSeq ?? 0) + 1;
	ctrl._positionRequestId++;
	ctrl._length = meta.length;
	if (ctrl._browser) ctrl._lockedTrackId = meta.trackId ?? null;

	if (!sameTrack || meta.trackId !== ctrl._trackId) {
		ctrl._controls?.reset?.();
		ctrl._seekGeneration = (ctrl._seekGeneration ?? 0) + 1;
		ctrl._trackId = meta.trackId;
		ctrl._lastRawPos = null;
		ctrl._stalePosCount = 0;
		ctrl._seekPollGuardUntil = 0;
		ctrl._seekTarget = null;
		ctrl._clearTimer('_seekVerifyId');
		ctrl._position = 0;
		ctrl._posAt = nowUs;
		ctrl._lastPosSync = nowUs;
		if ('_lastMetaSync' in ctrl) ctrl._lastMetaSync = nowUs;
		ctrl._trustZeroUntil = nowUs + 8000000;
		ctrl._trackSwitchGuardUntil = hadPreviousTrack ? (nowUs + TRACK_SWITCH_GUARD_US) : 0;
		if (hadPreviousTrack) {
			armTrackResetState(ctrl, preSwitchLive, nowUs);
			ctrl._scheduleTrackVerifySync?.(400, true);
		} else {
			clearTrackResetState(ctrl);
			ctrl._syncPosition(true);
		};
	};
};

export function applyFullProps(ctrl, props) {
	const status = variantValue(props.PlaybackStatus) ?? 'Stopped';
	const meta = parseMetadata(variantValue(props.Metadata));
	const position = Number(variantValue(props.Position) ?? 0);
	const prevTitle = ctrl._meta?.title ?? null;
	const trackChanged = Boolean((meta.trackId && meta.trackId !== ctrl._trackId) ||
		(meta.title && meta.title !== prevTitle));
	const nowUs = monotonicUs();
	const prevLivePos = trackChanged
		? Math.max(currentLivePosition(ctrl, nowUs), ctrl._lastRawPos ?? 0)
		: 0;

	applyPlaybackStatus(ctrl, status);

	if (ctrl._status === 'Stopped' && !meta.title) {
		ctrl._meta = {title: null, artist: null, artUrl: null, asText: null};
		ctrl._length = 0;
		ctrl._lockedTrackId = null;
		clearTrackResetState(ctrl);
	} else {
		ctrl._meta = {title: meta.title, artist: meta.artist, artUrl: meta.artUrl, asText: meta.asText};
		ctrl._lockedTrackId = meta.trackId ?? null;
		if (trackChanged || meta.length > 0) ctrl._length = meta.length;
	};
	ctrl._metaSeq = (ctrl._metaSeq ?? 0) + 1;

	ctrl._canControl = Boolean(variantValue(props.CanControl) ?? false);
	ctrl._canPrev = Boolean(variantValue(props.CanGoPrevious) ?? false);
	ctrl._canNext = Boolean(variantValue(props.CanGoNext) ?? false);
	ctrl._canPlay = Boolean(variantValue(props.CanPlay) ?? false);
	ctrl._canPause = Boolean(variantValue(props.CanPause) ?? false);
	if (ctrl._remote) ctrl._canControl = ctrl._canControl || ctrl._canPlay || ctrl._canPause;
	ctrl._canSeek = Boolean(variantValue(props.CanSeek) ?? false);
	ctrl._loop = variantValue(props.LoopStatus) ?? 'None';
	ctrl._loopSupport = ctrl._remote ? false : (props.LoopStatus !== undefined ? null : false);
	ctrl._rate = Number(variantValue(props.Rate) ?? 1) || 1;

	const snap = !prevTitle ? takePlaybackSnapshot(ctrl._name, nowUs) : null;
	const sameTrackSnap = Boolean(snap &&
		meta.title === snap.title &&
		(meta.artist ?? null) === (snap.artist ?? null) &&
		(!meta.trackId || !snap.trackId || meta.trackId === snap.trackId));
	const staleSnapshotPos = sameTrackSnap && (
		(snap.lastRawPos !== null && Math.abs(position - snap.lastRawPos) < 50000) ||
		(position === 0 && snap.position > 200000)
	);

	let restoredFromSnapshot = false;
	if (staleSnapshotPos) {
		const elapsedUs = (status === 'Playing' && snap.playing)
			? Math.max(0, nowUs - snap.savedAtUs) * (ctrl._rate || snap.rate)
			: 0;
		ctrl._trackId = meta.trackId ?? snap.trackId ?? null;
		ctrl._position = boundedPosition(snap.position + elapsedUs, ctrl._length);
		ctrl._lastRawPos = snap.lastRawPos;
		ctrl._stalePosCount = snap.stalePosCount;
		ctrl._awaitingTrackReset = Boolean(snap.awaitingTrackReset);
		ctrl._preSwitchPos = snap.preSwitchPos ?? 0;
		ctrl._preSwitchAt = snap.preSwitchAt ?? 0;
		ctrl._trustZeroUntil = 0;
		restoredFromSnapshot = true;
	} else {
		if (trackChanged) {
			const hadPrevious = Boolean(prevTitle);
			ctrl._controls?.reset?.();
			ctrl._seekGeneration = (ctrl._seekGeneration ?? 0) + 1;
			ctrl._positionRequestId++;
			ctrl._trackId = meta.trackId;
			ctrl._trustZeroUntil = nowUs + 8000000;
			ctrl._trackSwitchGuardUntil = hadPrevious ? (nowUs + TRACK_SWITCH_GUARD_US) : 0;
			if (hadPrevious) {
				const basePreSwitch = ctrl._awaitingTrackReset ? ctrl._preSwitchPos : prevLivePos;
				const baseAt = ctrl._awaitingTrackReset ? ctrl._preSwitchAt : nowUs;
				const switchCheck = (status === 'Playing' || position > 0)
					? evaluateTrackSwitchReset({
						value: position,
						predicted: 0,
						nowUs,
						length: ctrl._length,
						lastRawPos: null,
						sameAsLast: false,
						trackSwitchGuardUntil: ctrl._trackSwitchGuardUntil,
						preSwitchPos: basePreSwitch,
						preSwitchAt: baseAt,
						rate: ctrl._rate,
					})
					: {confirmed: position === 0, accept: position === 0};
				if (switchCheck.confirmed) {
					clearTrackResetState(ctrl);
					ctrl._position = boundedPosition(position, ctrl._length);
				} else {
					armTrackResetState(ctrl, prevLivePos, nowUs);
					ctrl._position = 0;
				};
			} else {
				clearTrackResetState(ctrl);
				const staleSwitchPos = status === 'Playing' &&
					ctrl._length > 10000000 && position >= ctrl._length - 250000;
				ctrl._position = staleSwitchPos ? 0 : boundedPosition(position, ctrl._length);
			};
		} else if (meta.title) {
			if (meta.trackId && !ctrl._trackId) ctrl._trackId = meta.trackId;
			const liveNow = currentLivePosition(ctrl, nowUs);
			if (ctrl._awaitingTrackReset) {
				const resetCheck = evaluateTrackSwitchReset({
					value: position,
					predicted: liveNow,
					nowUs,
					length: ctrl._length,
					lastRawPos: ctrl._lastRawPos,
					sameAsLast: false,
					trackSwitchGuardUntil: ctrl._trackSwitchGuardUntil ?? 0,
					preSwitchPos: ctrl._preSwitchPos ?? 0,
					preSwitchAt: ctrl._preSwitchAt ?? 0,
					rate: ctrl._rate,
				});
				if (resetCheck.confirmed) {
					clearTrackResetState(ctrl);
					ctrl._position = boundedPosition(position, ctrl._length);
				};
			} else {
				const staleEndPos = ctrl._playing && ctrl._length > 10000000 &&
					position >= ctrl._length - 250000 && liveNow < ctrl._length - 10000000;
				const inSwitchGuard = ctrl._playing && nowUs < (ctrl._trackSwitchGuardUntil ?? 0) &&
					(position > 15000000 || (ctrl._length > 10000000 && position >= ctrl._length - 2000000));
				if (position > 0 && !staleEndPos && !inSwitchGuard) {
					ctrl._position = boundedPosition(position, ctrl._length);
				};
			};
		};
		ctrl._lastRawPos = null;
		ctrl._stalePosCount = 0;
	};

	ctrl._posAt = nowUs;
	ctrl._lastPosSync = nowUs;
	if ('_lastMetaSync' in ctrl) ctrl._lastMetaSync = nowUs;
	ctrl._seekPollGuardUntil = 0;
	ctrl._seekTarget = null;
	ctrl._clearTimer('_seekVerifyId');
	ctrl._render();

	if (!restoredFromSnapshot && trackChanged && ctrl._trackSwitchGuardUntil > nowUs && ctrl._position === 0) {
		ctrl._scheduleTrackVerifySync?.(400, true);
	} else if (!restoredFromSnapshot && (trackChanged || (ctrl._playing && ctrl._position === 0))) {
		ctrl._syncPosition(true);
	} else if (ctrl._playing) {
		ctrl._syncPosition(false);
	};
};

export function applyPropertiesChanged(ctrl, changed) {
	const wasPlaying = ctrl._playing;
	if (changed.PlaybackStatus !== undefined) {
		applyPlaybackStatus(ctrl, variantValue(changed.PlaybackStatus));
		if (ctrl._playing) {
			ctrl._syncPosition(false);
			if (!wasPlaying && !ctrl._remote) ctrl._schedulePostSeekSync(450);
		};
	};

	if (changed.Metadata !== undefined) {
		applyMetadataChange(ctrl, parseMetadata(changed.Metadata));
	};

	if (changed.Rate !== undefined) {
		const nowUs = monotonicUs();
		if (ctrl._playing && !ctrl._controls?.seeking && ctrl._posAt > 0) {
			ctrl._position = ctrl._livePosition(nowUs);
			ctrl._posAt = nowUs;
		};
		ctrl._rate = Number(variantValue(changed.Rate)) || 1;
	};

	if (changed.Position !== undefined) {
		const value = Number(variantValue(changed.Position));
		const nowUs = monotonicUs();
		const ignoreBounce = nowUs < ctrl._seekPollGuardUntil && ctrl._seekTarget !== null &&
			Math.abs(ctrl._seekTarget - ctrl._positionBeforeSeek) >= 1000000 &&
			Math.abs(value - ctrl._positionBeforeSeek) < 600000 &&
			Math.abs(value - ctrl._seekTarget) > 800000;
		const liveNow = currentLivePosition(ctrl, nowUs);
		const sameAsLast = ctrl._lastRawPos !== null && Math.abs(value - ctrl._lastRawPos) < 50000;
		let blockedBySwitch = false;
		if (ctrl._awaitingTrackReset) {
			const resetCheck = evaluateTrackSwitchReset({
				value,
				predicted: liveNow,
				nowUs,
				length: ctrl._length,
				lastRawPos: ctrl._lastRawPos,
				sameAsLast,
				trackSwitchGuardUntil: ctrl._trackSwitchGuardUntil ?? 0,
				preSwitchPos: ctrl._preSwitchPos ?? 0,
				preSwitchAt: ctrl._preSwitchAt ?? 0,
				rate: ctrl._rate,
			});
			if (resetCheck.accept) {
				clearTrackResetState(ctrl);
			} else {
				blockedBySwitch = true;
			};
		};
		const ignoreStaleSwitch = !ctrl._awaitingTrackReset && ctrl._playing && (
			(nowUs < (ctrl._trackSwitchGuardUntil ?? 0) &&
				(value > 15000000 || (ctrl._length > 10000000 && value >= ctrl._length - 2000000))) ||
			(ctrl._length > 10000000 && value >= ctrl._length - 250000 && liveNow < ctrl._length - 10000000)
		);
		if (blockedBySwitch) {
			ctrl._lastRawPos = value;
			ctrl._stalePosCount = sameAsLast ? (ctrl._stalePosCount ?? 0) + 1 : 0;
		} else if (!ignoreBounce && !ignoreStaleSwitch) {
			const trustZero = nowUs < ctrl._trustZeroUntil;
			ctrl._lastRawPos = value;
			ctrl._stalePosCount = 0;
			if (validPlayerPosition(value, liveNow, ctrl._length, ctrl._status, trustZero)) {
				ctrl._positionRequestId++;
				ctrl._position = boundedPosition(value, ctrl._length);
				ctrl._posAt = nowUs;
				ctrl._lastPosSync = nowUs;
				ctrl._seekPollGuardUntil = 0;
				ctrl._clearTimer('_seekVerifyId');
			};
		};
	};

	if (changed.CanControl !== undefined) ctrl._canControl = Boolean(variantValue(changed.CanControl));
	if (changed.CanGoPrevious !== undefined) ctrl._canPrev = Boolean(variantValue(changed.CanGoPrevious));
	if (changed.CanGoNext !== undefined) ctrl._canNext = Boolean(variantValue(changed.CanGoNext));
	if (changed.CanPlay !== undefined) ctrl._canPlay = Boolean(variantValue(changed.CanPlay));
	if (changed.CanPause !== undefined) ctrl._canPause = Boolean(variantValue(changed.CanPause));
	if (ctrl._remote && (changed.CanPlay !== undefined || changed.CanPause !== undefined) && changed.CanControl === undefined) {
		ctrl._canControl = ctrl._canControl || ctrl._canPlay || ctrl._canPause;
	};
	if (changed.CanSeek !== undefined) ctrl._canSeek = Boolean(variantValue(changed.CanSeek));
	if (changed.LoopStatus !== undefined) {
		ctrl._loop = variantValue(changed.LoopStatus);
		if (ctrl._loopSupport === false) ctrl._loopSupport = null;
	};

	ctrl._ensureTimer();
	ctrl._render();
};

export function applySeekedSignal(ctrl, position) {
	const nowUs = monotonicUs();
	const sameAsLast = ctrl._lastRawPos !== null && Math.abs(position - ctrl._lastRawPos) < 50000;
	if (ctrl._awaitingTrackReset) {
		const resetCheck = evaluateTrackSwitchReset({
			value: position,
			predicted: currentLivePosition(ctrl, nowUs),
			nowUs,
			length: ctrl._length,
			lastRawPos: ctrl._lastRawPos,
			sameAsLast,
			trackSwitchGuardUntil: ctrl._trackSwitchGuardUntil ?? 0,
			preSwitchPos: ctrl._preSwitchPos ?? 0,
			preSwitchAt: ctrl._preSwitchAt ?? 0,
			rate: ctrl._rate,
		});
		if (!resetCheck.accept) {
			ctrl._lastRawPos = position;
			ctrl._stalePosCount = sameAsLast ? (ctrl._stalePosCount ?? 0) + 1 : 0;
			return;
		};
	};
	clearTrackResetState(ctrl);
	ctrl._positionRequestId++;
	ctrl._lastRawPos = position;
	ctrl._stalePosCount = 0;
	ctrl._position = boundedPosition(position, ctrl._length);
	ctrl._posAt = nowUs;
	ctrl._lastPosSync = nowUs;
	ctrl._seekPollGuardUntil = 0;
	ctrl._seekTarget = null;
	ctrl._clearTimer('_seekVerifyId');
	ctrl._trustZeroUntil = nowUs + 1500000;
	if (ctrl._browser && ctrl._playing && position < 500000) {
		ctrl._acceptUntil = nowUs + 1500000;
	};
	ctrl._render();
};
