// PATCH -----------------------------------------------------------------------

import * as Diff from "diff";

// DEFAULT CONTEXT -------------------------------------------------------------

export const DEFAULT_PATCH_CONTEXT = 4;

// UNIFIED PATCH ---------------------------------------------------------------

export function generateUnifiedPatch(
	path: string,
	oldContent: string,
	newContent: string,
	contextLines = DEFAULT_PATCH_CONTEXT,
): string {
	return Diff.createTwoFilesPatch(
		path,
		path,
		oldContent,
		newContent,
		undefined,
		undefined,
		{
			context: contextLines,
			headerOptions: Diff.FILE_HEADERS_ONLY,
		},
	);
}
