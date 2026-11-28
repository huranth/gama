// TUI UTILS -------------------------------------------------------------------

import { eastAsianWidth } from "get-east-asian-width";

// TYPES -----------------------------------------------------------------------

interface GraphemeCellRange {
	start: number;
	end: number;
}

// osc8 terminator

type Osc8Terminator = "\x07" | "\x1b\\";

// active hyperlink

interface ActiveHyperlink {
	params: string;
	url: string;
	terminator: Osc8Terminator;
}

// STATE -----------------------------------------------------------------------

const graphemeSegmenter = new Intl.Segmenter(undefined, {
	granularity: "grapheme",
});

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

const TAB_WIDTH = 3;

const TAB_CODE = 0x09;

const ESC_CODE = 0x1b;

const ASCII_PRINTABLE_START = 0x20;

const ASCII_PRINTABLE_END = 0x7e;

const SGR_RESET = "\x1b[0m";

// EMOJI -----------------------------------------------------------------------

const EMOJI_RANGES: ReadonlyArray<readonly [number, number]> = [
	[0x1f000, 0x1fbff],
	[0x2300, 0x23ff],
	[0x2600, 0x27bf],
	[0x2b50, 0x2b55],
];

// SEGMENTATION ----------------------------------------------------------------

export function getGraphemeSegmenter(): Intl.Segmenter {
	return graphemeSegmenter;
}

// word segmenter

export function getWordSegmenter(): Intl.Segmenter {
	return wordSegmenter;
}

// be emoji

function couldBeEmoji(segment: string): boolean {
	const cp = segment.codePointAt(0)!;
	const inEmojiRange = EMOJI_RANGES.some(
		([start, end]) => cp >= start && cp <= end,
	);

	return inEmojiRange || segment.includes("\uFE0F") || segment.length > 2;
}

// REGEX -----------------------------------------------------------------------

const zeroWidthRegex =
	/^(?:\p{Default_Ignorable_Code_Point}|\p{Control}|\p{Mark}|\p{Surrogate})+$/v;

const leadingNonPrintingRegex =
	/^[\p{Default_Ignorable_Code_Point}\p{Control}\p{Format}\p{Mark}\p{Surrogate}]+/v;

const nonPrintingCharRegex =
	/^(?:\p{Default_Ignorable_Code_Point}|\p{Control}|\p{Format}|\p{Mark}|\p{Surrogate})$/v;

const markCharRegex = /^\p{Mark}$/v;

const spacingMarkExterior = "[\\p{Spacing_Mark}--[\\u1734\\u302E\\u302F]]";

const spacingMarkExtra =
	"[\\u065F\\u0F7F\\u102B\\u102C\\u1031\\u1033-\\u1035\\u1038\\u103A-\\u103E]";

const terminalSpacingMarkRegex = new RegExp(
	`^(?:${spacingMarkExterior}|${spacingMarkExtra})+$`,
	"v",
);

const rgiEmojiRegex = /^\p{RGI_Emoji}$/v;

// CACHE -----------------------------------------------------------------------

const WIDTH_CACHE_SIZE = 512;

const widthCache = new Map<string, number>();

export const cjkBreakRegex = new RegExp(
	"[\\p{Script_Extensions=Han}\\p{Script_Extensions=Hiragana}" +
		"\\p{Script_Extensions=Katakana}\\p{Script_Extensions=Hangul}" +
		"\\p{Script_Extensions=Bopomofo}]",
	"u",
);

export const cjkPunctuationRegex = new RegExp(
	`(?:(?=\\p{Punctuation})${cjkBreakRegex.source}|[，．：；！？（）［］｛｝“”‘’…—])`,
	"u",
);

export const autocompleteSeparatorRegex = new RegExp(
	`(?:\\s|${cjkPunctuationRegex.source})`,
	"u",
);

export const autocompleteBoundaryRegex = new RegExp(
	`(?:^|${autocompleteSeparatorRegex.source})`,
	"u",
);

// ASCII -----------------------------------------------------------------------

function isPrintableAscii(str: string): boolean {
	for (let i = 0; i < str.length; i++) {
		const code = str.charCodeAt(i);
		if (code < ASCII_PRINTABLE_START || code > ASCII_PRINTABLE_END) {
			return false;
		}
	}
	return true;
}

// fragment width

