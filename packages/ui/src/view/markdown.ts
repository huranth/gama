// MARKDOWN --------------------------------------------------------------------

import {
	Marked,
	type Token,
	Tokenizer,
	type TokenizerExtension,
	type Tokens,
} from "marked";
import { ANSI_CELL_RESET, ANSI_RESET } from "../colors.ts";
import { getGlyphSet } from "../glyphs.ts";
import { renderLatex } from "../latex.ts";
import type { Component } from "../screen.ts";
import { getCapabilities, hyperlink, isImageLine } from "../terminal-image.ts";
import {
	applyBackgroundToLine,
	clampPaddingX,
	padLine,
	stripControlChars,
	visibleWidth,
	wrapTextWithAnsi,
} from "../utils.ts";

// TYPES -----------------------------------------------------------------------

interface LatexToken extends Tokens.Generic {
	type: "latex" | "latexBlock";
	text: string;
	pending?: boolean;
}

// STYLING ---------------------------------------------------------------------

export interface DefaultTextStyle {
	color?: (text: string) => string;
	bgColor?: (text: string) => string;
	bold?: boolean;
	italic?: boolean;
	strikethrough?: boolean;
	underline?: boolean;
}

// markdown theme

export interface MarkdownTheme {
	heading: (text: string) => string;
	link: (text: string) => string;
	linkUrl: (text: string) => string;
	code: (text: string) => string;
	codeBlock: (text: string) => string;
	codeBlockBorder: (text: string) => string;
	quote: (text: string) => string;
	quoteBorder: (text: string) => string;
	hr: (text: string) => string;
	listBullet: (text: string) => string;
	bold: (text: string) => string;
	italic: (text: string) => string;
	strikethrough: (text: string) => string;
	underline: (text: string) => string;
	highlightCode?: (code: string, lang?: string) => string[];
	codeBlockIndent?: string;
}

// markdown options

export interface MarkdownOptions {
	preserveOrderedListMarkers?: boolean;
	preserveBackslashEscapes?: boolean;
	transform?: (markdown: string, availableWidth: number) => string;
	renderLatex?: boolean;
}

// style context

interface InlineStyleContext {
	applyText: (text: string) => string;
	stylePrefix: string;
}

// CONSTANTS -------------------------------------------------------------------

const STRICT_STRIKETHROUGH_REGEX =
	/^(~~)(?=[^\s~])((?:\\.|[^\\])*?(?:\\.|[^\s~\\]))\1(?=[^~]|$)/;

const MAX_RULE_WIDTH = 80;

const MAX_WORD_WIDTH = 30;

const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

const STYLE_SENTINEL = "\u0000";

// safe link

function isSafeLinkTarget(href: string): boolean {
	try {
		return SAFE_LINK_PROTOCOLS.has(new URL(href).protocol);
	} catch {
		// best effort
		return false;
	}
}

// TOKENIZER -------------------------------------------------------------------

class StrictStrikethroughTokenizer extends Tokenizer {
	override del(src: string): Tokens.Del | undefined {
		const match = STRICT_STRIKETHROUGH_REGEX.exec(src);
		if (!match) {
			return undefined;
		}

		const text = match[2];
		return {
			type: "del",
			raw: match[0],
			text,
			tokens: this.lexer.inlineTokens(text),
		};
	}
}

// HELPERS ---------------------------------------------------------------------

function isEscaped(source: string, index: number): boolean {
	let backslashes = 0;
	for (
		let position = index - 1;
		position >= 0 && source[position] === "\\";
		position--
	) {
		backslashes++;
	}
	return backslashes % 2 === 1;
}

// closing delimiter

function findClosingDelimiter(
	source: string,
	closing: string,
	start: number,
): number {
	let index = source.indexOf(closing, start);
	while (index >= 0 && isEscaped(source, index)) {
		index = source.indexOf(closing, index + closing.length);
	}
	return index;
}

// dollar math

function looksLikePendingDollarMath(source: string): boolean {
	return /\\[A-Za-z]+|[_^=+*/<>()[\]|±≤≥≠≈∈→⇒∞∫∑√-]/.test(source);
}

// LATEX -----------------------------------------------------------------------

