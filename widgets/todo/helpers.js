import {parseCssColor} from '../../utils/colors.js';
import {cornerSafePadding} from '../../utils/widgetSize.js';

export const MAX_TASK_WORDS = 300;
export const MAX_TASK_ENTRY_CHARS = 12000;
export const CHECKBOX_BORDER_PX = 1.5;
export const MAX_PREVIEW_LINES = 2;
export const POPUP_DARKEN_AMOUNT = 0.15;

const CHECKBOX_TOTAL_BORDER_PX = CHECKBOX_BORDER_PX * 2;
const MAX_PREVIEW_SAMPLE_CHARS = 800;
const WORD_TOKEN_RE = /\S+/g;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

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

export function circleSizeStyle(size) {
	return `width: ${size}px; height: ${size}px; min-width: ${size}px; min-height: ${size}px; max-width: ${size}px; max-height: ${size}px;`;
}

export function computeTodoLayout(width, height, theme, typo) {
	const aspect = width / Math.max(1, height);
	const bodyPad = Number.isFinite(theme?.padding)
		? theme.padding
		: cornerSafePadding(width, height, theme?.radius ?? 26, theme?.stroke !== false);
	const bodyPadding = bodyPad * 2 + (theme?.stroke !== false ? 2 : 0);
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

export function truncateTaskPreviewText(measureLayout, rawText, maxLines = MAX_PREVIEW_LINES) {
	const normalized = String(rawText ?? '').replace(/\s+/g, ' ').trim();
	if (!normalized) return '';

	const wasClippedSample = normalized.length > MAX_PREVIEW_SAMPLE_CHARS;
	const sample = wasClippedSample ? normalized.slice(0, MAX_PREVIEW_SAMPLE_CHARS) : normalized;

	measureLayout.set_text(sample, -1);
	const lineCount = measureLayout.get_line_count();
	if (lineCount <= maxLines && !wasClippedSample) {
		return normalized;
	}

	const bytes = encoder.encode(sample);
	let byteEnd = bytes.length;
	if (lineCount > maxLines) {
		const targetLine = measureLayout.get_line_readonly(maxLines - 1);
		if (targetLine) {
			byteEnd = targetLine.start_index + targetLine.length;
		}
	}

	const prefix = decoder.decode(bytes.subarray(0, byteEnd)).replace(/\s+$/, '');
	const chars = Array.from(prefix);
	while (chars.length > 1) {
		const candidate = `${chars.join('').replace(/\s+$/, '')}…`;
		measureLayout.set_text(candidate, -1);
		if (measureLayout.get_line_count() <= maxLines) {
			return candidate;
		}
		chars.pop();
	}
	return '…';
}

export function darkenPopupBackground(backgroundColor, amount = POPUP_DARKEN_AMOUNT) {
	const d = Math.max(0, Math.min(1, Number(amount) || 0));
	const {r, g, b, a} = parseCssColor(backgroundColor);
	const outAlpha = Math.min(1, d + a * (1 - d));
	if (outAlpha <= 0) {
		return 'rgba(0, 0, 0, 0)';
	}
	const scale = (a * (1 - d)) / outAlpha;
	const outR = Math.max(0, Math.min(255, Math.round(r * 255 * scale)));
	const outG = Math.max(0, Math.min(255, Math.round(g * 255 * scale)));
	const outB = Math.max(0, Math.min(255, Math.round(b * 255 * scale)));
	const roundedAlpha = Math.round(outAlpha * 1000) / 1000;
	return `rgba(${outR}, ${outG}, ${outB}, ${roundedAlpha})`;
}