function truncateFragmentToWidth(
	text: string,
	maxWidth: number,
): { text: string; width: number } {
	if (maxWidth <= 0 || text.length === 0) {
		return { text: "", width: 0 };
	}

	if (isPrintableAscii(text)) {
		const clipped = text.slice(0, maxWidth);
		return { text: clipped, width: clipped.length };
	}

	const hasAnsi = text.includes("\x1b");
	const hasTabs = text.includes("\t");
	if (!hasAnsi && !hasTabs) {
		let result = "";
		let width = 0;
		for (const { segment } of graphemeSegmenter.segment(text)) {
			const w = graphemeWidth(segment);
			if (width + w > maxWidth) {
				break;
			}
			result += segment;
			width += w;
		}
		return { text: result, width };
	}

	let result = "";
	let width = 0;
	let i = 0;
	let pendingAnsi = "";

	while (i < text.length) {
		const ansi = extractAnsiCode(text, i);
		if (ansi) {
			pendingAnsi += ansi.code;
			i += ansi.length;
			continue;
		}

		if (text[i] === "\t") {
			if (width + TAB_WIDTH > maxWidth) {
				break;
			}
			if (pendingAnsi) {
				result += pendingAnsi;
				pendingAnsi = "";
			}
			result += "\t";
			width += TAB_WIDTH;
			i++;
			continue;
		}

		let end = i;
		while (end < text.length && text[end] !== "\t") {
			const nextAnsi = extractAnsiCode(text, end);
			if (nextAnsi) {
				break;
			}
			end++;
		}

		for (const { segment } of graphemeSegmenter.segment(text.slice(i, end))) {
			const w = graphemeWidth(segment);
			if (width + w > maxWidth) {
				return { text: result, width };
			}
			if (pendingAnsi) {
				result += pendingAnsi;
				pendingAnsi = "";
			}
			result += segment;
			width += w;
		}
		i = end;
	}

	return { text: result, width };
}

// truncated result

function finalizeTruncatedResult(
	prefix: string,
	prefixWidth: number,
	ellipsis: string,
	ellipsisWidth: number,
	maxWidth: number,
	pad: boolean,
): string {
	const hyperlinkClose = getActiveOsc8Close(prefix);
	const visibleWidth = prefixWidth + ellipsisWidth;
	let result: string;

	if (ellipsis.length > 0) {
		result = `${prefix}${hyperlinkClose}${SGR_RESET}${ellipsis}${SGR_RESET}`;
	} else {
		result = `${prefix}${hyperlinkClose}${SGR_RESET}`;
	}

	return pad
		? result + " ".repeat(Math.max(0, maxWidth - visibleWidth))
		: result;
}

// WIDTH AND PADDING -----------------------------------------------------------

export function closeBeforePadding(text: string): string {
	if (!text.includes("\x1b")) return "";
	return `${getActiveOsc8Close(text)}\x1b[24m\x1b[25m\x1b[27m\x1b[29m`;
}

// PADDING ---------------------------------------------------------------------

export function padLine(line: string, width: number): string {
	const padding = Math.max(0, width - visibleWidth(line));
	if (padding === 0) return line;
	const guard = closeBeforePadding(line);
	const fill = `${line}${guard}${SGR_RESET}${" ".repeat(padding)}`;
	return guard ? fill : `${line}${" ".repeat(padding)}`;
}

// padding x

export function clampPaddingX(width: number, paddingX: number): number {
	const maxPadding = Math.max(0, Math.floor((width - 1) / 2));

	return Math.min(paddingX, maxPadding);
}

// grapheme width

function graphemeWidth(segment: string): number {
	if (segment.length === 1) {
		const code = segment.charCodeAt(0);
		if (code >= ASCII_PRINTABLE_START && code <= ASCII_PRINTABLE_END)
			return 1;
		if (code === TAB_CODE) return TAB_WIDTH;
	}

	if (terminalSpacingMarkRegex.test(segment)) {
		return [...segment].length;
	}

	if (zeroWidthRegex.test(segment)) {
		return 0;
	}

	if (couldBeEmoji(segment) && rgiEmojiRegex.test(segment)) {
		return 2;
	}

	const base = segment.replace(leadingNonPrintingRegex, "");
	const cp = base.codePointAt(0);
	if (cp === undefined) {
		return 0;
	}

	if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
		return 2;
	}

	let width = eastAsianWidth(cp);

	let followsMark = false;
	const chars = [...base];
	for (const char of chars.slice(1)) {
		if (terminalSpacingMarkRegex.test(char)) {
			width += 1;
			followsMark = false;
		} else if (markCharRegex.test(char)) {
			followsMark = true;
		} else if (!nonPrintingCharRegex.test(char)) {
			const c = char.codePointAt(0)!;
			if (followsMark || (c >= 0xff00 && c <= 0xffef)) {
				width += eastAsianWidth(c);
			} else if (c === 0x0e33 || c === 0x0eb3) {
				width += 1;
			}
			followsMark = false;
		}
	}

	return width;
}

// WIDTH -----------------------------------------------------------------------

