// FIND ------------------------------------------------------------------------

import type { Theme } from "../../../term/theme/theme.ts";
import { formatPathRelativeToCwdOrAbsolute } from "../../../utils/paths.ts";
import type { CallRenderers } from "../../ext/types.ts";
import type { FindToolDetails } from "../find.ts";
import { invalidArgText, str } from "../render-utils.ts";
import { limitedRenderer, textComponent } from "./format.ts";

const FIND_PREVIEW_LINES = 20;

// find args

type FindArgs = { pattern: string; path?: string; limit?: number } | undefined;

// find result

type FindResult = {
	content: Array<{
		type: string;
		text?: string;
		data?: string;
		mimeType?: string;
	}>;
	details?: FindToolDetails;
};

// HELPERS ---------------------------------------------------------------------

function resolveDisplayPath(
	rawPath: string | null,
	cwd: string,
): string | null {
	if (rawPath === null) return null;
	if (!rawPath) return ".";

	return formatPathRelativeToCwdOrAbsolute(rawPath, cwd);
}

// find call

function formatFindCall(args: FindArgs, theme: Theme, cwd: string): string {
	const pattern = str(args?.pattern);
	const path = resolveDisplayPath(str(args?.path), cwd);
	const limit = args?.limit;
	const parts = [theme.fg("toolTitle", "find")];

	if (pattern) parts.push(theme.fg("accent", pattern));
	else if (pattern === null) parts.push(invalidArgText(theme));

	if (path !== null && path !== ".") parts.push(theme.fg("dim", path));

	if (limit !== undefined) parts.push(theme.fg("dim", `limit ${limit}`));

	return parts.join(" ");
}

export const findRenderers: CallRenderers = {
	renderCall(args, theme, context) {
		const text = textComponent(context);
		text.setText(formatFindCall(args as FindArgs, theme, context.cwd));

		return text;
	},

	renderResult: limitedRenderer<FindResult>(
		(result) => result.details?.resultLimitReached,
		"results",
		FIND_PREVIEW_LINES,
	),
};
