import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {
	PHOTO_SETTINGS_KEY,
	activePoolForFile,
	assignPictureFile,
	fileExistsAsync,
	filePath,
	forgetRememberedPath,
	invalidatePoolCache,
	loadPhotoPoolsAsync,
	releasePictureFile,
	stepPictureFile,
} from './photoStore.js';

export const SLIDESHOW_ENABLED_KEY = 'photos-enable-slide-show';
export const SLIDESHOW_INTERVAL_KEY = 'photos-slide-interval';

const MIN_INTERVAL_SECONDS = 5;
const MAX_INTERVAL_SECONDS = 300;
const DEFAULT_INTERVAL_SECONDS = 30;
const EXISTENCE_CHECK_SECONDS = 30;

export class SlideshowController {
	constructor(widgetId, settings, onUpdate) {
		this._assignment = {
			id: String(widgetId ?? 'default'),
			token: Symbol('photo-frame'),
		};
		this._settings = settings ?? null;
		this._onUpdate = onUpdate;
		this._cancellable = new Gio.Cancellable();
		this._pools = [];
		this._currentFile = null;
		this._timerId = 0;
		this._settingsSignalIds = [];
		this._loadGeneration = 0;
		this._destroyed = false;
		this._localSlideshowEnabled = false;
	};

	start() {
		if (this._destroyed) {
			return;
		};

		if (this._settings) {
			this._settingsSignalIds = [
				this._settings.connect(`changed::${PHOTO_SETTINGS_KEY}`, () => this._onDirectoriesChanged()),
				this._settings.connect(`changed::${SLIDESHOW_ENABLED_KEY}`, () => this._onSlideshowSettingsChanged()),
				this._settings.connect(`changed::${SLIDESHOW_INTERVAL_KEY}`, () => this._onSlideshowSettingsChanged()),
			];
		};

		this._loadPools({force: false});
	};

	destroy() {
		if (this._destroyed) {
			return;
		};

		this._destroyed = true;
		this._stopTimer();
		this._cancellable.cancel();
		if (this._settings) {
			for (const signalId of this._settingsSignalIds) {
				this._settings.disconnect(signalId);
			};
		};
		this._settingsSignalIds = [];
		releasePictureFile(this._assignment);
		this._pools = [];
		this._currentFile = null;
		this._settings = null;
		this._onUpdate = null;
	};

	isSlideshowEnabled() {
		if (this._settings) {
			return this._settings.get_boolean(SLIDESHOW_ENABLED_KEY);
		};
		return this._localSlideshowEnabled;
	};

	getSlideInterval() {
		const raw = this._settings?.get_int(SLIDESHOW_INTERVAL_KEY) ?? DEFAULT_INTERVAL_SECONDS;
		return Math.max(MIN_INTERVAL_SECONDS, Math.min(MAX_INTERVAL_SECONDS, raw));
	};

	getActivePoolSize() {
		return activePoolForFile(this._pools, this._currentFile).length;
	};

	canNavigate() {
		return this.getActivePoolSize() > 1;
	};

	toggleSlideshow() {
		const nextState = !this.isSlideshowEnabled();
		if (this._settings) {
			this._settings.set_boolean(SLIDESHOW_ENABLED_KEY, nextState);
		} else {
			this._localSlideshowEnabled = nextState;
			this._onSlideshowSettingsChanged();
		};
	};

	next() {
		this._step(1);
	};

	previous() {
		this._step(-1);
	};

	_step(direction) {
		if (this._destroyed || !this.canNavigate()) {
			return;
		};

		const nextFile = stepPictureFile(this._assignment, this._pools, this._currentFile, direction);
		if (!nextFile) {
			return;
		};

		this._verifyAndApply(nextFile, direction);
		this._rescheduleTimer();
	};

	async _verifyAndApply(candidate, direction) {
		const generation = this._loadGeneration;
		const exists = await fileExistsAsync(candidate, this._cancellable);

		if (this._destroyed || this._cancellable.is_cancelled() || generation !== this._loadGeneration) {
			return;
		};

		if (exists) {
			this._currentFile = candidate;
			this._notify();
			return;
		};

		invalidatePoolCache();
		await this._loadPools({force: true, excludedPath: filePath(candidate)});
	};

	_onDirectoriesChanged() {
		invalidatePoolCache();
		forgetRememberedPath(this._assignment.id);
		releasePictureFile(this._assignment);
		this._currentFile = null;
		this._loadPools({force: true});
	};

	_onSlideshowSettingsChanged() {
		if (this._destroyed) {
			return;
		};
		this._rescheduleTimer();
		this._notify();
	};

	async _loadPools({force = false, excludedPath = null} = {}) {
		if (this._destroyed) {
			return;
		};

		const generation = ++this._loadGeneration;
		const pools = await loadPhotoPoolsAsync(this._settings, {
			force,
			cancellable: this._cancellable,
		});

		if (this._destroyed || this._cancellable.is_cancelled() || generation !== this._loadGeneration) {
			return;
		};

		this._pools = pools;
		this._currentFile = assignPictureFile(this._assignment, this._pools, {excludedPath});
		this._rescheduleTimer();
		this._notify();
	};

	_stopTimer() {
		if (this._timerId) {
			GLib.Source.remove(this._timerId);
			this._timerId = 0;
		};
	};

	_rescheduleTimer() {
		this._stopTimer();

		if (this._destroyed) {
			return;
		};

		const slideshowActive = this.isSlideshowEnabled() && this.canNavigate();
		const seconds = slideshowActive ? this.getSlideInterval() : EXISTENCE_CHECK_SECONDS;

		this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
			if (this._destroyed) {
				this._timerId = 0;
				return GLib.SOURCE_REMOVE;
			};

			this._onTimerTick();
			return GLib.SOURCE_CONTINUE;
		});
	};

	async _onTimerTick() {
		if (this._destroyed) {
			return;
		};

		if (this.isSlideshowEnabled() && this.canNavigate()) {
			const nextFile = stepPictureFile(this._assignment, this._pools, this._currentFile, 1);
			if (nextFile) {
				await this._verifyAndApply(nextFile, 1);
			};
			return;
		};

		if (this._currentFile) {
			const generation = this._loadGeneration;
			const exists = await fileExistsAsync(this._currentFile, this._cancellable);
			if (this._destroyed || this._cancellable.is_cancelled() || generation !== this._loadGeneration) {
				return;
			};
			if (!exists) {
				invalidatePoolCache();
				await this._loadPools({force: true, excludedPath: filePath(this._currentFile)});
			};
			return;
		};

		await this._loadPools({force: true});
	};

	_notify() {
		if (this._destroyed || !this._onUpdate) {
			return;
		};

		this._onUpdate({
			file: this._currentFile,
			slideshowEnabled: this.isSlideshowEnabled(),
			canNavigate: this.canNavigate(),
			poolSize: this.getActivePoolSize(),
		});
	};
}
