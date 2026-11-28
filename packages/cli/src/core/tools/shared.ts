// SHARED TOOL HELPERS ---------------------------------------------------------

// limits

export const DEFAULT_LIMIT = Number.POSITIVE_INFINITY;

export const MIN_LIMIT = 1;

export const LIMIT_FACTOR = 2;

// platform pattern

export function normalizePattern(pattern: string): string {
	return process.platform === "win32"
		? pattern.replaceAll("\\", "/")
		: pattern;
}

// finalize result

export function finalizeToolResult<TDetails extends object>(
	text: string,
	notices: readonly string[],
	details: TDetails,
) {
	let output = text;

	if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;

	return {
		content: [{ type: "text" as const, text: output }],
		details: Object.keys(details).length > 0 ? details : undefined,
	};
}

// normalize limit

export function normalizeLimit(
	limit: number | undefined,
	fallback: number,
	min: number,
	max = Number.POSITIVE_INFINITY,
): number {
	if (limit === undefined || !Number.isFinite(limit)) return fallback;

	return Math.max(min, Math.min(max, Math.floor(limit)));
}
