import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const HTTP_OK = 200;
const decoder = new TextDecoder();

export function profileUrlFor(username) {
	return `https://github.com/${encodeURIComponent(username)}`;
};

export function normalizeUsername(value) {
	return String(value ?? '').trim().replace(/^@/, '');
};

export function isValidUsername(value) {
	return value.length >= 1 && value.length <= 39 &&
		/^[A-Za-z0-9-]+$/.test(value) && !value.startsWith('-') &&
		!value.endsWith('-') && !value.includes('--');
};

export function storageId(value) {
	const safe = String(value ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
	return safe || 'default';
};

export function parseContributionsHtml(html) {
	const byDate = new Map();
	const idToDate = new Map();
	const tdRegex = /<td([^>]+)>/g;
	let match;

	while ((match = tdRegex.exec(html)) !== null) {
		const attr = match[1];
		const idM = attr.match(/id="([^"]+)"/);
		const dateM = attr.match(/data-date="([^"]+)"/);
		if (idM && dateM) {
			idToDate.set(idM[1], dateM[1]);
		};
	};

	const tooltipRegex = /<tool-tip([^>]+)>([^<]+)<\/tool-tip>/g;
	while ((match = tooltipRegex.exec(html)) !== null) {
		const attr = match[1];
		const text = match[2].trim();
		const forM = attr.match(/for="([^"]+)"/);
		if (!forM) continue;

		const countMatch = text.match(/^([\d,]+|No)\s+contribution/);
		if (!countMatch) continue;

		const count = countMatch[1] === 'No' ? 0 : parseInt(countMatch[1].replace(/,/g, ''), 10);
		const dateStr = idToDate.get(forM[1]);
		if (dateStr) {
			byDate.set(dateStr, count);
		};
	};

	if (byDate.size === 0) {
		throw new Error('parse failed');
	};

	const h2Regex = /<h2[^>]*js-contribution-activity-description[^>]*>\s*([\d,]+)\s+contributions/i;
	const h2Match = html.match(h2Regex);
	const sumAll = [...byDate.values()].reduce((a, b) => a + b, 0);
	const yearTotal = h2Match ? parseInt(h2Match[1].replace(/,/g, ''), 10) : sumAll;

	return {byDate, yearTotal};
};

export function fetchGithubContributions(session, username, cancellable, isStillValid, onSuccess, onError) {
	const url = `https://github.com/users/${encodeURIComponent(username)}/contributions`;
	const message = Soup.Message.new('GET', url);

	session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
		try {
			const bytes = s.send_and_read_finish(res);
			if (!isStillValid()) return;
			if (message.get_status() !== HTTP_OK) {
				throw new Error(`HTTP ${message.get_status()}`);
			};

			const html = decoder.decode(bytes.get_data());
			onSuccess(parseContributionsHtml(html));
		} catch (err) {
			const cancelled = err instanceof GLib.Error && err.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
			if (!cancellable.is_cancelled() && isStillValid() && !cancelled) {
				onError(err);
			};
		};
	});
};

const AVATAR_CACHE_TTL_US = 24 * 60 * 60 * 1000 * 1000;

export function loadGithubAvatar({
	session,
	username,
	avatarPath,
	cancellable,
	isCurrentUser,
	onCachedOrSaved,
	onInitials,
}) {
	const avatarFile = Gio.File.new_for_path(avatarPath);
	const fetchRemoteAvatar = () => {
		if (!session || cancellable.is_cancelled() || !isCurrentUser()) return;
		const url = `https://github.com/${encodeURIComponent(username)}.png`;
		const message = Soup.Message.new('GET', url);
		session.send_and_read_async(message, GLib.PRIORITY_LOW, cancellable, (s, res) => {
			try {
				const bytes = s.send_and_read_finish(res);
				if (cancellable.is_cancelled() || !isCurrentUser()) return;
				if (message.get_status() !== HTTP_OK) return;

				avatarFile.replace_contents_bytes_async(
					bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable,
					(f, res2) => {
						try {
							f.replace_contents_finish(res2);
							if (cancellable.is_cancelled() || !isCurrentUser()) return;
							onCachedOrSaved(avatarFile.get_uri());
						} catch (error) {
							if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
								console.warn(`Could not save GitHub avatar: ${error.message}`);
							};
						};
					}
				);
			} catch (error) {
				if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
					console.debug(`Could not load GitHub avatar: ${error.message}`);
				};
			};
		});
	};

	avatarFile.query_info_async('time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable, (source, res) => {
		if (cancellable.is_cancelled() || !isCurrentUser()) return;
		try {
			const info = source.query_info_finish(res);
			onCachedOrSaved(avatarFile.get_uri());
			const modifiedUs = info.get_attribute_uint64('time::modified') * 1000000;
			if (GLib.get_real_time() - modifiedUs < AVATAR_CACHE_TTL_US) {
				return;
			};
		} catch {
			onInitials(username.slice(0, 2).toUpperCase());
		};
		fetchRemoteAvatar();
	});
};
