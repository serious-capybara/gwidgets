import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {warn} from '../../logger.js';
import {
	isBrowserName,
	isRemoteBridge,
	monotonicUs,
	boundedPosition,
	resolvePolledPosition,
	parseMetadata,
} from './helpers.js';
import {clearArtworkCache} from './artwork.js';
import {MprisTransport} from './transport.js';
import {MusicControls} from './controls.js';
import {MprisWatcher} from './mprisWatcher.js';
import {
	createDefaultPlayerFields,
	applyPlaybackStatus,
	applyMetadataChange,
	applyFullProps,
	applyPropertiesChanged,
	applySeekedSignal,
	savePlaybackSnapshot,
	takeLyricsModeSnapshot,
	clearPlayerSnapshot,
} from './mprisState.js';
import {LyricsController} from './lyricsController.js';

const LYRICS_TICK_MS = 100;
const PLAYBACK_TICK_MS = 250;
const FALLBACK_SCAN_MS = 3000;
const META_SYNC_US = 3000000;
const LOOP_CYCLE = ['None', 'Playlist', 'Track'];

export class Controller {
	constructor(card, bus, settings, editMode = false, widgetId = null) {
		this._card = card;
		this._bus = bus;
		this._settings = settings;
		this._editMode = Boolean(editMode);
		this._widgetId = widgetId ?? 'default';
		if (this._card?.lyricsView) {
			this._card.lyricsView._editMode = this._editMode;
		};
		this._timerId = 0;
		this._timerInterval = 0;
		this._reconsiderTimer = 0;
		this._idlePollId = 0;
		this._unreadyRetries = 0;
		this._rescanRequested = false;
		this._currentSender = null;
		this._identity = null;
		this._remoteSyncId = 0;
		this._seekVerifyId = 0;
		this._switchVerifyId = 0;
		this._positionBeforeSeek = 0;
		this._trustZeroUntil = 0;
		this._lastPosSync = 0;
		this._lastMetaSync = 0;
		this._positionRequestId = 0;
		this._lastPlayerScan = 0;
		this._scanPending = false;
		this._generation = 0;
		this._seekGeneration = 0;
		this._metaSeq = 0;
		this._resetFields();
		this._cancellable = new Gio.Cancellable();
		this._transport = new MprisTransport(bus, this._cancellable);
		this._watcher = new MprisWatcher(bus, () => this._cancellable.is_cancelled() || !this._card);
		this._lastPlayingAt = {};
		this._lyricsCtrl = new LyricsController(card, {
			onTimingChanged: () => this._ensureTimer(),
			getLivePosition: () => this._livePosition(),
			getLength: () => this._length,
			onSyncAfterOpen: () => {
				this._syncPosition(false);
				this._render();
			},
		});
		this._controls = new MusicControls(card, {
			isEditMode: () => this._editMode,
			hasPlayer: () => Boolean(this._name),
			getLength: () => this._length,
			getLivePosition: () => this._livePosition(),
			onLoop: () => this._cycleLoop(),
			onPrev: () => this._callMethod('Previous', true),
			onPlayPause: () => this._togglePlayPause(),
			onNext: () => this._callMethod('Next', true),
			onOpenLyrics: () => this._toggleLyricsMode(true),
			onCloseLyrics: () => this._toggleLyricsMode(false),
			onLyricClicked: index => this._onLyricClicked(index),
			onSeekCommit: target => this._seekToPosition(target),
		});
		this._bindBackgroundSetting();
		this._bindMappedState();
		if (takeLyricsModeSnapshot(this._widgetId)) {
			this._card?.setLyricsMode?.(true);
		};
	};

	_bindMappedState() {
		const container = this._card?.container;
		if (!container) return;
		container.connectObject('notify::mapped', () => {
			if (this._cancellable.is_cancelled() || !this._card) return;
			if (container.mapped) {
				if (this._name) {
					this._syncStatus();
					this._syncPosition(true);
					if (this._playing) this._refreshMeta();
				};
				if (!this._playing) {
					this._scheduleReconsider(50);
				};
				this._render();
				this._ensureTimer();
			} else {
				this._controls?.reset?.();
				this._clearTimer('_timerId');
				this._clearTimer('_idlePollId');
				this._timerInterval = 0;
			};
		}, this);
	};

