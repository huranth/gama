// READ ------------------------------------------------------------------------

import {
	basename,
	dirname,
	isAbsolute,
	relative,
	resolve as resolvePath,
	sep,
} from "node:path";
import type { ImageContent, TextContent } from "@huranth/gama-ai";
import { Text } from "@huranth/gama-tui";
import { getReadmePath } from "../../../config.ts";
import {
	getLanguageFromPath,
	highlightCode,
	type Theme,
} from "../../../term/theme/theme.ts";
import {
	formatPathRelativeToCwdOrAbsolute,
	toPosixPath,
} from "../../../utils/paths.ts";
import type {
	CallRenderers,
	ToolRenderResultOptions,
} from "../../ext/types.ts";
import { resolveToCwd } from "../path-utils.ts";
import type { ReadToolDetails } from "../read.ts";
import {
	getTextOutput,
	renderToolPath,
	replaceTabs,
	str,
} from "../render-utils.ts";
import { DEFAULT_MAX_LINES } from "../truncate.ts";
import {
	byteLimitLabel,
	previewBody,
	trimTrailingEmptyLines,
} from "./format.ts";

// TYPES -----------------------------------------------------------------------

interface CompactReadClassification {
	kind: "docs" | "resource" | "skill";
	label: string;
}

// args

type ReadRenderArgs = {
	path?: string;
	file_path?: string;
	offset?: number;
	limit?: number;
};

// CONSTANTS -------------------------------------------------------------------

const RESOURCE_FILE_NAMES = new Set([
	"agents.override.md",
	"agents.md",
	"claude.md",
]);

const READ_PREVIEW_MAX_LINES = 10;

// HELPERS ---------------------------------------------------------------------

function isInsideRoot(relativePath: string): boolean {
	if (relativePath === "" || relativePath === "..") return false;
	if (relativePath.startsWith(`..${sep}`)) return false;

	return !isAbsolute(relativePath);
}

// line range

function formatReadLineRange(
	args: ReadRenderArgs | undefined,
	theme: Theme,
): string {
	const offset = args?.offset;
	const limit = args?.limit;
	if (offset == null && limit == null) return "";

	const startLine = offset ?? 1;
	let range = `:${startLine}`;
	if (limit != null && limit > 0) range += `-${startLine + limit - 1}`;

	return theme.fg("muted", range);
}

// style line

function styleLine(
	line: string,
	lang: string | undefined,
	theme: Theme,
	isError: boolean,
): string {
	if (lang) return line;

	return theme.fg(isError ? "error" : "toolOutput", replaceTabs(line));
}

// call

function formatReadCall(
	args: ReadRenderArgs | undefined,
	theme: Theme,
	cwd: string,
): string {
	const pathDisplay = renderToolPath(
		str(args?.file_path ?? args?.path),
		theme,
		cwd,
	);
	const range = formatReadLineRange(args, theme);

	return `${theme.fg("toolTitle", "read")} ${pathDisplay}${range}`;
}

// CLASSIFY --------------------------------------------------------------------

function getGamaDocsClassification(
	absolutePath: string,
): CompactReadClassification | undefined {
	const packageRoot = dirname(getReadmePath());
	const relativePath = relative(
		resolvePath(packageRoot),
		resolvePath(absolutePath),
	);
	if (!isInsideRoot(relativePath)) return undefined;

	const label = toPosixPath(relativePath);
	if (
		label === "README.md" ||
		label.startsWith("docs/") ||
		label.startsWith("examples/")
	) {
		return { kind: "docs", label };
	}

	return undefined;
}

// compact classification

function getCompactReadClassification(
	args: ReadRenderArgs | undefined,
	cwd: string,
): CompactReadClassification | undefined {
	const rawPath = str(args?.file_path ?? args?.path);
	if (!rawPath) return undefined;

	const absolutePath = resolveToCwd(rawPath, cwd);
	const fileName = basename(absolutePath);
	if (fileName === "SKILL.md") {
		return {
			kind: "skill",
			label: basename(dirname(absolutePath)) || fileName,
		};
	}

	const docsClassification = getGamaDocsClassification(absolutePath);
	if (docsClassification) return docsClassification;

	if (RESOURCE_FILE_NAMES.has(fileName.toLowerCase())) {
		return {
			kind: "resource",
			label: formatPathRelativeToCwdOrAbsolute(absolutePath, cwd),
		};
	}

	return undefined;
}

