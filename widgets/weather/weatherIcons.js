import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const iconCache = new Map();

export function fullColorWeatherIcon(iconName) {
	const baseName = String(iconName || 'weather-clear')
		.replace(/-symbolic$/, '')
		.replace(/-(small|large)$/, '');

	if (iconCache.has(baseName)) {
		return iconCache.get(baseName);
	};

	const candidates = [
		`${baseName}-large.svg`,
		`${baseName}-small.svg`,
		`${baseName}.svg`,
	];

	for (const candidate of candidates) {
		const path = GLib.build_filenamev(['/usr/share/icons/hicolor/scalable/status', candidate]);
		if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
			const icon = Gio.FileIcon.new(Gio.File.new_for_path(path));
			iconCache.set(baseName, icon);
			return icon;
		};
	};

	iconCache.set(baseName, null);
	return null;
};

export function clearWeatherIconCache() {
	iconCache.clear();
};
