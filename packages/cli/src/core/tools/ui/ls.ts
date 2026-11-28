// LS --------------------------------------------------------------------------

import type { Theme } from "../../../term/theme/theme.ts";
import type { CallRenderers } from "../../ext/types.ts";
import type { LsToolDetails } from "../ls.ts";
import { renderToolPath, str } from "../render-utils.ts";
import { limitedRenderer, textComponent } from "./format.ts";

const LS_PREVIEW_LINES = 20;

// ls args

type LsArgs = { path?: string; limit?: number } | undefined;

// ls result

type LsResult = {
	content: Array<{
		type: string;
		text?: string;
		data?: string;
		mimeType?: string;
	}>;
	details?: LsToolDetails;
};

// ls call

function formatLsCall(args: LsArgs, theme: Theme, cwd: string): string {
	const limit = args?.limit;
	const pathDisplay = renderToolPath(str(args?.path), theme, cwd, {
		emptyFallback: ".",
	});
	let text = `${theme.fg("toolTitle", "ls")} ${pathDisplay}`;

	if (limit !== undefined) text += ` ${theme.fg("dim", `limit ${limit}`)}`;

	return text;
}

export const lsRenderers: CallRenderers = {
	renderCall(args, theme, context) {
		const text = textComponent(context);
		text.setText(formatLsCall(args as LsArgs, theme, context.cwd));

		return text;
	},

	renderResult: limitedRenderer<LsResult>(
		(result) => result.details?.entryLimitReached,
		"entries",
		LS_PREVIEW_LINES,
	),
};
