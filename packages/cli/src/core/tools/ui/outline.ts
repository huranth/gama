// OUTLINE ---------------------------------------------------------------------

import type { Theme } from "../../../term/theme/theme.ts";
import type {
	CallRenderers,
	ToolRenderResultOptions,
} from "../../ext/types.ts";
import type { OutlineToolDetails } from "../outline.ts";
import { renderToolPath, str } from "../render-utils.ts";
import { formatToolResult, textComponent, warningText } from "./format.ts";

const OUTLINE_PREVIEW_LINES = 20;

// outline args

type OutlineArgs = { path?: string; limit?: number } | undefined;

// outline result

type OutlineResult = {
	content: Array<{
		type: string;
		text?: string;
		data?: string;
		mimeType?: string;
	}>;
	details?: OutlineToolDetails;
};

// outline call

function formatOutlineCall(
	args: OutlineArgs,
	theme: Theme,
	cwd: string,
): string {
	const pathDisplay = renderToolPath(str(args?.path), theme, cwd);
	let text = `${theme.fg("toolTitle", "outline")} ${pathDisplay}`;

	if (args?.limit !== undefined)
		text += ` ${theme.fg("dim", `limit ${args.limit}`)}`;

	return text;
}

// outline result

function formatOutlineResult(
	result: OutlineResult,
	options: ToolRenderResultOptions,
	theme: Theme,
	showImages: boolean,
	isError: boolean,
): string {
	const warning = result.details?.truncated
		? warningText(theme, ["entry limit"])
		: undefined;

	return formatToolResult(
		result,
		warning,
		options,
		theme,
		showImages,
		isError,
		OUTLINE_PREVIEW_LINES,
	);
}

export const outlineRenderers: CallRenderers = {
	renderCall(args, theme, context) {
		const text = textComponent(context);
		text.setText(formatOutlineCall(args as OutlineArgs, theme, context.cwd));

		return text;
	},

	renderResult(result, options, theme, context) {
		const text = textComponent(context);
		text.setText(
			formatOutlineResult(
				result as OutlineResult,
				options,
				theme,
				context.showImages,
				context.isError,
			),
		);

		return text;
	},
};