function tokenizeInlineLatex(source: string): LatexToken | undefined {
	let opening = "";
	let closing = "";
	if (source.startsWith("$$")) {
		opening = "$$";
		closing = "$$";
	} else if (source.startsWith("\\(")) {
		opening = "\\(";
		closing = "\\)";
	} else if (source.startsWith("\\[")) {
		opening = "\\[";
		closing = "\\]";
	} else if (source.startsWith("$") && !/^\$\s/.test(source)) {
		opening = "$";
		closing = "$";
	} else {
		return undefined;
	}

	const closingIndex = findClosingDelimiter(source, closing, opening.length);
	if (
		closingIndex >= 0 &&
		opening === "$" &&
		(/\s$/.test(source.slice(opening.length, closingIndex)) ||
			/^\d/.test(source.slice(closingIndex + 1)) ||
			(/^[A-Z_][A-Z0-9_]*(?:[^A-Za-z0-9_\s])?$/.test(
				source.slice(opening.length, closingIndex),
			) &&
				/^[A-Za-z_][A-Za-z0-9_]*/.test(source.slice(closingIndex + 1))) ||
			source.slice(opening.length, closingIndex).includes("`"))
	) {
		return undefined;
	}

	if (closingIndex < 0) {
		const pendingSource = source.slice(opening.length);
		if (
			opening.startsWith("\\") ||
			looksLikePendingDollarMath(pendingSource)
		) {
			return {
				type: "latex",
				raw: source,
				text: pendingSource,
				pending: true,
			};
		}
		return undefined;
	}

	const text = source.slice(opening.length, closingIndex);
	if (!text || text.includes("\n")) {
		return undefined;
	}

	const raw = source.slice(0, closingIndex + closing.length);
	return { type: "latex", raw, text };
}

// block latex

