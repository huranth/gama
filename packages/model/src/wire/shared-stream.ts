// SHARED STREAM ---------------------------------------------------------------

import type {
	Api,
	AssistantMessage,
	Model,
	ProviderRequestOptions,
	ProviderResponse,
} from "../types.ts";
import { ABORTED_MESSAGE } from "../utils/abort.ts";
import { NO_STOP_REASON, UNKNOWN_ERROR } from "../utils/error-body.ts";
import type { ReplyStream } from "../utils/event-stream.ts";
import { headersToRecord } from "../utils/headers.ts";

// CONSTANTS -------------------------------------------------------------------

const NO_RETRIES = 0;

// finished message

type FinishedMessage<T extends AssistantMessage> = T & {
	stopReason: Exclude<T["stopReason"], "pending" | "aborted" | "error">;
};

// request options

export function buildRequestOptions<TModel>(
	options?: ProviderRequestOptions<TModel>,
) {
	return {
		...(options?.signal ? { signal: options.signal } : {}),
		...(options?.timeoutMs !== undefined
			? { timeout: options.timeoutMs }
			: {}),
		maxRetries: NO_RETRIES,
	};
}

// retry options

export function buildRetryOptions(options?: ProviderRequestOptions) {
	return {
		maxRetries: options?.maxRetries,
		maxRetryDelayMs: options?.maxRetryDelayMs,
		signal: options?.signal,
	};
}

// response hook

export async function reportResponse(
	response: { status: number; headers: Headers },
	model: Model<Api>,
	options?: ProviderRequestOptions,
): Promise<void> {
	const payload: ProviderResponse = {
		status: response.status,
		headers: headersToRecord(response.headers),
	};
	await options?.onResponse?.(payload, model);
}

// stream error

export function failStream(
	stream: ReplyStream,
	output: AssistantMessage,
	errorMessage: string,
	signal?: AbortSignal,
): void {
	const stopReason = signal?.aborted ? "aborted" : "error";
	output.stopReason = stopReason;
	output.errorMessage = errorMessage;
	stream.push({ type: "error", reason: stopReason, error: output });
	stream.end();
}

// finished stream

export function assertStreamFinished<T extends AssistantMessage>(
	output: T,
	options?: ProviderRequestOptions,
): asserts output is FinishedMessage<T> {
	if (options?.signal?.aborted) throw new Error(ABORTED_MESSAGE);
	if (output.stopReason === "pending") throw new Error(NO_STOP_REASON);
	if (output.stopReason === "aborted" || output.stopReason === "error") {
		throw new Error(output.errorMessage || UNKNOWN_ERROR);
	}
}