// FORMAT ----------------------------------------------------------------------

function formatCompactReadCall(
	classification: CompactReadClassification,
	args: ReadRenderArgs | undefined,
	theme: Theme,
): string {
	const range = formatReadLineRange(args, theme);
	if (classification.kind === "skill") {
		const tag = `${theme.fg("muted", theme.bold("[skill]"))} `;

		return tag + theme.fg("customMessageText", classification.label) + range;
	}

	const title = theme.fg("toolTitle", `read ${classification.kind}`);
	const label = theme.fg("accent", classification.label);

	return `${title} ${label}${range}`;
}

// body

function formatReadBody(
	output: string,
	lang: string | undefined,
	options: ToolRenderResultOptions,
	theme: Theme,
	isError: boolean,
): string {
	const rendered = lang
		? highlightCode(replaceTabs(output), lang)
		: output.split("\n");
	const lines = trimTrailingEmptyLines(rendered);
	const styled = lines.map((line) => styleLine(line, lang, theme, isError));

	return previewBody(styled, options, theme, READ_PREVIEW_MAX_LINES);
}

// truncation

function formatReadTruncation(
	truncation: ReadToolDetails["truncation"],
	theme: Theme,
): string | undefined {
	if (!truncation?.truncated) return undefined;

	if (truncation.firstLineExceedsLimit) {
		const limit = byteLimitLabel(truncation);
		return theme.fg("muted", `First line exceeds ${limit}`);
	}

	if (truncation.truncatedBy === "lines") {
		const lineLimit = truncation.maxLines ?? DEFAULT_MAX_LINES;
		const counts = `${truncation.outputLines} of ${truncation.totalLines}`;
		return theme.fg(
			"muted",
			`Truncated: showing ${counts} lines (${lineLimit} line limit)`,
		);
	}

	const limit = byteLimitLabel(truncation);
	const shown = `${truncation.outputLines} lines shown`;

	return theme.fg("muted", `Truncated: ${shown} (${limit})`);
}

// RENDERERS -------------------------------------------------------------------

function formatReadResult(
	args: ReadRenderArgs | undefined,
	result: {
		content: (TextContent | ImageContent)[];
		details?: ReadToolDetails;
	},
	options: ToolRenderResultOptions,
	theme: Theme,
	showImages: boolean,
	isError: boolean,
): string {
	if (!options.expanded && !isError) return "";

	const rawPath = str(args?.file_path ?? args?.path);
	const output = getTextOutput(result, showImages);
	const lang = !isError && rawPath ? getLanguageFromPath(rawPath) : undefined;
	const body = formatReadBody(output, lang, options, theme, isError);
	const truncation = formatReadTruncation(result.details?.truncation, theme);
	const parts = [`\n\n${body}`];

	if (truncation) parts.push(`\n${truncation}`);

	return parts.join("");
}

// RENDERING -------------------------------------------------------------------

export const readRenderers: CallRenderers<any, ReadToolDetails | undefined> = {
	renderCall(rawArgs, theme, context) {
		const args = rawArgs as ReadRenderArgs | undefined;
		const text =
			(context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
		const classification = !context.expanded
			? getCompactReadClassification(args, context.cwd)
			: undefined;
		text.setText(
			classification
				? formatCompactReadCall(classification, args, theme)
				: formatReadCall(args, theme, context.cwd),
		);
		return text;
	},
	renderResult(result, options, theme, context) {
		const text =
			(context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
		text.setText(
			formatReadResult(
				context.args as ReadRenderArgs | undefined,
				result,
				options,
				theme,
				context.showImages,
				context.isError,
			),
		);
		return text;
	},
};
