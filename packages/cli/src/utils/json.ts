// JSON ------------------------------------------------------------------------

import { isRecord } from "@huranth/gama-ai/utils/record";

export { isRecord };

const stringOrComment = /"(?:\\.|[^"\\])*"|\/\/[^\n]*/g;

const stringOrTrailingComma = /"(?:\\.|[^"\\])*"|,(\s*[}\]])/g;

// as record

export function asRecord(value: unknown): Record<string, unknown> | undefined {
	return isRecord(value) ? value : undefined;
}

// json comments

export function stripJsonComments(input: string): string {
	const withoutComments = input.replace(stringOrComment, (match) =>
		match[0] === '"' ? match : "",
	);

	return withoutComments.replace(
		stringOrTrailingComma,
		(match, tail: string | undefined) =>
			tail ?? (match[0] === '"' ? match : ""),
	);
}
