// GREP ------------------------------------------------------------------------

import type { Theme } from "../../../term/theme/theme.ts";
import { formatPathRelativeToCwdOrAbsolute } from "../../../utils/paths.ts";
import type {
	CallRenderers,
	ToolRenderResultOptions,
} from "../../ext/types.ts";
import type { GrepToolDetails } from "../grep.ts";
import { invalidArgText, str } from "../render-utils.ts";
import {
	byteLimitLabel,
	formatToolResult,
	textComponent,
	warningText,
} from "./format.ts";

const GREP_PREVIEW_LINES = 15;

// grep args

type GrepArgs =
	| { pattern: string; path?: string; glob?: string; limit?: number }
	| undefined;

// grep result

type GrepResult = {
	content: Array<{
		type: string;
		text?: string;
		data?: string;
		mimeType?: string;
	}>;
	details?: GrepToolDetails;
};

// HELPERS ---------------------------------------------------------------------

function formatGrepCall(args: GrepArgs, theme: Theme, cwd: string): string {
	const pattern = str(args?.pattern);
	const rawPath = str(args?.path);
	const path = rawPath ? formatPathRelativeToCwdOrAbsolute(rawPath, cwd) : ".";
	const glob = str(args?.glob);
	const limit = args?.limit;
	const parts = [theme.fg("toolTitle", "grep")];

	if (pattern) parts.push(theme.fg("accent", `/${pattern}/`));
	else if (pattern === null) parts.push(invalidArgText(theme));

	if (rawPath && path !== ".") parts.push(theme.fg("dim", path));

	if (glob) parts.push(theme.fg("dim", glob));

	if (limit !== undefined) parts.push(theme.fg("dim", `limit ${limit}`));

	return parts.join(" ");
}

// format warning

function formatWarning(result: GrepResult, theme: Theme): string | undefined {
	const matchLimit = result.details?.matchLimitReached;
	const sizeLimit = byteLimitLabel(result.details?.truncation);
	const warnings: string[] = [];

	if (matchLimit) warnings.push(`${matchLimit} matches limit`);

	if (sizeLimit) warnings.push(sizeLimit);

	return warningText(theme, warnings);
}

// grep result

function formatGrepResult(
	result: GrepResult,
	options: ToolRenderResultOptions,
	theme: Theme,
	showImages: boolean,
	isError: boolean,
): string {
	return formatToolResult(
		result,
		formatWarning(result, theme),
		options,
		theme,
		showImages,
		isError,
		GREP_PREVIEW_LINES,
	);
}

export const grepRenderers: CallRenderers = {
	renderCall(args, theme, context) {
		const text = textComponent(context);
		text.setText(formatGrepCall(args as GrepArgs, theme, context.cwd));

		return text;
	},

	renderResult(result, options, theme, context) {
		const text = textComponent(context);
		text.setText(
			formatGrepResult(
				result as GrepResult,
				options,
				theme,
				context.showImages,
				context.isError,
			),
		);

		return text;
	},
};