	get _lyrics() {
		return this._lyricsCtrl._lyrics;
	};

	set _lyrics(value) {
		this._lyricsCtrl._lyrics = value;
	};

	_bindBackgroundSetting() {
		this._card.setBlurredBackground(this._settings.get_boolean('music-blurred-background'));
		this._settings.connectObject('changed::music-blurred-background', () => {
			this._card.setBlurredBackground(this._settings.get_boolean('music-blurred-background'));
		}, this);
	};

	_desiredTickMs() {
		if (!this._playing || !this._card?.container?.mapped) return 0;
		if (this._card?.isLyricsMode() && this._lyricsCtrl.synced) return LYRICS_TICK_MS;
		return PLAYBACK_TICK_MS;
	};

	_livePosition(nowUs = monotonicUs()) {
		let pos = this._position;
		if (this._playing && !this._controls?.seeking && this._posAt > 0) {
			const rate = Math.max(0.1, Number(this._rate) || 1);
			pos = this._position + rate * Math.max(0, nowUs - this._posAt);
		};
		return boundedPosition(pos, this._length);
	};

	async start() {
		if (this._cancellable.is_cancelled() || !this._card) return;
		if (!this._bus) {
			this._renderEmpty();
			return;
		};

		const generation = ++this._generation;
		this._lastPlayerScan = monotonicUs();
		this._installNameOwnerWatch();
		const bestRow = await this._pickActive();
		if (this._cancellable.is_cancelled() || generation !== this._generation) return;

		if (bestRow && typeof bestRow.name === 'string' && bestRow.name) {
			this._name = bestRow.name;
			this._wire(bestRow.name);
			this._applyProps(bestRow.props);
			this._ensureTimer();
			return;
		};

		this._renderEmpty();
		this._ensureTimer();
		if (this._transport.sawUnready && this._unreadyRetries < 3) {
			this._unreadyRetries++;
			this._scheduleReconsider(400);
		};
	};

	_installNameOwnerWatch() {
		this._watcher.watchOwner(
			() => this._name,
			fromOwnerChange => {
				this._lastPlayerScan = monotonicUs();
				if (fromOwnerChange) {
					this._unreadyRetries = 0;
				};
				this._scheduleReconsider(fromOwnerChange ? 150 : 80);
			},
			{
				getCurrentSender: () => this._currentSender,
				isPlaying: () => this._playing,
			}
		);
	};

	_renderEmpty() {
		this._card?.update({
			trackKey: null,
			title: null, artist: null, artUrl: null, playing: false, position: 0, length: 0,
			canControl: false, canPrev: false, canNext: false, canPlay: false, canPause: false, canSeek: false,
		});
		this._lyricsCtrl.sync(0, this._meta);
	};

	_pickActive() {
		return this._transport.pickActive(this._settings.get_boolean('music-ignore-browsers'), this._lastPlayingAt);
	};

