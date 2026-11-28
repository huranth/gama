// MANAGEMENT HTTP -------------------------------------------------------------

// TYPES -----------------------------------------------------------------------

type FetchInput = Parameters<typeof fetch>[0];

// retry options

export interface FetchRetryOptions {
	maxRetries?: number;
	retryOnStatus?: boolean;
	timeoutMs?: number;
	attemptTimeoutMs?: number;
}

// CONSTANTS -------------------------------------------------------------------

const retryableStatusCodes = new Set([408, 425, 429, 500, 502, 503, 504]);

const defaultMaxRetries = 2;

const retryBaseDelayMs = 100;

const maxRetryDelayMs = 5_000;

// HELPERS ---------------------------------------------------------------------

function toCount(value: number | undefined, fallback: number): number {
	if (value === undefined || !Number.isFinite(value)) return fallback;
	return Math.max(0, Math.floor(value));
}

// or undefined

function positiveOrUndefined(value: number | undefined): number | undefined {
	if (value === undefined || value <= 0) return undefined;
	return value;
}

// delay ms

function retryDelayMs(response: Response | undefined, attempt: number): number {
	const header = response?.headers.get("retry-after");
	if (header) {
		const seconds = Number(header);
		if (Number.isFinite(seconds) && seconds >= 0) {
			return Math.min(seconds * 1000, maxRetryDelayMs);
		}

		const date = Date.parse(header);
		if (!Number.isNaN(date)) {
			return Math.min(Math.max(0, date - Date.now()), maxRetryDelayMs);
		}
	}

	return Math.min(retryBaseDelayMs * 2 ** attempt, maxRetryDelayMs);
}

// before retry

async function waitBeforeRetry(
	response: Response | undefined,
	attempt: number,
	signals: (AbortSignal | undefined)[],
): Promise<void> {
	const active = signals.filter(
		(signal): signal is AbortSignal => signal !== undefined,
	);
	const signal = active.length > 1 ? AbortSignal.any(active) : active[0];
	const delay = retryDelayMs(response, attempt);

	if (!signal) {
		await new Promise((resolve) => setTimeout(resolve, delay));
		return;
	}

	signal.throwIfAborted();
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, delay);
		const onAbort = () => {
			clearTimeout(timer);
			reject(
				signal.reason instanceof Error
					? signal.reason
					: new DOMException("Aborted", "AbortError"),
			);
		};

		signal.addEventListener("abort", onAbort, { once: true });
	});
}

// API -------------------------------------------------------------------------

export async function fetchWithRetry(
	input: FetchInput,
	init: RequestInit | undefined = undefined,
	options: FetchRetryOptions = {},
): Promise<Response> {
	const maxRetries = toCount(options.maxRetries, defaultMaxRetries);
	const retryOnStatus = options.retryOnStatus ?? true;

	const parentSignal = init?.signal ?? undefined;
	const timeoutMs = positiveOrUndefined(options.timeoutMs);
	const timeoutSignal =
		timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
	const attemptTimeoutMs = positiveOrUndefined(options.attemptTimeoutMs);

	for (let attempt = 0; ; attempt++) {
		parentSignal?.throwIfAborted();
		timeoutSignal?.throwIfAborted();

		const attemptTimeoutSignal =
			attemptTimeoutMs === undefined
				? undefined
				: AbortSignal.timeout(attemptTimeoutMs);
		const signals = [
			parentSignal,
			timeoutSignal,
			attemptTimeoutSignal,
		].filter((signal): signal is AbortSignal => signal !== undefined);
		const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];

		try {
			const response = await fetch(
				input,
				signal ? { ...init, signal } : init,
			);

			const isRetryable =
				retryOnStatus &&
				retryableStatusCodes.has(response.status) &&
				attempt < maxRetries;
			if (!isRetryable) return response;

			try {
				await response.body?.cancel();
			} catch {
				// cleanup
			}

			await waitBeforeRetry(response, attempt, [
				parentSignal,
				timeoutSignal,
			]);
		} catch (error) {
			const attemptTimedOut =
				attemptTimeoutSignal?.aborted === true &&
				!parentSignal?.aborted &&
				!timeoutSignal?.aborted;

			const callerAborted = parentSignal?.aborted === true;
			const deadlineHit = timeoutSignal?.aborted === true;
			const attemptAborted =
				error instanceof Error &&
				error.name === "AbortError" &&
				!attemptTimedOut &&
				timeoutSignal === undefined;
			const outOfRetries = attempt >= maxRetries;

			if (callerAborted || deadlineHit || attemptAborted || outOfRetries) {
				throw error;
			}

			await waitBeforeRetry(undefined, attempt, [
				parentSignal,
				timeoutSignal,
			]);
		}
	}
}
