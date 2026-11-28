// PROVIDER RETRY --------------------------------------------------------------

import { normalizeProviderError } from "./error-body.ts";
import {
	isRetryableProviderErrorText,
	normalizeMaxAttempts,
	sleep,
} from "./retry.ts";

// TYPES -----------------------------------------------------------------------

interface ProviderRetryOptions {
	maxRetries?: number;
	maxRetryDelayMs?: number;
	signal?: AbortSignal;
}

// provider error

interface ProviderError extends Error {
	status: number | undefined;
	headers: Headers | undefined;
}

// CONSTANTS -------------------------------------------------------------------

export const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;

// INTERNAL --------------------------------------------------------------------

// abort error

function createAbortError(): Error {
	const error = new Error("Request aborted");
	error.name = "AbortError";

	return error;
}

// provider error

function isProviderError(error: unknown): error is ProviderError {
	if (
		!(error instanceof Error) ||
		!("status" in error) ||
		!("headers" in error)
	) {
		return false;
	}

	const hasValidStatus =
		error.status === undefined || typeof error.status === "number";
	const hasValidHeaders =
		error.headers === undefined || error.headers instanceof Headers;

	return hasValidStatus && hasValidHeaders;
}

// provider error

function isRetryableProviderError(error: ProviderError): boolean {
	const shouldRetry = error.headers?.get("x-should-retry");

	if (shouldRetry === "true") return true;
	if (shouldRetry === "false") return false;

	const normalized = normalizeProviderError(error);
	const errorText = [normalized.body, normalized.message]
		.filter(Boolean)
		.join("\n");

	if (!isRetryableProviderErrorText(errorText)) return false;
	if (error.status === undefined) return true;

	return (
		error.status === 408 ||
		error.status === 409 ||
		error.status === 429 ||
		error.status >= 500
	);
}

// delay ms

function getRetryDelayMs(
	error: ProviderError,
	retryIndex: number,
	maxRetryDelayMs: number | undefined,
): number {
	const retryAfterMs = error.headers?.get("retry-after-ms");

	if (retryAfterMs) {
		const value = Number.parseFloat(retryAfterMs);

		if (Number.isFinite(value) && value >= 0) {
			return validateServerRetryDelayMs(value, maxRetryDelayMs);
		}
	}

	const retryAfter = error.headers?.get("retry-after");

	if (retryAfter) {
		const seconds = Number.parseFloat(retryAfter);
		const delayMs = Number.isNaN(seconds)
			? Date.parse(retryAfter) - Date.now()
			: seconds * 1000;

		if (Number.isFinite(delayMs) && delayMs > 0) {
			return validateServerRetryDelayMs(delayMs, maxRetryDelayMs);
		}
	}

	const exponentialDelay = Math.min(0.5 * 2 ** retryIndex, 8) * 1000;
	const jitter = 1 - Math.random() * 0.25;

	return exponentialDelay * jitter;
}

// delay ms

function validateServerRetryDelayMs(
	delayMs: number,
	maxRetryDelayMs: number | undefined,
): number {
	const maxDelayMs = maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;

	if (maxDelayMs > 0 && delayMs > maxDelayMs) {
		const requestedSeconds = Math.ceil(delayMs / 1000);
		const maxSeconds = Math.ceil(maxDelayMs / 1000);

		throw new Error(
			`Delay too long: ${requestedSeconds}s (max: ${maxSeconds}s)`,
		);
	}

	return delayMs;
}

// RETRY -----------------------------------------------------------------------

export async function retryProviderRequest<T>(
	request: () => Promise<T>,
	options: ProviderRetryOptions = {},
): Promise<T> {
	const maxRetries = normalizeMaxAttempts(options.maxRetries);
	let retriesRemaining = maxRetries;

	for (;;) {
		if (options.signal?.aborted) throw createAbortError();

		try {
			return await request();
		} catch (error) {
			if (options.signal?.aborted) throw createAbortError();

			const retryableError =
				isProviderError(error) && isRetryableProviderError(error);
			const canRetry = retriesRemaining > 0 && retryableError;

			if (!canRetry) throw error;

			const retryIndex = maxRetries - retriesRemaining;
			retriesRemaining--;

			const delayMs = getRetryDelayMs(
				error,
				retryIndex,
				options.maxRetryDelayMs,
			);
			await sleep(delayMs, options.signal, createAbortError);
		}
	}
}