	_wire(name) {
		if (this._cancellable.is_cancelled() || typeof name !== 'string' || !name) return;

		this._generation++;
		this._seekGeneration++;
		this._metaSeq = (this._metaSeq ?? 0) + 1;
		const wireGeneration = this._generation;
		this._currentSender = null;
		this._identity = null;
		this._lastPlayerScan = monotonicUs();
		this._lastMetaSync = 0;
		this._clearTimer('_remoteSyncId');
		this._clearTimer('_seekVerifyId');
		this._clearTimer('_switchVerifyId');

		this._transport.getNameOwner(name).then(owner => {
			if (!this._cancellable.is_cancelled() && wireGeneration === this._generation && name === this._name) {
				this._currentSender = owner;
			};
		});
		this._transport.readIdentity(name).then(identity => {
			if (!this._cancellable.is_cancelled() && wireGeneration === this._generation && name === this._name && identity) {
				this._identity = identity;
				if (!this._meta?.title && this._playing) {
					this._render();
				};
			};
		});

		this._browser = isBrowserName(name);
		this._remote = isRemoteBridge(name);
		this._lockedTrackId = null;
		this._acceptUntil = 0;
		this._optimisticUntil = 0;
		this._lastRawPos = null;
		this._stalePosCount = 0;
		this._seekPollGuardUntil = 0;
		this._trackSwitchGuardUntil = 0;
		this._awaitingTrackReset = false;
		this._preSwitchPos = 0;
		this._preSwitchAt = 0;
		this._seekTarget = null;
		this._loopSupport = null;

		this._watcher.watchPlayer(name, {
			isActive: () => name === this._name,
			onPropertiesChanged: changed => applyPropertiesChanged(this, changed),
			onSeeked: position => applySeekedSignal(this, position),
			onVanished: () => {
				const wasRemote = this._remote;
				clearPlayerSnapshot(name);
				this._resetPlayerState();
				this._renderEmpty();
				this._ensureTimer();
				this._scheduleReconsider(wasRemote ? 350 : 150);
			},
		});
	};

	_resetFields() {
		Object.assign(this, createDefaultPlayerFields());
	};

	_resetPlayerState() {
		this._generation++;
		this._seekGeneration++;
		const metaSeq = (this._metaSeq ?? 0) + 1;
		this._currentSender = null;
		this._identity = null;
		this._clearTimer('_remoteSyncId');
		this._clearTimer('_seekVerifyId');
		this._clearTimer('_switchVerifyId');
		this._watcher.clearPlayerWatch();
		this._resetFields();
		this._metaSeq = metaSeq;
	};

	async _refreshMeta() {
		if (!this._name || this._cancellable.is_cancelled()) return;
		const player = this._name;
		const generation = this._generation;
		const metaSeq = this._metaSeq;
		const meta = await this._transport.readMetadata(player);
		if (this._cancellable.is_cancelled() || !this._card || !meta || player !== this._name ||
			generation !== this._generation || metaSeq !== this._metaSeq) return;
		applyMetadataChange(this, meta);
		this._render();
	};

	_applyProps(props) {
		applyFullProps(this, props);
	};

