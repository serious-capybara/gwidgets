export function surfaceStyle(theme, {
	background = theme.background, color = theme.text, padding = null, border = true,
} = {}) {
	const showBorder = border && theme?.stroke !== false;
	const resolvedPadding = padding ?? (Number.isFinite(theme?.padding) ? `${theme.padding}px` : null);
	return [
		background !== null ? `background-color: ${background}` : null,
		showBorder ? `border-color: ${theme.border}` : 'border: 0; border-width: 0px; border-color: transparent',
		`color: ${color}`,
		`border-radius: ${theme.radius}px`,
		resolvedPadding !== null ? `padding: ${resolvedPadding}` : null,
	].filter(Boolean).join('; ') + ';';
};

export function watchSettings(body, settings, keys, refresh) {
	if (!settings || !refresh) return;
	for (const key of keys) {
		settings.connectObject(`changed::${key}`, refresh, body);
	};
};
