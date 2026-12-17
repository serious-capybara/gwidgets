import Clutter from 'gi://Clutter';

export class MusicControls {
	constructor(card, {
		isEditMode,
		hasPlayer,
		getLength,
		getLivePosition,
		onLoop,
		onPrev,
		onPlayPause,
		onNext,
		onOpenLyrics,
		onCloseLyrics,
		onLyricClicked,
		onSeekCommit,
	}) {
		this._card = card;
		this._callbacks = {
			isEditMode,
			hasPlayer,
			getLength,
			getLivePosition,
			onLoop,
			onPrev,
			onPlayPause,
			onNext,
			onOpenLyrics,
			onCloseLyrics,
			onLyricClicked,
			onSeekCommit,
		};
		this._emitters = new Set();
		this._seekActive = false;
		this._seekFrac = null;
		this._seekCapture = false;
		this._stageOwner = {};

		this._bindAll();
	};

	get seeking() {
		return this._seekActive;
	};

	_bindAction(actor, handler) {
		const trigger = () => {
			if (this._callbacks.isEditMode() || !actor.reactive) return false;
			handler();
			return true;
		};

		actor.connectObject(
			'button-press-event', (_src, event) => {
				if (event.get_button() !== 1 || this._callbacks.isEditMode() || !actor.reactive) {
					return Clutter.EVENT_PROPAGATE;
				};
				trigger();
				return Clutter.EVENT_STOP;
			},
			'touch-event', (_src, event) => {
				if (event.type() !== Clutter.EventType.TOUCH_BEGIN || this._callbacks.isEditMode() || !actor.reactive) {
					return Clutter.EVENT_PROPAGATE;
				};
				trigger();
				return Clutter.EVENT_STOP;
			},
			'key-press-event', (_src, event) => {
				const sym = event.get_key_symbol();
				if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(sym) && trigger()) {
					return Clutter.EVENT_STOP;
				};
				return Clutter.EVENT_PROPAGATE;
			},
			this
		);
		this._emitters.add(actor);
	};

	_bindAll() {
		const c = this._card;
		const cb = this._callbacks;
		c.lyricsView._onLyricClicked = index => cb.onLyricClicked(index);

		this._bindAction(c.btnLoop.button, () => cb.onLoop());
		this._bindAction(c.btnPrev.button, () => cb.onPrev());
		this._bindAction(c.btnPlay.button, () => cb.onPlayPause());
		this._bindAction(c.btnNext.button, () => cb.onNext());
		this._bindAction(c.btnLyrics.button, () => cb.onOpenLyrics());
		this._bindAction(c.btnBack.button, () => cb.onCloseLyrics());
		this._bindAction(c.lyricsView.btnPlay.button, () => cb.onPlayPause());

		c.slider.connectObject(
			'button-press-event', (_src, event) => this._onSliderPress(event),
			'touch-event', (_src, event) => this._onSliderTouch(event),
			this
		);
		this._emitters.add(c.slider);
	};

	_canSeekNow() {
		return !this._callbacks.isEditMode() && Boolean(this._card?.slider.reactive) && this._callbacks.hasPlayer();
	};

	_onSliderTouch(event) {
		const type = event.type();
		if (type !== Clutter.EventType.TOUCH_BEGIN &&
			type !== Clutter.EventType.TOUCH_UPDATE &&
			type !== Clutter.EventType.TOUCH_END) return Clutter.EVENT_PROPAGATE;
		if (!this._canSeekNow()) return Clutter.EVENT_PROPAGATE;

		if (type === Clutter.EventType.TOUCH_BEGIN) {
			this._beginSeek(event);
			this._attachSeekCapture();
		} else if (type === Clutter.EventType.TOUCH_UPDATE) {
			this._updateSeek(event);
		} else if (type === Clutter.EventType.TOUCH_END && this._seekActive) {
			this._endSeek(event);
			this._detachSeekCapture();
		};
		return Clutter.EVENT_STOP;
	};

	_onSliderPress(event) {
		if (event.get_button() !== 1 || !this._canSeekNow()) return Clutter.EVENT_PROPAGATE;
		this._beginSeek(event);
		this._attachSeekCapture();
		return Clutter.EVENT_STOP;
	};

	_beginSeek(event) {
		const fraction = this._card?.fractionForEvent(event);
		if (fraction === null || fraction === undefined) return;
		this._seekActive = true;
		this._seekFrac = fraction;
		this._card.preview(fraction);
	};

	_updateSeek(event) {
		const fraction = this._card?.fractionForEvent(event);
		if (fraction !== null && fraction !== undefined) {
			this._seekFrac = fraction;
			this._card.preview(fraction);
		};
	};

	_endSeek(event) {
		this._seekActive = false;
		if (!this._card) return;
		this._card.slider.remove_style_pseudo_class('active');
		const fraction = this._seekFrac !== null ? this._seekFrac : this._card.fractionForEvent(event);
		this._seekFrac = null;
		const length = this._callbacks.getLength();
		if (fraction !== null && fraction !== undefined && length > 0) {
			this._callbacks.onSeekCommit(Math.max(0, Math.min(length, Math.floor(length * fraction))));
		};
	};

	_attachSeekCapture() {
		if (this._seekCapture) return;
		this._seekCapture = true;

		global.stage.connectObject('captured-event', (_stage, event) => {
			const eventType = event.type();
			const isMotion = eventType === Clutter.EventType.MOTION ||
				eventType === Clutter.EventType.MOTION_NOTIFY ||
				eventType === Clutter.EventType.TOUCH_BEGIN ||
				eventType === Clutter.EventType.TOUCH_UPDATE;
			const isRelease = eventType === Clutter.EventType.BUTTON_RELEASE || eventType === Clutter.EventType.TOUCH_END;

			if (isMotion && this._seekActive) {
				this._updateSeek(event);
				return Clutter.EVENT_STOP;
			};
			if (isRelease && this._seekActive) {
				this._endSeek(event);
				this._detachSeekCapture();
				return Clutter.EVENT_STOP;
			};
			return Clutter.EVENT_PROPAGATE;
		}, this._stageOwner);
	};

	_detachSeekCapture() {
		if (!this._seekCapture) return;
		this._seekCapture = false;
		global.stage.disconnectObject(this._stageOwner);
	};

	reset() {
		this._seekActive = false;
		this._seekFrac = null;
		this._card?.slider?.remove_style_pseudo_class('active');
		this._detachSeekCapture();
	};

	destroy() {
		this.reset();
		for (const target of this._emitters) {
			target.disconnectObject(this);
		};
		this._emitters.clear();
		this._callbacks = null;
		this._card = null;
	};
};
