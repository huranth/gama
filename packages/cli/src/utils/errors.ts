// ERRORS ----------------------------------------------------------------------

// message

export function errorMessage(error: unknown, fallback?: string): string {
	if (error instanceof Error) return error.message;

	return fallback ?? String(error);
}

// error code

export function errorCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	if (!("code" in error) || typeof error.code !== "string") return undefined;

	return error.code;
}
