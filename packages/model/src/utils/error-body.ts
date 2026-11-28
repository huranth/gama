// ERROR BODY ------------------------------------------------------------------

// TYPES -----------------------------------------------------------------------

export interface NormalizedProviderError {
	status?: number;
	body?: string;
	message: string;
	messageCarriesBody: boolean;
}

// error shape

type SdkErrorShape = Error & {
	statusCode?: unknown;
	status?: unknown;
	body?: unknown;
	error?: unknown;
	$metadata?: { httpStatusCode?: unknown };
	$response?: { statusCode?: unknown; body?: unknown };
};

// FORMAT ----------------------------------------------------------------------

export const MAX_PROVIDER_ERROR_BODY_CHARS = 4000;

export const MISSING_RESPONSE_BODY = "Missing response body";

export const UNKNOWN_ERROR = "Unknown error";

export const NO_STOP_REASON = "No stop reason";

export const NO_FINISH_REASON = "No finish reason";

// missing key

export function missingApiKeyError(provider: string): Error {
	return new Error(`No API key: ${provider}`);
}

// api key

export function requireApiKey(
	provider: string,
	apiKey: string | undefined,
): string {
	if (!apiKey) throw missingApiKeyError(provider);

	return apiKey;
}

// API -------------------------------------------------------------------------

export function normalizeProviderError(
	error: unknown,
): NormalizedProviderError {
	if (!(error instanceof Error)) {
		return { message: safeJsonStringify(error), messageCarriesBody: false };
	}

	const sdkError = error as SdkErrorShape;
	const status = extractStatus(sdkError);
	const body = extractBody(sdkError);
	const messageCarriesBody =
		body === undefined || error.message.includes(body);

	return { status, body, message: error.message, messageCarriesBody };
}

// http error

export type HttpProviderError = Error & {
	status?: number;
	headers?: Headers;
	body?: string;
};

// http error

export function httpError(response: Response, body: string): HttpProviderError {
	const error = new Error(
		`HTTP error: ${response.status}`,
	) as HttpProviderError;

	error.status = response.status;
	error.headers = response.headers;
	error.body = body;

	return error;
}

// timeout error

export function timeoutError(timeoutMs: number): HttpProviderError {
	const error = new Error(
		`Request timed out: ${timeoutMs}ms`,
	) as HttpProviderError;

	error.name = "TimeoutError";
	error.status = undefined;
	error.headers = undefined;
	error.body = "";

	return error;
}

// provider error

export function formatProviderError(
	norm: NormalizedProviderError,
	prefix?: string,
): string {
	const { status, body, message, messageCarriesBody } = norm;
	const hasStatus = status !== undefined;
	const hasBody = body !== undefined;

	if (messageCarriesBody || !hasStatus || !hasBody) {
		if (prefix !== undefined && hasStatus) {
			return `${prefix} (${status}): ${message}`;
		}

		return message;
	}

	if (prefix !== undefined) {
		return `${prefix} (${status}): ${body}`;
	}

	return `${status}: ${body}`;
}

// error text

export function truncateErrorText(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;

	const end = avoidLoneSurrogate(text, maxChars);

	return `${text.slice(0, end)}... [truncated ${text.length - end} chars]`;
}

// json stringify

export function safeJsonStringify(value: unknown): string {
	try {
		const serialized = JSON.stringify(value);

		return serialized === undefined ? String(value) : serialized;
	} catch {
		return String(value);
	}
}

// HELPERS ---------------------------------------------------------------------

export function avoidLoneSurrogate(text: string, maxChars: number): number {
	const lastCode = text.charCodeAt(maxChars - 1);

	return lastCode >= 0xd800 && lastCode <= 0xdbff ? maxChars - 1 : maxChars;
}

// extract status

function extractStatus(error: SdkErrorShape): number | undefined {
	if (typeof error.statusCode === "number") return error.statusCode;
	if (typeof error.status === "number") return error.status;

	const metadataStatus = error.$metadata?.httpStatusCode;
	if (typeof metadataStatus === "number") return metadataStatus;

	const responseStatus = error.$response?.statusCode;
	if (typeof responseStatus === "number") return responseStatus;

	return undefined;
}

// extract body

function extractBody(error: SdkErrorShape): string | undefined {
	const bodyText = pickBodyText(error);
	if (bodyText === undefined) return undefined;

	const trimmed = bodyText.trim();
	if (trimmed.length === 0) return undefined;

	return truncateErrorText(trimmed, MAX_PROVIDER_ERROR_BODY_CHARS);
}

// body text

function pickBodyText(error: SdkErrorShape): string | undefined {
	if (typeof error.body === "string") return error.body;
	if (isPlainNonEmptyObject(error.error))
		return safeJsonStringify(error.error);

	const responseBody = error.$response?.body;
	if (typeof responseBody === "string") return responseBody;
	if (isReadableStreamLike(responseBody)) return undefined;
	if (isPlainNonEmptyObject(responseBody))
		return safeJsonStringify(responseBody);

	return undefined;
}

// stream like

function isReadableStreamLike(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;

	return "pipe" in value && typeof value.pipe === "function";
}

// empty object

function isPlainNonEmptyObject(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;

	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;

	return Object.keys(value).length > 0;
}