function tokenizeBlockLatex(source: string): LatexToken | undefined {
	const dollarMatch =
		/^ {0,3}\$\$[ \t]*(?:\n)?([\s\S]*?)\$\$[ \t]*(?:\n|$)/.exec(source);
	if (dollarMatch?.[1]) {
		return {
			type: "latexBlock",
			raw: dollarMatch[0],
			text: dollarMatch[1].trim(),
		};
	}

	const bracketMatch =
		/^ {0,3}\\\[[ \t]*(?:\n)?([\s\S]*?)\\\][ \t]*(?:\n|$)/.exec(source);
	if (bracketMatch?.[1]) {
		return {
			type: "latexBlock",
			raw: bracketMatch[0],
			text: bracketMatch[1].trim(),
		};
	}

	const pendingBracket = /^ {0,3}\\\[[ \t]*(?:\n)?([\s\S]*)$/.exec(source);
	if (pendingBracket) {
		return {
			type: "latexBlock",
			raw: pendingBracket[0],
			text: pendingBracket[1],
			pending: true,
		};
	}
	const pendingDollar = /^ {0,3}\$\$[ \t]*(?:\n)?([\s\S]*)$/.exec(source);
	if (pendingDollar?.[1] && looksLikePendingDollarMath(pendingDollar[1])) {
		return {
			type: "latexBlock",
			raw: pendingDollar[0],
			text: pendingDollar[1],
			pending: true,
		};
	}
	return undefined;
}

// EXTENSIONS ------------------------------------------------------------------

const LATEX_MARKDOWN_EXTENSIONS: readonly TokenizerExtension[] = [
	{
		name: "latexBlock",
		level: "block",
		start(source) {
			const match = /(?:^|\n) {0,3}(?:\$\$|\\\[)/.exec(source);
			return match
				? match.index + (match[0].startsWith("\n") ? 1 : 0)
				: undefined;
		},
		tokenizer: tokenizeBlockLatex,
	},
	{
		name: "latex",
		level: "inline",
		start(source) {
			const indices = [
				source.indexOf("$"),
				source.indexOf("\\("),
				source.indexOf("\\["),
			].filter((index) => index >= 0);
			return indices.length > 0 ? Math.min(...indices) : undefined;
		},
		tokenizer: tokenizeInlineLatex,
	},
];

// closing fences

function trimPartialClosingFences(tokens: readonly Token[]): void {
	const token = tokens[tokens.length - 1];
	if (token?.type === "list") {
		trimPartialClosingFences(
			token.items[token.items.length - 1]?.tokens ?? [],
		);
		return;
	}
	if (token?.type === "blockquote") {
		trimPartialClosingFences(token.tokens ?? []);
		return;
	}
	if (token?.type !== "code") {
		return;
	}

	const marker = /^(`{3,}|~{3,})/.exec(token.raw)?.[1];
	const lastLine = token.raw.split("\n").pop();
	if (
		!marker ||
		!lastLine ||
		lastLine.length >= marker.length ||
		lastLine !== marker[0]?.repeat(lastLine.length)
	) {
		return;
	}

	token.text = token.text.slice(0, -lastLine.length).replace(/\n$/, "");
}

// STATE -----------------------------------------------------------------------

const markdownParser = new Marked();
markdownParser.setOptions({
	tokenizer: new StrictStrikethroughTokenizer(),
});
markdownParser.use({ extensions: [...LATEX_MARKDOWN_EXTENSIONS] });

// MARKDOWN VIEW ---------------------------------------------------------------

export class Markdown implements Component {
	private text: string;
	private paddingX: number;
	private paddingY: number;
	private defaultTextStyle?: DefaultTextStyle;
	private theme: MarkdownTheme;
	private options: MarkdownOptions;
	private defaultStylePrefix?: string;

	private cachedText?: string;
	private cachedWidth?: number;
	private cachedLines?: string[];
	private cachedTokens?: { source: string; tokens: Token[] };

	constructor(
		text: string,
		paddingX: number,
		paddingY: number,
		theme: MarkdownTheme,
		defaultTextStyle?: DefaultTextStyle,
		options?: MarkdownOptions,
	) {
		this.text = text;
		this.paddingX = paddingX;
		this.paddingY = paddingY;
		this.theme = theme;
		this.defaultTextStyle = defaultTextStyle;
		this.options = options ? { ...options } : {};
	}

	// api ------------------------------------------------------------------------

	setText(text: string): void {
		this.text = text;
		this.invalidate();
	}

	invalidate(): void {
		this.cachedText = undefined;
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): string[] {
		if (
			this.cachedLines &&
			this.cachedText === this.text &&
			this.cachedWidth === width
		) {
			return this.cachedLines;
		}

		const paddingX = clampPaddingX(width, this.paddingX);
		const contentWidth = Math.max(1, width - paddingX * 2);
		const text =
			this.options.transform?.(this.text, contentWidth) ?? this.text;

		if (!text || text.trim() === "") {
			const result: string[] = [];
			this.cachedText = this.text;
			this.cachedWidth = width;
			this.cachedLines = result;
			return result;
		}

		const normalizedText = stripControlChars(text).replace(/\t/g, "   ");

		const cached = this.cachedTokens;
		let tokens =
			cached?.source === normalizedText ? cached.tokens : undefined;
		if (!tokens) {
			tokens = markdownParser.lexer(normalizedText);
			trimPartialClosingFences(tokens);
			this.cachedTokens = { source: normalizedText, tokens };
		}

		const renderedLines: string[] = [];

		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i];
			const nextToken = tokens[i + 1];
			const tokenLines = this.renderToken(
				token,
				contentWidth,
				nextToken?.type,
			);
			for (const tokenLine of tokenLines) {
				renderedLines.push(tokenLine);
			}
		}

		const wrappedLines: string[] = [];
		for (const line of renderedLines) {
			if (isImageLine(line)) {
				wrappedLines.push(line);
			} else {
				for (const wrappedLine of wrapTextWithAnsi(line, contentWidth)) {
					wrappedLines.push(wrappedLine);
				}
			}
		}

		const leftMargin = " ".repeat(paddingX);
		const rightMargin = " ".repeat(paddingX);
		const bgFn = this.defaultTextStyle?.bgColor;
		const contentLines: string[] = [];

		for (const line of wrappedLines) {
			if (isImageLine(line)) {
				contentLines.push(line);
				continue;
			}

			const lineWithMargins = leftMargin + line + rightMargin;

			if (bgFn) {
				contentLines.push(
					applyBackgroundToLine(lineWithMargins, width, bgFn),
				);
			} else {
				contentLines.push(padLine(lineWithMargins, width));
			}
		}

		const emptyLine = " ".repeat(width);
		const emptyLines: string[] = [];
		for (let i = 0; i < this.paddingY; i++) {
			const line = bgFn
				? applyBackgroundToLine(emptyLine, width, bgFn)
				: emptyLine;
			emptyLines.push(line);
		}

		const result = emptyLines.concat(contentLines, emptyLines);

		this.cachedText = this.text;
		this.cachedWidth = width;
		this.cachedLines = result;

		return result.length > 0 ? result : [""];
	}

	private applyDefaultStyle(text: string): string {
		if (!this.defaultTextStyle) {
			return text;
		}

		let styled = text;

		if (this.defaultTextStyle.color) {
			styled = this.defaultTextStyle.color(styled);
		}

		if (this.defaultTextStyle.bold) {
			styled = this.theme.bold(styled);
		}
		if (this.defaultTextStyle.italic) {
			styled = this.theme.italic(styled);
		}
		if (this.defaultTextStyle.strikethrough) {
			styled = this.theme.strikethrough(styled);
		}
		if (this.defaultTextStyle.underline) {
			styled = this.theme.underline(styled);
		}

		return styled;
	}

	private extractStylePrefix(styled: string): string {
		const sentinelIndex = styled.indexOf(STYLE_SENTINEL);
		return sentinelIndex >= 0 ? styled.slice(0, sentinelIndex) : "";
	}

	private getDefaultStylePrefix(): string {
		if (!this.defaultTextStyle) {
			return "";
		}

		if (this.defaultStylePrefix !== undefined) {
			return this.defaultStylePrefix;
		}

		this.defaultStylePrefix = this.extractStylePrefix(
			this.applyDefaultStyle(STYLE_SENTINEL),
		);
		return this.defaultStylePrefix;
	}

	private getStylePrefix(styleFn: (text: string) => string): string {
		return this.extractStylePrefix(styleFn(STYLE_SENTINEL));
	}

	private getDefaultInlineStyleContext(): InlineStyleContext {
		return {
			applyText: (text: string) => this.applyDefaultStyle(text),
			stylePrefix: this.getDefaultStylePrefix(),
		};
	}

	// tokens ---------------------------------------------------------------------

	private renderToken(
		token: Token,
		width: number,
		nextTokenType?: string,
		styleContext?: InlineStyleContext,
	): string[] {
		const lines: string[] = [];

		switch (token.type) {
			case "heading": {
				const headingLevel = token.depth;

				let headingStyleFn: (text: string) => string;
				if (headingLevel === 1) {
					headingStyleFn = (text: string) =>
						this.theme.heading(
							this.theme.bold(this.theme.underline(text)),
						);
				} else {
					headingStyleFn = (text: string) =>
						this.theme.heading(this.theme.bold(text));
				}

				const headingStyleContext: InlineStyleContext = {
					applyText: headingStyleFn,
					stylePrefix: this.getStylePrefix(headingStyleFn),
				};

				const headingText = this.renderInlineTokens(
					token.tokens || [],
					headingStyleContext,
				);
				lines.push(headingText);
				if (nextTokenType && nextTokenType !== "space") {
					lines.push("");
				}
				break;
			}

			case "paragraph": {
				const paragraphText = this.renderInlineTokens(
					token.tokens || [],
					styleContext,
				);
				lines.push(paragraphText);
				if (
					nextTokenType &&
					nextTokenType !== "list" &&
					nextTokenType !== "space"
				) {
					lines.push("");
				}
				break;
			}

			case "text":
				lines.push(this.renderInlineTokens([token], styleContext));
				break;

			case "latexBlock": {
				const latexToken = token as LatexToken;
				const rendered =
					!latexToken.pending && this.options.renderLatex !== false
						? (renderLatex(latexToken.text, { display: true }) ??
							latexToken.raw.trim())
						: latexToken.raw.trim();
				for (const line of rendered.split("\n")) {
					lines.push(this.applyDefaultStyle(line));
				}
				if (nextTokenType && nextTokenType !== "space") {
					lines.push("");
				}
				break;
			}

			case "code": {
				const indent = this.theme.codeBlockIndent ?? "  ";
				if (this.theme.highlightCode) {
					const highlightedLines = this.theme.highlightCode(
						token.text,
						token.lang,
					);
					for (const hlLine of highlightedLines) {
						lines.push(`${indent}${hlLine}`);
					}
				} else {
					const codeLines = token.text.split("\n");
					for (const codeLine of codeLines) {
						lines.push(`${indent}${this.theme.codeBlock(codeLine)}`);
					}
				}
				if (nextTokenType && nextTokenType !== "space") {
					lines.push("");
				}
				break;
			}

			case "list": {
				const listLines = this.renderList(
					token as Tokens.List,
					0,
					width,
					styleContext,
				);
				lines.push(...listLines);
				break;
			}

			case "table": {
				const tableLines = this.renderTable(
					token as Tokens.Table,
					width,
					nextTokenType,
					styleContext,
				);
				lines.push(...tableLines);
				break;
			}

			case "blockquote": {
				const quoteStyle = (text: string) =>
					this.theme.quote(this.theme.italic(text));
				const quoteStylePrefix = this.getStylePrefix(quoteStyle);
				const applyQuoteStyle = (line: string): string => {
					if (!quoteStylePrefix) {
						return quoteStyle(line);
					}
					const lineWithReappliedStyle = line
						.split(ANSI_RESET)
						.join(`${ANSI_RESET}${quoteStylePrefix}`);
					return quoteStyle(lineWithReappliedStyle);
				};

				const quoteContentWidth = Math.max(1, width - 2);

				const quoteInlineStyleContext: InlineStyleContext = {
					applyText: (text: string) => text,
					stylePrefix: quoteStylePrefix,
				};
				const quoteTokens = token.tokens || [];
				const renderedQuoteLines: string[] = [];
				for (let i = 0; i < quoteTokens.length; i++) {
					const quoteToken = quoteTokens[i];
					const nextQuoteToken = quoteTokens[i + 1];
					renderedQuoteLines.push(
						...this.renderToken(
							quoteToken,
							quoteContentWidth,
							nextQuoteToken?.type,
							quoteInlineStyleContext,
						),
					);
				}

				while (
					renderedQuoteLines.length > 0 &&
					renderedQuoteLines[renderedQuoteLines.length - 1] === ""
				) {
					renderedQuoteLines.pop();
				}

				for (const quoteLine of renderedQuoteLines) {
					const styledLine = applyQuoteStyle(quoteLine);
					const wrappedLines = wrapTextWithAnsi(
						styledLine,
						quoteContentWidth,
					);
					for (const wrappedLine of wrappedLines) {
						lines.push(
							this.theme.quoteBorder(`${getGlyphSet().vertical} `) +
								wrappedLine,
						);
					}
				}
				if (nextTokenType && nextTokenType !== "space") {
					lines.push("");
				}
				break;
			}

			case "hr":
				lines.push(
					this.theme.hr(
						getGlyphSet().horizontal.repeat(
							Math.min(width, MAX_RULE_WIDTH),
						),
					),
				);
				if (nextTokenType && nextTokenType !== "space") {
					lines.push("");
				}
				break;

			case "html":
				if ("raw" in token && typeof token.raw === "string") {
					lines.push(this.applyDefaultStyle(token.raw.trim()));
				}
				break;

			case "space":
				lines.push("");
				break;

			default:
				if ("text" in token && typeof token.text === "string") {
					lines.push(token.text);
				}
		}

		return lines;
	}

	private renderInlineTokens(
		tokens: Token[],
		styleContext?: InlineStyleContext,
	): string {
		let result = "";
		const resolvedStyleContext =
			styleContext ?? this.getDefaultInlineStyleContext();
		const { applyText, stylePrefix } = resolvedStyleContext;
		const applyTextWithNewlines = (text: string): string => {
			const segments: string[] = text.split("\n");
			return segments
				.map((segment: string) => applyText(segment))
				.join("\n");
		};

		for (const token of tokens) {
			switch (token.type) {
				case "latex": {
					const latexToken = token as LatexToken;
					const rendered =
						!latexToken.pending && this.options.renderLatex !== false
							? (renderLatex(latexToken.text) ?? latexToken.raw)
							: latexToken.raw;
					result += applyTextWithNewlines(rendered);
					break;
				}

				case "escape":
					result += applyTextWithNewlines(
						this.options.preserveBackslashEscapes
							? token.raw
							: token.text,
					);
					break;

				case "text":
					if (token.tokens && token.tokens.length > 0) {
						result += this.renderInlineTokens(
							token.tokens,
							resolvedStyleContext,
						);
					} else {
						result += applyTextWithNewlines(token.text);
					}
					break;

				case "paragraph":
					result += this.renderInlineTokens(
						token.tokens || [],
						resolvedStyleContext,
					);
					break;

				case "strong": {
					const boldContent = this.renderInlineTokens(
						token.tokens || [],
						resolvedStyleContext,
					);
					result += this.theme.bold(boldContent) + stylePrefix;
					break;
				}

				case "em": {
					const italicContent = this.renderInlineTokens(
						token.tokens || [],
						resolvedStyleContext,
					);
					result += this.theme.italic(italicContent) + stylePrefix;
					break;
				}

				case "codespan":
					result += this.theme.code(token.text) + stylePrefix;
					break;

				case "link": {
					const linkText = this.renderInlineTokens(
						token.tokens || [],
						resolvedStyleContext,
					);
					const styledLink = this.theme.link(linkText);
					if (
						getCapabilities().hyperlinks &&
						isSafeLinkTarget(token.href)
					) {
						result += hyperlink(styledLink, token.href) + stylePrefix;
					} else {
						const hrefForComparison = token.href.startsWith("mailto:")
							? token.href.slice(7)
							: token.href;
						if (
							token.text === token.href ||
							token.text === hrefForComparison
						) {
							result += styledLink + stylePrefix;
						} else {
							result +=
								styledLink +
								this.theme.linkUrl(` (${token.href})`) +
								stylePrefix;
						}
					}
					break;
				}

				case "br":
					result += "\n";
					break;

				case "del": {
					const delContent = this.renderInlineTokens(
						token.tokens || [],
						resolvedStyleContext,
					);
					result += this.theme.strikethrough(delContent) + stylePrefix;
					break;
				}

				case "html":
					if ("raw" in token && typeof token.raw === "string") {
						result += applyTextWithNewlines(token.raw);
					}
					break;

				default:
					if ("text" in token && typeof token.text === "string") {
						result += applyTextWithNewlines(token.text);
					}
			}
		}

		while (stylePrefix && result.endsWith(stylePrefix)) {
			result = result.slice(0, -stylePrefix.length);
		}

		return result;
	}

	private getOrderedListMarker(item: Tokens.ListItem): string | undefined {
		const match = /^(?: {0,3})(\d{1,9}[.)])[ \t]+/.exec(item.raw);
		return match ? `${match[1]} ` : undefined;
	}

	private getUnorderedListMarker(item: Tokens.ListItem): string | undefined {
		const match = /^(?: {0,3})([-+*])(?:[ \t]+|(?=\r?\n|$))/.exec(item.raw);
		return match ? `${match[1]} ` : undefined;
	}

	// ----------------------------------------------------------------------------
	// LISTS AND TABLES
	// ----------------------------------------------------------------------------

	private renderList(
		token: Tokens.List,
		depth: number,
		width: number,
		styleContext?: InlineStyleContext,
	): string[] {
		const lines: string[] = [];
		const indent = "    ".repeat(depth);
		const startNumber = typeof token.start === "number" ? token.start : 1;

		for (let i = 0; i < token.items.length; i++) {
			const item = token.items[i];
			const isLastItem = i === token.items.length - 1;
			const bullet = token.ordered
				? this.options.preserveOrderedListMarkers
					? (this.getOrderedListMarker(item) ?? `${startNumber + i}. `)
					: `${startNumber + i}. `
				: this.options.preserveOrderedListMarkers
					? (this.getUnorderedListMarker(item) ??
						`${getGlyphSet().bullet} `)
					: `${getGlyphSet().bullet} `;
			const taskMarker = item.task ? `[${item.checked ? "x" : " "}] ` : "";
			const marker = bullet + taskMarker;
			const firstPrefix = indent + this.theme.listBullet(marker);
			const continuationPrefix = indent + " ".repeat(visibleWidth(marker));
			const itemWidth = Math.max(1, width - visibleWidth(firstPrefix));
			let renderedAnyLine = false;

			for (const itemToken of item.tokens) {
				if (itemToken.type === "list") {
					lines.push(
						...this.renderList(
							itemToken as Tokens.List,
							depth + 1,
							width,
							styleContext,
						),
					);
					renderedAnyLine = true;
					continue;
				}

				const itemLines = this.renderToken(
					itemToken,
					itemWidth,
					undefined,
					styleContext,
				);
				for (const line of itemLines) {
					for (const wrappedLine of wrapTextWithAnsi(line, itemWidth)) {
						const linePrefix = renderedAnyLine
							? continuationPrefix
							: firstPrefix;
						lines.push(linePrefix + wrappedLine);
						renderedAnyLine = true;
					}
				}
			}

			if (!renderedAnyLine) {
				lines.push(firstPrefix);
			}

			if (token.loose && !isLastItem) {
				lines.push("");
			}
		}

		return lines;
	}

	private getLongestWordWidth(text: string, maxWidth?: number): number {
		const words = text.split(/\s+/).filter((word) => word.length > 0);
		let longest = 0;
		for (const word of words) {
			longest = Math.max(longest, visibleWidth(word));
		}
		if (maxWidth === undefined) {
			return longest;
		}
		return Math.min(longest, maxWidth);
	}

	private wrapCellText(
		text: string,
		maxWidth: number,
		stylePrefix = "",
	): string[] {
		const lines = wrapTextWithAnsi(text, Math.max(1, maxWidth));
		return lines.map((line, index) => {
			const styleReset = index < lines.length - 1 ? ANSI_CELL_RESET : "";
			return `${line}${styleReset}${stylePrefix}`;
		});
	}

	private renderTableRow(
		cells: readonly Tokens.TableCell[],
		columnWidths: number[],
		styleContext: InlineStyleContext | undefined,
		styleCell: (text: string) => string,
	): string[] {
		const glyphs = getGlyphSet();
		const cellLines = cells.map((cell, index) => {
			const text = this.renderInlineTokens(cell.tokens || [], styleContext);
			return this.wrapCellText(
				text,
				columnWidths[index],
				styleContext?.stylePrefix,
			);
		});
		const lineCount = Math.max(...cellLines.map((lines) => lines.length));
		const rows: string[] = [];

		for (let lineIndex = 0; lineIndex < lineCount; lineIndex++) {
			const rowParts = cellLines.map((lines, column) => {
				const text = lines[lineIndex] || "";
				return styleCell(padLine(text, columnWidths[column] ?? 0));
			});
			rows.push(
				`${glyphs.vertical} ${rowParts.join(` ${glyphs.vertical} `)} ` +
					`${glyphs.vertical}`,
			);
		}

		return rows;
	}

	private renderTable(
		token: Tokens.Table,
		availableWidth: number,
		nextTokenType?: string,
		styleContext?: InlineStyleContext,
	): string[] {
		const lines: string[] = [];
		const numCols = token.header.length;

		if (numCols === 0) {
			return lines;
		}

		const borderOverhead = 3 * numCols + 1;
		const availableForCells = availableWidth - borderOverhead;
		if (availableForCells < numCols) {
			const fallbackLines = token.raw
				? wrapTextWithAnsi(token.raw, availableWidth)
				: [];
			if (nextTokenType && nextTokenType !== "space") {
				fallbackLines.push("");
			}
			return fallbackLines;
		}

		const naturalWidths: number[] = [];
		const minWordWidths: number[] = [];
		for (let i = 0; i < numCols; i++) {
			const headerText = this.renderInlineTokens(
				token.header[i].tokens || [],
				styleContext,
			);
			naturalWidths[i] = visibleWidth(headerText);
			minWordWidths[i] = Math.max(
				1,
				this.getLongestWordWidth(headerText, MAX_WORD_WIDTH),
			);
		}
		for (const row of token.rows) {
			for (let i = 0; i < row.length; i++) {
				const cellText = this.renderInlineTokens(
					row[i].tokens || [],
					styleContext,
				);
				naturalWidths[i] = Math.max(
					naturalWidths[i] || 0,
					visibleWidth(cellText),
				);
				minWordWidths[i] = Math.max(
					minWordWidths[i] || 1,
					this.getLongestWordWidth(cellText, MAX_WORD_WIDTH),
				);
			}
		}

		let minColumnWidths = minWordWidths;
		let minCellsWidth = minColumnWidths.reduce((a, b) => a + b, 0);

		if (minCellsWidth > availableForCells) {
			minColumnWidths = new Array(numCols).fill(1);
			const remaining = availableForCells - numCols;

			if (remaining > 0) {
				const totalWeight = minWordWidths.reduce(
					(total, width) => total + Math.max(0, width - 1),
					0,
				);
				const growth = minWordWidths.map((width) => {
					const weight = Math.max(0, width - 1);
					return totalWeight > 0
						? Math.floor((weight / totalWeight) * remaining)
						: 0;
				});

				for (let i = 0; i < numCols; i++) {
					minColumnWidths[i] += growth[i] ?? 0;
				}

				const allocated = growth.reduce((total, width) => total + width, 0);
				let leftover = remaining - allocated;
				for (let i = 0; leftover > 0 && i < numCols; i++) {
					minColumnWidths[i]++;
					leftover--;
				}
			}

			minCellsWidth = minColumnWidths.reduce((a, b) => a + b, 0);
		}

		const totalNaturalWidth =
			naturalWidths.reduce((a, b) => a + b, 0) + borderOverhead;
		let columnWidths: number[];

		if (totalNaturalWidth <= availableWidth) {
			columnWidths = naturalWidths.map((width, index) =>
				Math.max(width, minColumnWidths[index]),
			);
		} else {
			const totalGrowPotential = naturalWidths.reduce(
				(total, width, index) => {
					return total + Math.max(0, width - minColumnWidths[index]);
				},
				0,
			);
			const extraWidth = Math.max(0, availableForCells - minCellsWidth);
			columnWidths = minColumnWidths.map((minWidth, index) => {
				const naturalWidth = naturalWidths[index];
				const minWidthDelta = Math.max(0, naturalWidth - minWidth);
				let grow = 0;
				if (totalGrowPotential > 0) {
					grow = Math.floor(
						(minWidthDelta / totalGrowPotential) * extraWidth,
					);
				}
				return minWidth + grow;
			});

			const allocated = columnWidths.reduce((a, b) => a + b, 0);
			let remaining = availableForCells - allocated;
			while (remaining > 0) {
				let grew = false;
				for (let i = 0; i < numCols && remaining > 0; i++) {
					if (columnWidths[i] < naturalWidths[i]) {
						columnWidths[i]++;
						remaining--;
						grew = true;
					}
				}
				if (!grew) {
					break;
				}
			}
		}

		const glyphs = getGlyphSet();
		const cells = columnWidths.map((w) => glyphs.horizontal.repeat(w));
		const borderRule = (left: string, cross: string, right: string) => {
			const mid = `${glyphs.horizontal}${cross}${glyphs.horizontal}`;
			return `${left}${glyphs.horizontal}${cells.join(mid)}${glyphs.horizontal}${right}`;
		};

		lines.push(borderRule(glyphs.topLeft, glyphs.teeDown, glyphs.topRight));
		lines.push(
			...this.renderTableRow(
				token.header,
				columnWidths,
				styleContext,
				(text) => this.theme.bold(text),
			),
		);

		const separatorLine = borderRule(
			glyphs.teeRight,
			glyphs.cross,
			glyphs.teeLeft,
		);
		lines.push(separatorLine);

		for (let rowIndex = 0; rowIndex < token.rows.length; rowIndex++) {
			lines.push(
				...this.renderTableRow(
					token.rows[rowIndex],
					columnWidths,
					styleContext,
					(text) => text,
				),
			);

			if (rowIndex < token.rows.length - 1) {
				lines.push(separatorLine);
			}
		}

		lines.push(
			borderRule(glyphs.bottomLeft, glyphs.teeUp, glyphs.bottomRight),
		);

		if (nextTokenType && nextTokenType !== "space") {
			lines.push("");
		}
		return lines;
	}
}
