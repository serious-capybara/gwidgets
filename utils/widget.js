export function surfaceStyle(theme, {
	background = theme.background, color = theme.text, padding = null, border = true,
} = {}) {
	const showBorder = border && theme?.stroke !== false;
	return [
		background !== null ? `background-color: ${background}` : null,
		showBorder ? `border-color: ${theme.border}` : 'border: 0; border-width: 0px; border-color: transparent',
		`color: ${color}`,
		`border-radius: ${theme.radius}px`,
		padding !== null ? `padding: ${padding}` : null,
	].filter(Boolean).join('; ') + ';';
};

export function watchSettings(body, settings, keys, refresh) {
	if (!settings || !refresh) return;
	for (const key of keys) {
		settings.connectObject(`changed::${key}`, refresh, body);
	};
};
