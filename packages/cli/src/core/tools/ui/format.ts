// FORMAT ----------------------------------------------------------------------

import { Text } from "@huranth/gama-tui";
import type { Theme } from "../../../term/theme/theme.ts";
import type { ToolRenderResultOptions } from "../../ext/types.ts";
import { getTextOutput, toolMoreLines } from "../render-utils.ts";
import { DEFAULT_MAX_BYTES, formatSize } from "../truncate.ts";

// truncation like

type TruncationLike = { truncated?: boolean; maxBytes?: number } | undefined;

// HELPERS ---------------------------------------------------------------------

// text component

export function textComponent(context: { lastComponent?: unknown }): Text {
	return (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
}

function styleLine(line: string, theme: Theme, isError: boolean): string {
	return theme.fg(isError ? "error" : "toolOutput", line);
}

// result text

export function textOf(result: {
	content: Array<{ type: string; text?: string }>;
}): string {
	return result.content
		.filter((block) => block.type === "text")
		.map((block) => block.text || "")
		.join("\n");
}

// empty lines

export function trimTrailingEmptyLines(lines: string[]): string[] {
	let end = lines.length;
	while (end > 0 && lines[end - 1] === "") end--;

	return lines.slice(0, end);
}

// preview body

export function previewBody(
	lines: string[],
	options: ToolRenderResultOptions,
	theme: Theme,
	maxLines: number,
): string {
	const count = options.expanded ? lines.length : maxLines;
	const shown = lines.slice(0, count);
	const remaining = lines.length - count;
	const body = shown.join("\n");

	if (remaining <= 0) return body;

	return `${body}\n${toolMoreLines(theme, remaining, lines.length)}`;
}

// limit label

export function byteLimitLabel(truncation: TruncationLike): string | undefined {
	if (!truncation?.truncated) return undefined;

	const maxBytes = truncation.maxBytes ?? DEFAULT_MAX_BYTES;

	return `${formatSize(maxBytes)} limit`;
}

// limit warning

export function limitWarning(
	theme: Theme,
	limit: number | undefined,
	noun: "results" | "entries",
	truncation: TruncationLike,
): string | undefined {
	const warnings: string[] = [];

	if (limit) warnings.push(`${limit} ${noun} limit`);

	const size = byteLimitLabel(truncation);
	if (size) warnings.push(size);

	return warningText(theme, warnings);
}

// warning text

export function warningText(
	theme: Theme,
	warnings: string[],
): string | undefined {
	if (warnings.length === 0) return undefined;

	return theme.fg("muted", `Truncated: ${warnings.join(", ")}`);
}

// limited result

export function formatLimitedResult(
	result: {
		content: Array<{ type: string; text?: string }>;
		details?: { truncation?: TruncationLike };
	},
	limit: number | undefined,
	noun: "results" | "entries",
	options: ToolRenderResultOptions,
	theme: Theme,
	showImages: boolean,
	isError: boolean,
	maxLines: number,
): string {
	return formatToolResult(
		result,
		limitWarning(theme, limit, noun, result.details?.truncation),
		options,
		theme,
		showImages,
		isError,
		maxLines,
	);
}

// limited renderer

export function limitedRenderer<
	TResult extends {
		content: Array<{ type: string; text?: string }>;
		details?: { truncation?: TruncationLike };
	},
>(
	limitOf: (result: TResult) => number | undefined,
	noun: "results" | "entries",
	maxLines: number,
) {
	return (
		result: unknown,
		options: ToolRenderResultOptions,
		theme: Theme,
		context: {
			showImages: boolean;
			isError: boolean;
			lastComponent?: unknown;
		},
	): Text => {
		const value = result as TResult;
		const text = textComponent(context);
		text.setText(
			formatLimitedResult(
				value,
				limitOf(value),
				noun,
				options,
				theme,
				context.showImages,
				context.isError,
				maxLines,
			),
		);

		return text;
	};
}

// result block

export function formatResultBlock(
	output: string,
	warning: string | undefined,
	options: ToolRenderResultOptions,
	theme: Theme,
	isError: boolean,
	maxLines: number,
): string {
	const parts: string[] = [];

	if (output) {
		const lines = output
			.split("\n")
			.map((line) => styleLine(line, theme, isError));
		parts.push(`\n\n${previewBody(lines, options, theme, maxLines)}`);
	}

	if (warning) parts.push(`\n${warning}`);

	return parts.join("");
}

// tool result

export function formatToolResult(
	result: { content: Array<{ type: string; text?: string }> },
	warning: string | undefined,
	options: ToolRenderResultOptions,
	theme: Theme,
	showImages: boolean,
	isError: boolean,
	maxLines: number,
): string {
	const output = getTextOutput(result, showImages).trim();

	return formatResultBlock(output, warning, options, theme, isError, maxLines);
}
