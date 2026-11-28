// MODELS ERROR ----------------------------------------------------------------

import { formatThrownValue } from "./diagnostics.ts";

// error code

export type ModelsErrorCode =
	| "model_source"
	| "model_validation"
	| "provider"
	| "stream"
	| "auth"
	| "oauth";

// cause detail

function withCauseDetail(message: string, cause: unknown): string {
	if (cause === undefined || cause === null) return message;
	const detail = formatThrownValue(cause).trim();
	if (!detail || message.includes(detail)) return message;
	return `${message}: ${detail}`;
}

// models error

export class ModelsError extends Error {
	readonly code: ModelsErrorCode;

	constructor(
		code: ModelsErrorCode,
		message: string,
		options?: { cause?: unknown },
	) {
		super(withCauseDetail(message, options?.cause), options);
		this.name = "ModelsError";
		this.code = code;
	}
}