export function visibleWidth(str: string): number {
	if (str.length === 0) {
		return 0;
	}

	const asciiWidth = asciiVisibleWidth(str);
	if (asciiWidth !== -1) {
		return asciiWidth;
	}

	const cached = widthCache.get(str);
	if (cached !== undefined) {
		return cached;
	}

	let clean = str;
	if (str.includes("\t")) {
		clean = clean.replace(/\t/g, " ".repeat(TAB_WIDTH));
	}
	let escapeIndex = clean.indexOf("\x1b");
	if (escapeIndex !== -1) {
		let stripped = "";
		let copyFrom = 0;
		while (escapeIndex !== -1) {
			const length = ansiCodeLength(clean, escapeIndex);
			if (length > 0) {
				stripped += clean.slice(copyFrom, escapeIndex);
				escapeIndex += length;
				copyFrom = escapeIndex;
			} else {
				escapeIndex++;
			}
			escapeIndex = clean.indexOf("\x1b", escapeIndex);
		}
		clean = stripped + clean.slice(copyFrom);
	}

	let width = 0;
	for (const { segment } of graphemeSegmenter.segment(clean)) {
		width += graphemeWidth(segment);
	}

	if (widthCache.size >= WIDTH_CACHE_SIZE) {
		const firstKey = widthCache.keys().next().value;
		if (firstKey !== undefined) {
			widthCache.delete(firstKey);
		}
	}
	widthCache.set(str, width);

	return width;
}

// ANSI HANDLING ---------------------------------------------------------------

export function stripControlChars(str: string): string {
	return str.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

// terminal sequences

export function stripTerminalSequences(str: string): string {
	if (!str.includes("\x1b")) return str;

	let result = "";
	let i = 0;
	while (i < str.length) {
		const ansi = extractAnsiCode(str, i);
		if (ansi) {
			i += ansi.length;
			continue;
		}
		result += str[i];
		i++;
	}
	return result;
}

// cell range

export function getGraphemeCellRange(
	line: string,
	column: number,
): GraphemeCellRange | undefined {
	let currentCol = 0;
	let i = 0;
	while (i < line.length) {
		const ansi = extractAnsiCode(line, i);
		if (ansi) {
			i += ansi.length;
			continue;
		}
		let textEnd = i;
		while (textEnd < line.length && !extractAnsiCode(line, textEnd)) {
			textEnd++;
		}
		for (const { segment } of graphemeSegmenter.segment(
			line.slice(i, textEnd),
		)) {
			const width = graphemeWidth(segment);
			if (width > 0 && column >= currentCol && column < currentCol + width) {
				return { start: currentCol, end: currentCol + width };
			}
			currentCol += width;
		}
		i = textEnd;
	}
	return undefined;
}

// at column

export function getOsc8LinkAtColumn(
	line: string,
	column: number,
): string | undefined {
	let activeUrl: string | undefined;
	let currentCol = 0;
	let i = 0;
	while (i < line.length) {
		const ansi = extractAnsiCode(line, i);
		if (ansi) {
			const hyperlink = /^\x1b\]8;[^;]*;([^\x07\x1b]*)(?:\x07|\x1b\\)$/.exec(
				ansi.code,
			);
			if (hyperlink) activeUrl = hyperlink[1] || undefined;
			i += ansi.length;
			continue;
		}
		let textEnd = i;
		while (textEnd < line.length && !extractAnsiCode(line, textEnd)) {
			textEnd++;
		}
		for (const { segment } of graphemeSegmenter.segment(
			line.slice(i, textEnd),
		)) {
			const width = segment === "\t" ? TAB_WIDTH : graphemeWidth(segment);
			if (column >= currentCol && column < currentCol + width)
				return activeUrl;
			currentCol += width;
		}
		i = textEnd;
	}
	return undefined;
}

const THAI_LAO_AM_REGEX = /[\u0e33\u0eb3]/;

const THAI_LAO_AM_GLOBAL_REGEX = /[\u0e33\u0eb3]/g;

// WRAPPING AND SLICING --------------------------------------------------------

export function normalizeTerminalOutput(str: string): string {
	let normalized = str;
	if (THAI_LAO_AM_REGEX.test(normalized)) {
		normalized = normalized.replace(THAI_LAO_AM_GLOBAL_REGEX, (char) =>
			char === "\u0e33" ? "\u0e4d\u0e32" : "\u0ecd\u0eb2",
		);
	}
	if (!normalized.includes("\t")) return normalized;

	let result = "";
	let i = 0;
	while (i < normalized.length) {
		const ansi = extractAnsiCode(normalized, i);
		if (ansi) {
			result += ansi.code;
			i += ansi.length;
			continue;
		}
		result += normalized[i] === "\t" ? " ".repeat(TAB_WIDTH) : normalized[i];
		i++;
	}
	return result;
}

// ansi code

export function extractAnsiCode(
	str: string,
	pos: number,
): { code: string; length: number } | null {
	const length = ansiCodeLength(str, pos);
	return length > 0
		? { code: str.substring(pos, pos + length), length }
		: null;
}

// pad styles

export function closePadStyles(line: string): string {
	let end = 0;
	let i = 0;
	while (i < line.length) {
		const ansi = extractAnsiCode(line, i);
		if (ansi) {
			i += ansi.length;
			continue;
		}
		if (line[i] !== " ") end = i + 1;
		i++;
	}
	while (end > 0 && end < line.length) {
		const ansi = extractAnsiCode(line, end);
		if (ansi) {
			end += ansi.length;
			continue;
		}
		if (line[end] !== " " || line[end + 1] === " ") break;
		const close = extractAnsiCode(line, end + 1);
		if (!close || !closesAttributes(close.code)) break;
		end += close.length + 1;
	}
	if (end === 0 || end >= line.length) return line;
	return `${line.slice(0, end)}${PAD_OFF}${line.slice(end)}`;
}

