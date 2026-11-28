// RETRY -----------------------------------------------------------------------

import type { AssistantMessage } from "../types.ts";

// POLICY ----------------------------------------------------------------------

export interface RetryPolicy {
	enabled: boolean;
	maxRetries: number;
	baseDelayMs: number;
	maxAgentDelayMs?: number;
}

// retry callbacks

export interface RetryCallbacks {
	onRetryScheduled?: (
		attempt: number,
		maxAttempts: number,
		delayMs: number,
		errorMessage: string,
	) => void | Promise<void>;
	onRetryAttemptStart?: () => void | Promise<void>;
	onRetryFinished?: (
		success: boolean,
		attempt: number,
		finalError?: string,
	) => void | Promise<void>;
}

// CONSTANTS -------------------------------------------------------------------

export const DEFAULT_MAX_AGENT_RETRY_DELAY_MS = 60_000;

const NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN = buildProviderErrorPattern([
	"GoUsageLimitError",
	"FreeUsageLimitError",
	"Monthly usage limit reached",
	"available balance",
	"insufficient_quota",
	"out of budget",
	"quota exceeded",
	"free allowance",
	"allowance (?:is |has been )?used up",
	"billing",
	"subscription_sharing_usage_limit_exceeded",
]);

// PATTERNS --------------------------------------------------------------------

const RETRYABLE_PROVIDER_ERROR_PATTERN = buildProviderErrorPattern([
	"overloaded",
	"currently experiencing high demand",
	"model is at capacity",
	"rate.?limit",
	"too many requests",
	"429",
	"500",
	"502",
	"503",
	"504",
	"520",
	"524",
	"service.?unavailable",
	"server.?error",
	"internal.?error",
	"provider.?returned.?error",
	"exceeded request buffer limit while retrying upstream",
	"network.?error",
	"connection.?error",
	"connection.?refused",
	"connection.?lost",
	"other side closed",
	"fetch failed",
	"getaddrinfo",
	"ENOTFOUND",
	"EAI_AGAIN",
	"ECONNRESET",
	"ETIMEDOUT",
	"premature close",
	"upstream.?connect",
	"reset before headers",
	"socket hang up",
	"socket connection was closed",
	"timed? out",
	"timeout",
	"terminated",
	"websocket.?closed",
	"websocket.?error",
	"ended without",
	"no finish reason",
	"stream ended before message_stop",
	"stream ended before a terminal response event",
	"http2 request did not get a response",
	"retry delay",
	"you can retry your request",
	"try your request again",
	"please retry your request",
	"ResourceExhausted",
	"subscription_sharing_usage_unavailable",
	"subscription_sharing_user_unavailable",
]);

// HELPERS ---------------------------------------------------------------------

export function normalizeMaxAttempts(value: number | undefined): number {
	if (value === undefined || !Number.isFinite(value)) return 0;

	return Math.max(0, Math.floor(value));
}

// sleep

export function sleep(
	ms: number,
	signal?: AbortSignal,
	abort: string | (() => Error) = "Aborted",
): Promise<void> {
	const makeError =
		typeof abort === "function" ? abort : () => new Error(abort);

	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(makeError());
			return;
		}

		const onAbort = () => {
			clearTimeout(timeout);
			reject(makeError());
		};

		const timeout = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);

		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

// error pattern

function buildProviderErrorPattern(patterns: readonly string[]): RegExp {
	const parts = patterns.map((pattern) =>
		/^\d{3}$/.test(pattern) ? `\\b${pattern}\\b` : pattern,
	);

	return new RegExp(parts.join("|"), "i");
}

// delay ms

export function retryDelayMs(
	policy: Pick<RetryPolicy, "baseDelayMs" | "maxAgentDelayMs">,
	attempt: number,
): number {
	const baseDelayMs =
		Number.isFinite(policy.baseDelayMs) && policy.baseDelayMs > 0
			? policy.baseDelayMs
			: 0;
	const delay = baseDelayMs * 2 ** Math.max(0, attempt - 1);
	const safeDelay = Number.isSafeInteger(delay)
		? Math.max(0, delay)
		: Number.MAX_SAFE_INTEGER;
	const configuredMax = policy.maxAgentDelayMs;
	const maxDelayMs =
		configuredMax === undefined
			? DEFAULT_MAX_AGENT_RETRY_DELAY_MS
			: Number.isFinite(configuredMax)
				? Math.max(0, configuredMax)
				: configuredMax === Number.POSITIVE_INFINITY
					? Number.MAX_SAFE_INTEGER
					: DEFAULT_MAX_AGENT_RETRY_DELAY_MS;

	return Math.min(safeDelay, maxDelayMs);
}

// error text

export function isRetryableProviderErrorText(errorMessage: string): boolean {
	if (NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN.test(errorMessage))
		return false;

	return RETRYABLE_PROVIDER_ERROR_PATTERN.test(errorMessage);
}

// assistant error

export function isRetryableAssistantError(message: AssistantMessage): boolean {
	if (message.stopReason !== "error" || !message.errorMessage) return false;

	return isRetryableProviderErrorText(message.errorMessage);
}

// RETRY LOOP ------------------------------------------------------------------

export async function retryAssistantCall(
	produce: () => Promise<AssistantMessage>,
	policy: RetryPolicy | undefined,
	signal: AbortSignal | undefined,
	callbacks?: RetryCallbacks,
): Promise<AssistantMessage> {
	const maxAttempts = policy?.enabled
		? normalizeMaxAttempts(policy.maxRetries)
		: 0;

	signal?.throwIfAborted();

	let attempt = 0;
	let lastRetry: { attempt: number; errorMessage: string } | undefined;

	const finish = async (success: boolean, errorMessage?: string) => {
		if (!lastRetry) return;

		if (errorMessage === undefined) {
			await callbacks?.onRetryFinished?.(success, lastRetry.attempt);
			return;
		}

		await callbacks?.onRetryFinished?.(
			success,
			lastRetry.attempt,
			errorMessage,
		);
	};

	for (;;) {
		signal?.throwIfAborted();
		const response = await produce();

		if (signal?.aborted) {
			await finish(false, response.errorMessage);
			const { errorMessage: _errorMessage, ...rest } = response;
			return { ...rest, stopReason: "aborted" };
		}

		if (response.stopReason === "aborted") {
			await finish(false);

			return response;
		}

		if (response.stopReason !== "error") {
			await finish(true);

			return response;
		}

		if (attempt >= maxAttempts || !isRetryableAssistantError(response)) {
			await finish(false, response.errorMessage);

			return response;
		}

		attempt++;
		lastRetry = {
			attempt,
			errorMessage: response.errorMessage || "Unknown error",
		};

		const delayMs = retryDelayMs(policy!, attempt);
		await callbacks?.onRetryScheduled?.(
			attempt,
			maxAttempts,
			delayMs,
			lastRetry.errorMessage,
		);

		try {
			await sleep(delayMs, signal);
		} catch (error) {
			await finish(false, lastRetry.errorMessage);

			if (!signal?.aborted) throw error;

			const { errorMessage: _errorMessage, ...rest } = response;

			return { ...rest, stopReason: "aborted" };
		}

		await callbacks?.onRetryAttemptStart?.();
	}
}
