export const MAX_TASK_WORDS = 300;
export const MAX_TASK_ENTRY_CHARS = 12000;
export const CHECKBOX_BORDER_PX = 1.5;

const CHECKBOX_TOTAL_BORDER_PX = CHECKBOX_BORDER_PX * 2;
const WORD_TOKEN_RE = /\S+/g;

/**
 * Counts whitespace-delimited words in a single pass and clamps excess input
 * to `maxWords` while preserving original spacing up to the cutoff.
 */
export function analyzeTaskWords(text, maxWords = MAX_TASK_WORDS) {
	const source = String(text ?? '');
	let words = 0;
	WORD_TOKEN_RE.lastIndex = 0;
	let match;
	while ((match = WORD_TOKEN_RE.exec(source)) !== null) {
		words++;
		if (words > maxWords) {
			return {
				words: maxWords,
				clamped: source.slice(0, match.index).trimEnd(),
				exceeded: true,
			};
		}
	}
	return {words, clamped: source, exceeded: false};
}

/**
 * Locks width and height across min/natural/max CSS constraints so rounded
 * icon buttons and checkboxes remain uniform circles under container squeeze.
 */
export function circleSizeStyle(size) {
	return `width: ${size}px; height: ${size}px; min-width: ${size}px; min-height: ${size}px; max-width: ${size}px; max-height: ${size}px;`;
}

/**
 * Computes padding, button sizes, and safe wrapping width for task rows.
 */
export function computeTodoLayout(width, height, theme, typo) {
	const aspect = width / Math.max(1, height);
	const minSide = Math.min(width, height);
	const baseBodyPad = minSide < 130 ? 12 : minSide < 185 ? 20 : 30;
	const bodyPadding = baseBodyPad + (theme?.stroke !== false ? 2 : 0);
	const px = v => Math.max(1, Math.round(v * typo.scale));

	const isMedium = width >= 320 && aspect >= 1.55;
	const leftColWidth = isMedium ? px(96) : 0;
	const rowPadV = isMedium ? px(6) : px(5);
	const rowPadH = isMedium ? px(11) : px(10);
	const rowGap = isMedium ? px(7) : px(6);
	const checkSize = Math.max(px(15), typo.body + 4);
	const delSize = isMedium ? Math.max(px(20), typo.body + 8) : Math.max(px(19), typo.body + 7);
	const listWidth = isMedium
		? Math.max(80, width - bodyPadding - leftColWidth - 12)
		: Math.max(48, width - bodyPadding);
	const textWidth = Math.max(
		16,
		listWidth - rowPadH * 2 - (checkSize + CHECKBOX_TOTAL_BORDER_PX) - delSize - rowGap * 2 - 4
	);

	return {
		mode: isMedium ? 'medium' : (height >= 285 && width >= 250 ? 'large' : 'small'),
		bodyPadding,
		leftColWidth,
		listWidth,
		textWidth,
		titleFont: typo.title,
		countFont: isMedium ? Math.max(typo.subheading, Math.round(typo.title * 1.4)) : typo.subheading,
		addBtnSize: isMedium ? Math.max(px(30), typo.title + 10) : Math.max(px(26), typo.title + 8),
		addIconSize: isMedium ? Math.max(px(15), Math.round(typo.title * 0.85)) : Math.max(px(14), Math.round(typo.title * 0.8)),
		rowRadius: isMedium ? px(11) : px(10),
		rowPadV,
		rowPadH,
		rowGap,
		textFont: typo.body,
		checkSize,
		checkIconSize: Math.max(px(10), typo.body - 1),
		delSize,
		delIconSize: Math.max(px(12), typo.body + 1),
		confirmSize: isMedium ? Math.max(px(24), typo.body + 10) : Math.max(px(22), typo.body + 8),
	};
}

export function escapePangoText(text) {
	return String(text ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}
