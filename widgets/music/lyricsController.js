import {LyricsProvider, lyricIndexAt, lyricsKey, parseEmbeddedLyrics} from './lyricsProvider.js';

export class LyricsController {
	constructor(card, {onTimingChanged, getLivePosition, getLength, onSyncAfterOpen}) {
		this._card = card;
		this._onTimingChanged = onTimingChanged;
		this._getLivePosition = getLivePosition;
		this._getLength = getLength;
		this._onSyncAfterOpen = onSyncAfterOpen;
		this._lyrics = null;
		this._lyricsKey = null;
		this._pendingMeta = null;
		this._lyricsToken = 0;
		this._provider = new LyricsProvider();
	};

	get synced() {
		return Boolean(this._lyrics?.synced);
	};

	sync(positionUs, meta) {
		if (!this._card) return;
		this._pendingMeta = meta ?? null;
		const title = meta?.title;
		const key = title ? lyricsKey(meta.artist, title) : null;

		if (!this._card.isLyricsMode()) {
			if (key !== this._lyricsKey) {
				this._lyricsKey = null;
				this._lyrics = null;
				this._provider.cancel();
				this._onTimingChanged?.();
			};
			return;
		};

		if (key !== this._lyricsKey) {
			this.load(key, title, meta?.artist, meta?.asText);
		};

		if (!this._lyrics?.synced) return;

		const positionMs = positionUs / 1000;
		const activeIdx = lyricIndexAt(this._lyrics.lines, positionMs);
		this._card.setActiveLyric(activeIdx, positionMs);
	};

	load(key, title, artist, embeddedText) {
		this._lyricsKey = key;
		this._lyrics = null;
		this._provider.cancel();

		if (!key) {
			this._card?.setLyricsMessage('idle');
			this._onTimingChanged?.();
			return;
		};

		const cached = this._provider.cached(artist, title);
		if (cached) {
			this.apply(cached, embeddedText);
			return;
		};

		const token = ++this._lyricsToken;
		this._card?.setLyricsMessage('loading');
		this._provider.fetch(artist, title, Math.round(this._getLength() / 1000000)).then(entry => {
			if (entry && token === this._lyricsToken) {
				this.apply(entry, embeddedText);
			};
		});
	};

	apply(entry, embeddedText = null) {
		if (!this._card) return;
		let resolved = entry;

		if (embeddedText && (!resolved || !resolved.synced || resolved.lines.length === 0)) {
			const embedded = parseEmbeddedLyrics(embeddedText, Math.round(this._getLength() / 1000));
			if (embedded.synced || !resolved || resolved.lines.length === 0) {
				resolved = embedded;
			};
		};

		this._lyrics = resolved;
		if (!resolved || resolved.lines.length === 0) {
			this._card.setLyricsMessage('none');
			this._onTimingChanged?.();
			return;
		};

		this._card.setLyrics(resolved.lines, resolved.synced);
		this._onTimingChanged?.();
		this.syncPositionDirect(this._getLivePosition());
	};

	syncPositionDirect(positionUs) {
		if (!this._card || !this._lyrics?.synced) return;
		const positionMs = positionUs / 1000;
		const activeIdx = lyricIndexAt(this._lyrics.lines, positionMs);
		this._card.setActiveLyric(activeIdx, positionMs);
	};

	reloadForLength(meta) {
		if (meta?.title && !this._lyrics?.synced) {
			this.load(lyricsKey(meta.artist, meta.title), meta.title, meta.artist, meta.asText);
		};
	};

	toggleMode(enabled) {
		if (!this._card) return;
		this._card.setLyricsMode(enabled);
		if (enabled && this._pendingMeta) {
			const meta = this._pendingMeta;
			const title = meta?.title;
			const key = title ? lyricsKey(meta.artist, title) : null;
			if (key !== this._lyricsKey) {
				this.load(key, title, meta?.artist, meta?.asText);
			};
		};
		this._onTimingChanged?.();
		if (enabled) {
			this._onSyncAfterOpen?.();
		};
	};

	async activateLine(index, {remote, canSeek, canPlay, canControl, playing, seekTo, togglePlayPause}) {
		if (!this._lyrics || !this._lyrics.synced) return;
		const line = this._lyrics.lines[index];
		if (!line || typeof line.timeMs !== 'number') return;

		if (remote && !canSeek) {
			if (canPlay || canControl || remote) {
				await togglePlayPause();
			};
			return;
		};

		const targetUs = Math.max(0, Math.round(line.timeMs * 1000));
		await seekTo(targetUs);

		if (!playing && (canPlay || canControl)) {
			await togglePlayPause();
		};
	};

	destroy() {
		this._lyricsToken++;
		this._provider.destroy();
		this._lyrics = null;
		this._pendingMeta = null;
		this._card = null;
	};
};
