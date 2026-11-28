// MERMAID ---------------------------------------------------------------------

import { Marked, type Token } from "@huranth/gama-tui";
import { type MermaidArt, render, type Span } from "grok-mermaid";
import type { MarkdownTransformer } from "../../core/ext/types.ts";
import type { MermaidRenderingMode } from "../../core/settings.ts";
import type { Theme } from "../theme/theme.ts";

// transformer options

interface MermaidTransformerOptions {
	getMode: () => MermaidRenderingMode;
	theme?: Theme;
}

// mermaid token

type MermaidToken = Token & { type: "code"; text: string; lang?: string };

// STATE -----------------------------------------------------------------------

const markdownParser = new Marked();

// is mermaid

function isMermaid(token: Token): token is MermaidToken {
	if (token.type !== "code") return false;

	const language = token.lang?.trim().split(/\s+/, 1)[0]?.toLowerCase();
	return language === "mermaid";
}

// code span

function codeSpan(line: string): string {
	const content = line || "\u00a0";
	const longestBacktickRun = Math.max(
		0,
		...Array.from(content.matchAll(/`+/g), (match) => match[0].length),
	);
	const fence = "`".repeat(longestBacktickRun + 1);
	const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
	return `${fence}${padding}${content}${padding}${fence}`;
}

// style span

function styleSpan(span: Span, theme: Theme): string {
	switch (span.cls) {
		case "border":
			return theme.fg("borderMuted", span.text);
		case "text":
			return theme.fg("text", span.text);
		case "edge":
			return theme.fg("accent", span.text);
		case "edgeLabel":
			return theme.fg("muted", span.text);
		case "title":
			return theme.fg("accent", theme.bold(span.text));
		case "none":
			return span.text;
	}
}

// themed lines

function themedLines(art: MermaidArt, theme: Theme): string[] {
	return art.styled.map((row) =>
		row.map((span) => styleSpan(span, theme)).join(""),
	);
}

// markdown transformer

export function createMermaidMarkdownTransformer(
	options: MermaidTransformerOptions,
): MarkdownTransformer {
	return (markdown, context) => {
		const mode = options.getMode();
		if (
			mode === "off" ||
			context.messageType === "assistant-thinking" ||
			(context.isStreaming && mode !== "streaming")
		) {
			return markdown;
		}

		return markdownParser
			.lexer(markdown)
			.map((token) => {
				if (!isMermaid(token)) return token.raw;

				const art = render(token.text);
				if (!art || art.width > context.availableWidth) return token.raw;

				if (!context.isStreaming && art.warnings.length > 0) {
					const suffix =
						art.warnings.length > 1
							? ` (+${art.warnings.length - 1} more)`
							: "";
					const warning = `Mermaid failed: ${art.warnings[0]}${suffix}`;
					const styledWarning = options.theme
						? options.theme.fg("warning", warning)
						: warning;
					return `${token.raw}\n${codeSpan(styledWarning)}  \n`;
				}

				const lines = options.theme
					? themedLines(art, options.theme)
					: art.plain;
				return `${lines.map(codeSpan).join("  \n")}\n`;
			})
			.join("");
	};
}