	_syncFallbackPoll() {
		const needPoll = Boolean(
			this._card?.container?.mapped &&
			!this._cancellable.is_cancelled() &&
			((!this._name && this._transport.lastCandidateCount > 0) || (this._name && !this._playing))
		);
		if (!needPoll) {
			this._clearTimer('_idlePollId');
			return;
		};
		if (this._idlePollId) return;
		this._idlePollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FALLBACK_SCAN_MS, () => {
			if (this._cancellable.is_cancelled() || !this._card?.container?.mapped ||
				(this._name && this._playing) || (!this._name && this._transport.lastCandidateCount === 0)) {
				this._idlePollId = 0;
				return GLib.SOURCE_REMOVE;
			};
			if (!this._scanPending) {
				this._reconsider();
			};
			return GLib.SOURCE_CONTINUE;
		});
	};

	_ensureTimer() {
		this._syncFallbackPoll();
		const desired = this._desiredTickMs();
		if (!desired) {
			this._clearTimer('_timerId');
			this._timerInterval = 0;
			return;
		};
		if (this._timerId && this._timerInterval === desired) return;

		this._clearTimer('_timerId');
		this._timerInterval = desired;

		this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, desired, () => {
			if (this._cancellable.is_cancelled() || !this._card || !this._playing || !this._card.container?.mapped) {
				this._timerId = 0;
				this._timerInterval = 0;
				return GLib.SOURCE_REMOVE;
			};

			const nowUs = monotonicUs();
			const syncIntervalUs = this._card.isLyricsMode() && this._lyricsCtrl.synced ? 1000000 : 1600000;

			if (this._playing && nowUs - this._lastPosSync > syncIntervalUs) {
				this._lastPosSync = nowUs;
				this._syncPosition();
			};
			if (this._playing && (this._browser || !this._meta?.title) && nowUs - this._lastMetaSync > META_SYNC_US) {
				this._lastMetaSync = nowUs;
				this._syncStatus();
				this._refreshMeta();
			};

			let optimisticCleared = false;
			if (this._optimisticUntil > 0 && nowUs >= this._optimisticUntil) {
				this._optimisticUntil = 0;
				optimisticCleared = true;
				this._syncStatus();
			};

			if (this._playing || optimisticCleared) {
				this._render();
			};
			return GLib.SOURCE_CONTINUE;
		});
	};

	_scheduleReconsider(delayMs = 120) {
		this._clearTimer('_reconsiderTimer');
		if (this._cancellable.is_cancelled() || !this._bus) return;
		this._reconsiderTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
			this._reconsiderTimer = 0;
			this._reconsider();
			return GLib.SOURCE_REMOVE;
		});
	};

	async _reconsider() {
		if (this._cancellable.is_cancelled() || !this._bus) return;
		if (this._scanPending) {
			this._rescanRequested = true;
			return;
		};
		this._scanPending = true;
		const generation = this._generation;
		const metaSeq = this._metaSeq;
		let retryUnready = false;

		try {
			const best = await this._pickActive();
			if (this._cancellable.is_cancelled() || generation !== this._generation) return;

			if (!best || typeof best.name !== 'string' || !best.name) {
				retryUnready = this._transport.sawUnready && this._unreadyRetries < 3;
				return;
			};

			this._unreadyRetries = 0;
			if (best.name === this._name) {
				if (metaSeq !== this._metaSeq) return;
				const curTitle = this._meta?.title ?? null;
				const curArtUrl = this._meta?.artUrl ?? null;
				const nextStatus = best.status ?? 'Stopped';
				const nextTitle = best.title ?? null;
				const nextArtUrl = parseMetadata(best.props?.Metadata).artUrl ?? null;
				if (nextStatus !== this._status || (!curTitle && best.hasTitle) ||
					(nextTitle && nextTitle !== curTitle) || nextArtUrl !== curArtUrl) {
					this._applyProps(best.props);
					this._ensureTimer();
				};
				return;
			};

			if (this._name) {
				this._resetPlayerState();
			};
			this._name = best.name;
			this._wire(best.name);
			this._applyProps(best.props);
			this._ensureTimer();
		} catch (error) {
			if (!this._cancellable.is_cancelled()) warn('music: failed to scan MPRIS players', error);
		} finally {
			this._scanPending = false;
			if (this._rescanRequested && !this._cancellable.is_cancelled()) {
				this._rescanRequested = false;
				this._scheduleReconsider(80);
			} else if (retryUnready && !this._cancellable.is_cancelled()) {
				this._unreadyRetries++;
				this._scheduleReconsider(400);
			} else {
				this._syncFallbackPoll();
			};
		};
	};

	_render() {
		if (!this._card) return;
		const position = this._livePosition();
		const hasTrack = Boolean((this._meta.title && this._meta.title.length > 0) || (this._remote && this._playing) || this._playing);
		const fallbackControl = hasTrack && (this._canControl || this._canPlay || this._canPause || this._browser || this._remote);

		this._card.update({
			trackKey: `${this._trackId ?? ''}\0${this._meta.title ?? ''}\0${this._meta.artist ?? ''}`,
			title: this._meta.title,
			artist: this._meta.artist,
			artUrl: this._meta.artUrl,
			playing: this._playing,
			position,
			length: this._length,
			canControl: this._canControl || this._remote,
			canPrev: this._canPrev,
			canNext: this._canNext,
			canPlay: this._canPlay,
			canPause: this._canPause,
			loop: this._loop,
			canSeek: this._canSeek,
			lyricSeekable: !(this._remote && !this._canSeek),
			seekPreview: Boolean(this._controls?.seeking),
			loopSupported: this._remote ? false : this._loopSupport,
			forcePrev: fallbackControl,
			forceNext: fallbackControl,
			remoteActive: Boolean(this._remote && this._playing),
			playerIdentity: this._identity,
		});

		this._lyricsCtrl.sync(position, this._meta);
	};

	_applyLyrics(entry, embeddedText = null) {
		this._lyricsCtrl.apply(entry, embeddedText);
	};

	_toggleLyricsMode(enabled) {
		this._lyricsCtrl.toggleMode(enabled);
	};

	async _onLyricClicked(index) {
		return this._lyricsCtrl.activateLine(index, {
			remote: this._remote,
			canSeek: this._canSeek,
			canPlay: this._canPlay,
			canControl: this._canControl,
			playing: this._playing,
			seekTo: targetUs => this._seekToPosition(targetUs),
			togglePlayPause: () => this._togglePlayPause(),
		});
	};

	async _seekToPosition(targetUs) {
		if (!this._name || this._cancellable.is_cancelled()) return;

		const player = this._name;
		const generation = this._generation;
		const seekGeneration = ++this._seekGeneration;
		const previousTrack = this._trackId;
		const previousTitle = this._meta?.title ?? null;
		const nowUs = monotonicUs();
		const target = this._length > 0
			? Math.max(0, Math.min(this._length, Math.floor(targetUs)))
			: Math.max(0, Math.floor(targetUs));

		this._positionBeforeSeek = this._livePosition(nowUs);
		if (target < 1000000) {
			this._lastRawPos = null;
			this._stalePosCount = 0;
			this._trustZeroUntil = nowUs + 3500000;
		} else {
			this._trustZeroUntil = 0;
		};
		this._awaitingTrackReset = false;
		this._preSwitchPos = 0;
		this._preSwitchAt = 0;
		this._seekTarget = target;
		this._position = target;
		this._positionRequestId++;
		this._posAt = nowUs;
		this._lastPosSync = nowUs;
		this._seekPollGuardUntil = nowUs + 800000;
		this._trackSwitchGuardUntil = 0;
		this._clearTimer('_seekVerifyId');
		this._clearTimer('_switchVerifyId');
		this._render();

		const freshMeta = await this._transport.readMetadata(player);
		if (this._cancellable.is_cancelled() || !this._card || player !== this._name ||
			generation !== this._generation || seekGeneration !== this._seekGeneration ||
			previousTrack !== this._trackId || previousTitle !== (this._meta?.title ?? null)) return;

		const trackId = freshMeta?.trackId || previousTrack;
		const reply = await this._transport.seekTo(player, {
			trackId,
			targetUs: target,
			offsetUs: target - this._positionBeforeSeek,
			remote: this._remote,
		});
		if (this._cancellable.is_cancelled() || !this._card || player !== this._name ||
			generation !== this._generation || seekGeneration !== this._seekGeneration ||
			previousTrack !== this._trackId || previousTitle !== (this._meta?.title ?? null)) return;
		if (reply === null) {
			warn('music-seek-failed', 'SetPosition and Seek both failed');
		} else if (!this._remote && this._seekPollGuardUntil > 0) {
			this._schedulePostSeekSync(350);
		};
	};

	async _syncPosition(force = false) {
		if (!this._name || this._cancellable.is_cancelled()) return;
		const player = this._name;
		const generation = this._generation;
		const trackId = this._trackId;
		const trackTitle = this._meta?.title ?? null;
		const requestId = ++this._positionRequestId;
		const reqUs = monotonicUs();
		const value = await this._transport.readPosition(player);

		if (this._cancellable.is_cancelled() || !this._card || value === null || player !== this._name ||
			generation !== this._generation || trackId !== this._trackId ||
			trackTitle !== (this._meta?.title ?? null) || requestId !== this._positionRequestId) return;

		const recvUs = monotonicUs();
		const rttUs = Math.max(0, recvUs - reqUs);
		const sampleUs = (!this._remote && rttUs < 250000) ? reqUs + Math.round(rttUs / 2) : recvUs;
		const live = this._livePosition(sampleUs);
		const res = resolvePolledPosition({
			value,
			current: live,
			length: this._length,
			status: this._status,
			lastRawPos: this._lastRawPos,
			staleCount: this._stalePosCount,
			predicted: live,
			nowUs: recvUs,
			trustZeroUntil: this._trustZeroUntil,
			trackSwitchGuardUntil: this._trackSwitchGuardUntil,
			awaitingTrackReset: this._awaitingTrackReset,
			preSwitchPos: this._preSwitchPos,
			preSwitchAt: this._preSwitchAt,
			seekGuardUntil: this._seekPollGuardUntil,
			seekTarget: this._seekTarget,
			beforeSeek: this._positionBeforeSeek,
			remote: this._remote,
			playing: this._playing,
			rate: this._rate,
			force,
		});
		this._lastRawPos = res.nextRawPos;
		this._stalePosCount = res.nextStaleCount ?? 0;
		if (!res.accepted) return;

		if (res.confirmedTrackStart) {
			this._awaitingTrackReset = false;
			this._preSwitchPos = 0;
			this._preSwitchAt = 0;
		};
		this._seekPollGuardUntil = 0;
		this._trackSwitchGuardUntil = 0;
		this._seekTarget = null;
		this._position = res.position;
		this._posAt = sampleUs;
		this._render();
	};

	async _syncStatus() {
		if (!this._name || this._cancellable.is_cancelled()) return;
		const player = this._name;
		const generation = this._generation;
		const status = await this._transport.readPlaybackStatus(player);
		if (this._cancellable.is_cancelled() || !this._card || !status || player !== this._name ||
			generation !== this._generation) return;
		applyPlaybackStatus(this, status);
		this._ensureTimer();
		this._render();
	};

	_cycleLoop() {
		if (this._loopSupport === false) return;
		const next = LOOP_CYCLE[(LOOP_CYCLE.indexOf(this._loop) + 1) % LOOP_CYCLE.length];
		this._setLoop(next);
	};

	async _setLoop(next) {
		if (this._remote || !this._name || this._loopSupport === false || this._cancellable.is_cancelled()) return;
		const player = this._name;
		const generation = this._generation;
		const reply = await this._transport.setLoopStatus(player, next);
		if (this._cancellable.is_cancelled() || !this._card || player !== this._name || generation !== this._generation) return;
		if (reply !== null) {
			this._loop = next;
			this._loopSupport = true;
		} else if (this._loopSupport !== false) {
			this._loopSupport = false;
		};
		this._render();
	};

	async _togglePlayPause() {
		if (!this._name || this._cancellable.is_cancelled()) return;
		const nowUs = monotonicUs();
		const wasPlaying = this._playing;
		if (wasPlaying && !this._controls?.seeking && this._posAt > 0) {
			this._position = this._livePosition(nowUs);
		};
		this._playing = !wasPlaying;
		this._status = this._playing ? 'Playing' : (this._remote ? 'Stopped' : 'Paused');
		this._posAt = nowUs;
		this._optimisticUntil = nowUs + 1500000;
		this._ensureTimer();
		this._render();

		const player = this._name;
		const generation = this._generation;
		await this._transport.togglePlayback(player, {
			wasPlaying,
			canPlay: this._canPlay,
			canPause: this._canPause,
			remote: this._remote,
		});
		if (this._cancellable.is_cancelled() || !this._card || player !== this._name || generation !== this._generation) return;
		if (this._remote) {
			this._scheduleRemoteSync(450);
		} else if (this._playing) {
			this._schedulePostSeekSync(450);
		};
	};

	async _callMethod(method, quiet = false) {
		if (!this._name || this._cancellable.is_cancelled()) return;
		if (method === 'PlayPause') return this._togglePlayPause();
		if (method === 'Next' || method === 'Previous') {
			const nowUs = monotonicUs();
			const preSwitchLive = this._livePosition(nowUs);
			if (!this._awaitingTrackReset) {
				this._preSwitchPos = Math.max(preSwitchLive, this._lastRawPos ?? 0);
				this._preSwitchAt = nowUs;
				this._awaitingTrackReset = true;
			};
			this._seekGeneration++;
			this._controls?.reset();
			this._position = 0;
			this._posAt = nowUs;
			this._lastPosSync = nowUs;
			this._lastMetaSync = nowUs;
			this._lastRawPos = null;
			this._stalePosCount = 0;
			this._seekPollGuardUntil = 0;
			this._seekTarget = null;
			this._trustZeroUntil = nowUs + 8000000;
			this._trackSwitchGuardUntil = nowUs + 4000000;
			this._acceptUntil = nowUs + 3000000;
			this._metaSeq = (this._metaSeq ?? 0) + 1;
			this._positionRequestId++;
			this._clearTimer('_seekVerifyId');
			this._render();
		};
		const player = this._name;
		const generation = this._generation;
		await this._transport.callPlayer(player, method, quiet);
		if ((method === 'Next' || method === 'Previous') &&
			!this._cancellable.is_cancelled() && player === this._name && generation === this._generation) {
			if (this._remote) {
				this._scheduleRemoteSync(450);
			} else {
				this._scheduleTrackVerifySync(450, true);
			};
		};
	};

	_clearTimer(field) {
		if (this[field]) {
			GLib.Source.remove(this[field]);
			this[field] = 0;
		};
	};

	_schedulePostSeekSync(delayMs = 350) {
		this._clearTimer('_seekVerifyId');
		if (this._cancellable.is_cancelled() || !this._name) return;
		const player = this._name;
		const generation = this._generation;
		this._seekVerifyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
			this._seekVerifyId = 0;
			if (!this._cancellable.is_cancelled() && this._card && player === this._name && generation === this._generation) {
				this._seekPollGuardUntil = 0;
				this._syncPosition(false);
			};
			return GLib.SOURCE_REMOVE;
		});
	};

	_scheduleRemoteSync(delayMs = 450) {
		this._clearTimer('_remoteSyncId');
		if (this._cancellable.is_cancelled() || !this._name) return;
		const player = this._name;
		const generation = this._generation;
		this._remoteSyncId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
			this._remoteSyncId = 0;
			if (!this._cancellable.is_cancelled() && this._card && player === this._name && generation === this._generation) {
				this._syncStatus();
				this._syncPosition(true);
				this._refreshMeta();
			};
			return GLib.SOURCE_REMOVE;
		});
	};

	_scheduleTrackVerifySync(delayMs = 450, followUp = false) {
		this._clearTimer('_switchVerifyId');
		if (this._cancellable.is_cancelled() || !this._name) return;
		const player = this._name;
		const generation = this._generation;
		const trackId = this._trackId;
		this._switchVerifyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
			this._switchVerifyId = 0;
			if (!this._cancellable.is_cancelled() && this._card && player === this._name &&
				generation === this._generation && trackId === this._trackId) {
				this._syncStatus();
				this._refreshMeta();
				this._syncPosition(false);
				if (followUp) {
					this._scheduleTrackVerifySync(1150, false);
				};
			};
			return GLib.SOURCE_REMOVE;
		});
	};

	destroy() {
		savePlaybackSnapshot(this);
		this._generation++;
		this._clearTimer('_remoteSyncId');
		this._clearTimer('_seekVerifyId');
		this._clearTimer('_switchVerifyId');
		this._clearTimer('_timerId');
		this._clearTimer('_reconsiderTimer');
		this._clearTimer('_idlePollId');
		this._controls?.destroy();
		this._controls = null;
		this._watcher.destroy();
		this._card?.container?.disconnectObject(this);
		this._settings?.disconnectObject(this);
		this._lyricsCtrl.destroy();
		this._transport.destroy();
		clearArtworkCache();
		this._card?.destroy?.();
		this._name = null;
		this._card = null;
		this._bus = null;
	};
};