// closes attributes

function closesAttributes(code: string): boolean {
	const sgr = /^\x1b\[([0-9;]*)m$/.exec(code);
	if (!sgr) return false;
	const params = sgr[1] === "" ? ["0"] : sgr[1].split(";");
	return params.some(
		(param) =>
			param === "0" ||
			param === "39" ||
			param === "49" ||
			/^2[2-9]$/.test(param),
	);
}

// visible width

function asciiVisibleWidth(str: string): number {
	let width = 0;
	let i = 0;
	while (i < str.length) {
		const code = str.charCodeAt(i);
		if (code >= ASCII_PRINTABLE_START && code <= ASCII_PRINTABLE_END) {
			width++;
			i++;
		} else if (code === TAB_CODE) {
			width += TAB_WIDTH;
			i++;
		} else if (code === ESC_CODE) {
			const length = ansiCodeLength(str, i);
			if (length === 0) return -1;
			i += length;
		} else {
			return -1;
		}
	}
	return width;
}

// code length

function ansiCodeLength(str: string, pos: number): number {
	if (pos >= str.length || str.charCodeAt(pos) !== ESC_CODE) return 0;

	const next = str[pos + 1];

	if (next === "[") {
		for (let j = pos + 2; j < str.length; j++) {
			const c = str.charCodeAt(j);
			if (c >= 0x40 && c <= 0x7e) return j + 1 - pos;
			if (c < 0x20 || c > 0x3f) return 0;
		}
		return 0;
	}

	if (next === "]" || next === "_") {
		for (let j = pos + 2; j < str.length; j++) {
			const c = str.charCodeAt(j);
			if (c === 0x07) return j + 1 - pos;
			if (c === 0x1b && str[j + 1] === "\\") return j + 2 - pos;
		}
		return 0;
	}

	return 0;
}

// osc8 hyperlink

function parseOsc8Hyperlink(
	ansiCode: string,
): ActiveHyperlink | null | undefined {
	if (!ansiCode.startsWith("\x1b]8;")) {
		return undefined;
	}

	const terminator: Osc8Terminator = ansiCode.endsWith("\x07")
		? "\x07"
		: "\x1b\\";
	const body = ansiCode.slice(4, terminator === "\x07" ? -1 : -2);
	const separatorIndex = body.indexOf(";");
	if (separatorIndex === -1) {
		return undefined;
	}

	const params = body.slice(0, separatorIndex);
	const url = body.slice(separatorIndex + 1);
	if (!url) {
		return null;
	}
	return { params, url, terminator };
}

// osc8 hyperlink

function formatOsc8Hyperlink(hyperlink: ActiveHyperlink): string {
	return `\x1b]8;${hyperlink.params};${hyperlink.url}${hyperlink.terminator}`;
}

// osc8

function formatOsc8Close(terminator: Osc8Terminator): string {
	return `\x1b]8;;${terminator}`;
}

// active osc8

function getActiveOsc8Close(prefix: string): string {
	if (!prefix.includes("\x1b]8;")) {
		return "";
	}

	let activeHyperlink: ActiveHyperlink | null = null;
	let i = 0;
	while (i < prefix.length) {
		const ansi = extractAnsiCode(prefix, i);
		if (ansi) {
			const hyperlink = parseOsc8Hyperlink(ansi.code);
			if (hyperlink !== undefined) {
				activeHyperlink = hyperlink;
			}
			i += ansi.length;
		} else {
			i++;
		}
	}
	return activeHyperlink ? formatOsc8Close(activeHyperlink.terminator) : "";
}

// TRACKER ---------------------------------------------------------------------

class AnsiCodeTracker {
	private bold = false;
	private dim = false;
	private italic = false;
	private underline = false;
	private blink = false;
	private inverse = false;
	private hidden = false;
	private strikethrough = false;
	private fgColor: string | null = null;
	private bgColor: string | null = null;
	private activeHyperlink: ActiveHyperlink | null = null;

	process(ansiCode: string): void {
		const hyperlink = parseOsc8Hyperlink(ansiCode);
		if (hyperlink !== undefined) {
			this.activeHyperlink = hyperlink;
			return;
		}

		if (!ansiCode.endsWith("m")) {
			return;
		}

		const match = ansiCode.match(/\x1b\[([\d;:]*)m/);
		if (!match) return;

		const params = match[1];
		if (params === "" || params === "0") {
			this.reset();
			return;
		}

		const colonColor = /^(38|48):/.exec(params);
		if (colonColor) {
			if (colonColor[1] === "38") this.fgColor = params;
			else this.bgColor = params;
			return;
		}

		const parts = params.split(";");
		let i = 0;
		while (i < parts.length) {
			const code = Number.parseInt(parts[i], 10);

			if (code === 38 || code === 48) {
				if (parts[i + 1] === "5" && parts[i + 2] !== undefined) {
					const colorCode = `${parts[i]};${parts[i + 1]};${parts[i + 2]}`;
					if (code === 38) {
						this.fgColor = colorCode;
					} else {
						this.bgColor = colorCode;
					}
					i += 3;
					continue;
				} else if (parts[i + 1] === "2" && parts[i + 4] !== undefined) {
					const head = `${parts[i]};${parts[i + 1]};${parts[i + 2]}`;
					const colorCode = `${head};${parts[i + 3]};${parts[i + 4]}`;
					if (code === 38) {
						this.fgColor = colorCode;
					} else {
						this.bgColor = colorCode;
					}
					i += 5;
					continue;
				}
			}

			switch (code) {
				case 0:
					this.reset();
					break;
				case 1:
					this.bold = true;
					break;
				case 2:
					this.dim = true;
					break;
				case 3:
					this.italic = true;
					break;
				case 4:
					this.underline = true;
					break;
				case 5:
					this.blink = true;
					break;
				case 7:
					this.inverse = true;
					break;
				case 8:
					this.hidden = true;
					break;
				case 9:
					this.strikethrough = true;
					break;
				case 21:
					this.bold = false;
					break;
				case 22:
					this.bold = false;
					this.dim = false;
					break;
				case 23:
					this.italic = false;
					break;
				case 24:
					this.underline = false;
					break;
				case 25:
					this.blink = false;
					break;
				case 27:
					this.inverse = false;
					break;
				case 28:
					this.hidden = false;
					break;
				case 29:
					this.strikethrough = false;
					break;
				case 39:
					this.fgColor = null;
					break;
				case 49:
					this.bgColor = null;
					break;
				default:
					if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
						this.fgColor = String(code);
					} else if (
						(code >= 40 && code <= 47) ||
						(code >= 100 && code <= 107)
					) {
						this.bgColor = String(code);
					}
					break;
			}
			i++;
		}
	}

	private reset(): void {
		this.bold = false;
		this.dim = false;
		this.italic = false;
		this.underline = false;
		this.blink = false;
		this.inverse = false;
		this.hidden = false;
		this.strikethrough = false;
		this.fgColor = null;
		this.bgColor = null;
	}

	clear(): void {
		this.reset();
		this.activeHyperlink = null;
	}

	getActiveCodes(): string {
		const codes: string[] = [];
		if (this.bold) codes.push("1");
		if (this.dim) codes.push("2");
		if (this.italic) codes.push("3");
		if (this.underline) codes.push("4");
		if (this.blink) codes.push("5");
		if (this.inverse) codes.push("7");
		if (this.hidden) codes.push("8");
		if (this.strikethrough) codes.push("9");
		if (this.fgColor) codes.push(this.fgColor);
		if (this.bgColor) codes.push(this.bgColor);

		let result = codes.length > 0 ? `\x1b[${codes.join(";")}m` : "";
		if (this.activeHyperlink) {
			result += formatOsc8Hyperlink(this.activeHyperlink);
		}
		return result;
	}

	getActiveBackgroundCode(): string {
		return this.bgColor ? `\x1b[${this.bgColor}m` : "";
	}

	hasActiveCodes(): boolean {
		return (
			this.bold ||
			this.dim ||
			this.italic ||
			this.underline ||
			this.blink ||
			this.inverse ||
			this.hidden ||
			this.strikethrough ||
			this.fgColor !== null ||
			this.bgColor !== null ||
			this.activeHyperlink !== null
		);
	}

	getLineEndReset(): string {
		let result = "";
		if (this.underline) {
			result += "\x1b[24m";
		}
		if (this.blink) {
			result += "\x1b[25m";
		}
		if (this.inverse) {
			result += "\x1b[27m";
		}
		if (this.hidden) {
			result += "\x1b[28m";
		}
		if (this.strikethrough) {
			result += "\x1b[29m";
		}
		if (this.activeHyperlink) {
			result += formatOsc8Close(this.activeHyperlink.terminator);
		}
		return result;
	}
}

// tracker text

function updateTrackerFromText(text: string, tracker: AnsiCodeTracker): void {
	let i = text.indexOf("\x1b");
	while (i !== -1) {
		const length = ansiCodeLength(text, i);
		if (length > 0) {
			tracker.process(text.substring(i, i + length));
			i += length;
		} else {
			i++;
		}
		i = text.indexOf("\x1b", i);
	}
}

// background ansi

export function getActiveBackgroundAnsi(text: string): string {
	const tracker = new AnsiCodeTracker();
	updateTrackerFromText(text, tracker);
	return tracker.getActiveBackgroundCode();
}

function* graphemeSegments(text: string): Generator<string> {
	for (const { segment } of graphemeSegmenter.segment(text)) {
		yield segment;
	}
}

// tokens ansi

function splitIntoTokensWithAnsi(text: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let pendingAnsi = "";
	let currentKind: "space" | "word" | null = null;
	let i = 0;

	const flushCurrent = (): void => {
		if (!current) {
			return;
		}
		tokens.push(current);
		current = "";
		currentKind = null;
	};

	while (i < text.length) {
		const ansiResult = extractAnsiCode(text, i);
		if (ansiResult) {
			pendingAnsi += ansiResult.code;
			i += ansiResult.length;
			continue;
		}

		let end = text.indexOf("\x1b", i + 1);
		while (end !== -1 && ansiCodeLength(text, end) === 0) {
			end = text.indexOf("\x1b", end + 1);
		}
		if (end === -1) end = text.length;

		const chunk = text.slice(i, end);
		const ascii = isPrintableAscii(chunk);
		for (const segment of ascii ? chunk : graphemeSegments(chunk)) {
			const segmentIsSpace = segment === " ";
			if (!ascii && !segmentIsSpace && cjkBreakRegex.test(segment)) {
				flushCurrent();
				const token = pendingAnsi + segment;
				pendingAnsi = "";
				tokens.push(token);
				continue;
			}

			const segmentKind = segmentIsSpace ? "space" : "word";
			if (current && currentKind !== segmentKind) {
				flushCurrent();
			}

			if (pendingAnsi) {
				current += pendingAnsi;
				pendingAnsi = "";
			}

			currentKind = segmentKind;
			current += segment;
		}

		i = end;
	}

	if (pendingAnsi) {
		if (current) {
			current += pendingAnsi;
		} else if (tokens.length > 0) {
			tokens[tokens.length - 1] += pendingAnsi;
		} else {
			current = pendingAnsi;
		}
	}

	if (current) {
		tokens.push(current);
	}

	return tokens;
}

// WRAP ------------------------------------------------------------------------

export function wrapTextWithAnsi(text: string, width: number): string[] {
	if (!text || width <= 0) {
		return [""];
	}

	const inputLines = text.split(/\r\n|\r|\n/);
	const result: string[] = [];
	const tracker = new AnsiCodeTracker();

	for (const inputLine of inputLines) {
		const prefix = result.length > 0 ? tracker.getActiveCodes() : "";
		const wrappedLines = wrapSingleLine(prefix + inputLine, width);
		for (const wrappedLine of wrappedLines) {
			result.push(wrappedLine);
		}
		updateTrackerFromText(inputLine, tracker);
	}

	return result.length > 0 ? result.map(clampWrappedLineToWidth(width)) : [""];
}

// line width

function clampWrappedLineToWidth(width: number): (line: string) => string {
	return (line) =>
		visibleWidth(line) <= width ? line : truncateToWidth(line, width, "");
}

// single line

function wrapSingleLine(line: string, width: number): string[] {
	if (!line) {
		return [""];
	}

	const visibleLength = visibleWidth(line);
	if (visibleLength <= width) {
		return [line];
	}

	const wrapped: string[] = [];
	const tracker = new AnsiCodeTracker();
	const tokens = splitIntoTokensWithAnsi(line);

	let currentLine = "";
	let currentVisibleLength = 0;

	for (const token of tokens) {
		const tokenVisibleLength = visibleWidth(token);
		const isWhitespace = token.trim() === "";

		if (tokenVisibleLength > width && !isWhitespace) {
			if (currentLine) {
				const lineEndReset = tracker.getLineEndReset();
				if (lineEndReset) {
					currentLine += lineEndReset;
				}
				wrapped.push(currentLine);
				currentLine = "";
				currentVisibleLength = 0;
			}

			const broken = breakLongWord(token, width, tracker);
			for (let i = 0; i < broken.length - 1; i++) {
				wrapped.push(broken[i]!);
			}
			currentLine = broken[broken.length - 1];
			currentVisibleLength = visibleWidth(currentLine);
			continue;
		}

		const totalNeeded = currentVisibleLength + tokenVisibleLength;

		if (totalNeeded > width && currentVisibleLength > 0) {
			let lineToWrap = currentLine.trimEnd();
			const lineEndReset = tracker.getLineEndReset();
			if (lineEndReset) {
				lineToWrap += lineEndReset;
			}
			if (visibleWidth(lineToWrap) > 0) {
				wrapped.push(lineToWrap);
			}
			if (isWhitespace) {
				currentLine = tracker.getActiveCodes();
				currentVisibleLength = 0;
			} else {
				currentLine = tracker.getActiveCodes() + token;
				currentVisibleLength = tokenVisibleLength;
			}
		} else {
			currentLine += token;
			currentVisibleLength += tokenVisibleLength;
		}

		updateTrackerFromText(token, tracker);
	}

	if (currentLine) {
		wrapped.push(currentLine);
	}

	return wrapped.length > 0 ? wrapped.map((line) => line.trimEnd()) : [""];
}

export const PUNCTUATION_REGEX = /[(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/;

const PAD_OFF = "\x1b[22m\x1b[23m\x1b[24m\x1b[25m\x1b[27m\x1b[28m\x1b[29m";

// whitespace char
export function isWhitespaceChar(char: string): boolean {
	return /\s/.test(char);
}

// long word
function breakLongWord(
	word: string,
	width: number,
	tracker: AnsiCodeTracker,
): string[] {
	const lines: string[] = [];
	let currentLine = tracker.getActiveCodes();
	let currentWidth = 0;

	let i = 0;
	const segments: Array<{ type: "ansi" | "grapheme"; value: string }> = [];

	while (i < word.length) {
		const ansiResult = extractAnsiCode(word, i);
		if (ansiResult) {
			segments.push({ type: "ansi", value: ansiResult.code });
			i += ansiResult.length;
		} else {
			let end = i;
			while (end < word.length) {
				const nextAnsi = extractAnsiCode(word, end);
				if (nextAnsi) break;
				end++;
			}
			const textPortion = word.slice(i, end);
			for (const seg of graphemeSegmenter.segment(textPortion)) {
				segments.push({ type: "grapheme", value: seg.segment });
			}
			i = end;
		}
	}

	for (const seg of segments) {
		if (seg.type === "ansi") {
			currentLine += seg.value;
			tracker.process(seg.value);
			continue;
		}

		const grapheme = seg.value;
		if (!grapheme) continue;

		const graphemeWidth = visibleWidth(grapheme);

		if (currentWidth > 0 && currentWidth + graphemeWidth > width) {
			const lineEndReset = tracker.getLineEndReset();
			if (lineEndReset) {
				currentLine += lineEndReset;
			}
			lines.push(currentLine);
			currentLine = tracker.getActiveCodes();
			currentWidth = 0;
		}

		currentLine += grapheme;
		currentWidth += graphemeWidth;
	}

	if (currentLine) {
		lines.push(currentLine);
	}

	return lines.length > 0 ? lines : [""];
}

// STYLING AND TRUNCATION ------------------------------------------------------

export function applyBackgroundToLine(
	line: string,
	width: number,
	bgFn: (text: string) => string,
): string {
	const visibleLen = visibleWidth(line);
	const paddingNeeded = Math.max(0, width - visibleLen);
	const padding = " ".repeat(paddingNeeded);

	const withPadding = `${line}${closeBeforePadding(line)}${padding}`;
	return bgFn(withPadding);
}

// TRUNCATE --------------------------------------------------------------------

export function truncateToWidth(
	text: string,
	maxWidth: number,
	ellipsis: string = "...",
	pad: boolean = false,
): string {
	if (maxWidth <= 0) {
		return "";
	}

	if (text.length === 0) {
		return pad ? " ".repeat(maxWidth) : "";
	}

	const ellipsisWidth = visibleWidth(ellipsis);
	if (ellipsisWidth >= maxWidth) {
		if (visibleWidth(text) <= maxWidth) {
			return pad ? padLine(text, maxWidth) : text;
		}

		const clippedEllipsis = truncateFragmentToWidth(ellipsis, maxWidth);
		if (clippedEllipsis.width === 0) {
			return pad ? " ".repeat(maxWidth) : "";
		}
		return finalizeTruncatedResult(
			"",
			0,
			clippedEllipsis.text,
			clippedEllipsis.width,
			maxWidth,
			pad,
		);
	}

	if (isPrintableAscii(text)) {
		if (text.length <= maxWidth) {
			return pad ? text + " ".repeat(maxWidth - text.length) : text;
		}
		const targetWidth = maxWidth - ellipsisWidth;
		return finalizeTruncatedResult(
			text.slice(0, targetWidth),
			targetWidth,
			ellipsis,
			ellipsisWidth,
			maxWidth,
			pad,
		);
	}

	const targetWidth = maxWidth - ellipsisWidth;
	let result = "";
	let pendingAnsi = "";
	let visibleSoFar = 0;
	let keptWidth = 0;
	let keepContiguousPrefix = true;
	let overflowed = false;
	let exhaustedInput = false;
	const hasAnsi = text.includes("\x1b");
	const hasTabs = text.includes("\t");

	if (!hasAnsi && !hasTabs) {
		for (const { segment } of graphemeSegmenter.segment(text)) {
			const width = graphemeWidth(segment);
			if (keepContiguousPrefix && keptWidth + width <= targetWidth) {
				result += segment;
				keptWidth += width;
			} else {
				keepContiguousPrefix = false;
			}
			visibleSoFar += width;
			if (visibleSoFar > maxWidth) {
				overflowed = true;
				break;
			}
		}
		exhaustedInput = !overflowed;
	} else {
		let i = 0;
		while (i < text.length) {
			const ansi = extractAnsiCode(text, i);
			if (ansi) {
				pendingAnsi += ansi.code;
				i += ansi.length;
				continue;
			}

			if (text[i] === "\t") {
				if (keepContiguousPrefix && keptWidth + TAB_WIDTH <= targetWidth) {
					if (pendingAnsi) {
						result += pendingAnsi;
						pendingAnsi = "";
					}
					result += "\t";
					keptWidth += TAB_WIDTH;
				} else {
					keepContiguousPrefix = false;
					pendingAnsi = "";
				}
				visibleSoFar += TAB_WIDTH;
				if (visibleSoFar > maxWidth) {
					overflowed = true;
					break;
				}
				i++;
				continue;
			}

			let end = i;
			while (end < text.length && text[end] !== "\t") {
				const nextAnsi = extractAnsiCode(text, end);
				if (nextAnsi) {
					break;
				}
				end++;
			}

			for (const { segment } of graphemeSegmenter.segment(
				text.slice(i, end),
			)) {
				const width = graphemeWidth(segment);
				if (keepContiguousPrefix && keptWidth + width <= targetWidth) {
					if (pendingAnsi) {
						result += pendingAnsi;
						pendingAnsi = "";
					}
					result += segment;
					keptWidth += width;
				} else {
					keepContiguousPrefix = false;
					pendingAnsi = "";
				}

				visibleSoFar += width;
				if (visibleSoFar > maxWidth) {
					overflowed = true;
					break;
				}
			}
			if (overflowed) {
				break;
			}
			i = end;
		}
		exhaustedInput = i >= text.length;
	}

	if (!overflowed && exhaustedInput) {
		return pad ? padLine(text, maxWidth) : text;
	}

	return finalizeTruncatedResult(
		result,
		keptWidth,
		ellipsis,
		ellipsisWidth,
		maxWidth,
		pad,
	);
}

// slice column
export function sliceByColumn(
	line: string,
	startCol: number,
	length: number,
	strict = false,
): string {
	return sliceWithWidth(line, startCol, length, strict).text;
}

// slice width
export function sliceWithWidth(
	line: string,
	startCol: number,
	length: number,
	strict = false,
): { text: string; width: number } {
	if (length <= 0) return { text: "", width: 0 };
	const endCol = startCol + length;
	let result = "";
	let resultWidth = 0;
	let currentCol = 0;
	let i = 0;
	let pendingAnsi = "";

	while (i < line.length) {
		const ansi = extractAnsiCode(line, i);
		if (ansi) {
			if (currentCol >= startCol && currentCol < endCol) {
				result += pendingAnsi + ansi.code;
				pendingAnsi = "";
			} else if (currentCol < startCol) pendingAnsi += ansi.code;
			i += ansi.length;
			continue;
		}

		let textEnd = i;
		while (textEnd < line.length && !extractAnsiCode(line, textEnd)) {
			textEnd++;
		}

		for (const { segment } of graphemeSegmenter.segment(
			line.slice(i, textEnd),
		)) {
			const w = graphemeWidth(segment);
			const inRange = currentCol >= startCol && currentCol < endCol;
			const fits = !strict || currentCol + w <= endCol;
			if (inRange && fits) {
				if (pendingAnsi) {
					result += pendingAnsi;
					pendingAnsi = "";
				}
				result += segment;
				resultWidth += w;
			}
			currentCol += w;
			if (currentCol >= endCol) break;
		}
		i = textEnd;
		if (currentCol >= endCol) break;
	}
	return { text: result, width: resultWidth };
}

const pooledStyleTracker = new AnsiCodeTracker();

// extract segments
export function extractSegments(
	line: string,
	beforeEnd: number,
	afterStart: number,
	afterLen: number,
	strictAfter = false,
): { before: string; beforeWidth: number; after: string; afterWidth: number } {
	let before = "";
	let beforeWidth = 0;
	let after = "";
	let afterWidth = 0;
	let currentCol = 0;
	let i = 0;
	let pendingAnsiBefore = "";
	let afterStarted = false;
	const afterEnd = afterStart + afterLen;

	pooledStyleTracker.clear();

	while (i < line.length) {
		const ansi = extractAnsiCode(line, i);
		if (ansi) {
			pooledStyleTracker.process(ansi.code);
			if (currentCol < beforeEnd) {
				pendingAnsiBefore += ansi.code;
			} else if (
				currentCol >= afterStart &&
				currentCol < afterEnd &&
				afterStarted
			) {
				after += ansi.code;
			}
			i += ansi.length;
			continue;
		}

		let textEnd = i;
		while (textEnd < line.length && !extractAnsiCode(line, textEnd)) {
			textEnd++;
		}

		for (const { segment } of graphemeSegmenter.segment(
			line.slice(i, textEnd),
		)) {
			const w = graphemeWidth(segment);

			if (currentCol < beforeEnd && currentCol + w <= beforeEnd) {
				if (pendingAnsiBefore) {
					before += pendingAnsiBefore;
					pendingAnsiBefore = "";
				}
				before += segment;
				beforeWidth += w;
			} else if (currentCol >= afterStart && currentCol < afterEnd) {
				const fits = !strictAfter || currentCol + w <= afterEnd;
				if (fits) {
					if (!afterStarted) {
						after += pooledStyleTracker.getActiveCodes();
						afterStarted = true;
					}
					after += segment;
					afterWidth += w;
				}
			}

			currentCol += w;
			if (afterLen <= 0 ? currentCol >= beforeEnd : currentCol >= afterEnd)
				break;
		}
		i = textEnd;
		if (afterLen <= 0 ? currentCol >= beforeEnd : currentCol >= afterEnd)
			break;
	}

	return { before, beforeWidth, after, afterWidth };
}
