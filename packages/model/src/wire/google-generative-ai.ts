// GOOGLE GENERATIVE -----------------------------------------------------------

import { type GenerateContentParameters, GoogleGenAI } from "@google/genai";
import type {
	GoogleApiThinkingLevel,
	Model,
	ProviderHeaders,
	SimpleStreamOptions,
	StreamFunction,
	StreamOptions,
	TranscriptContext,
} from "../types.ts";
import { createEmptyAssistantMessage } from "../types.ts";
import {
	formatProviderError,
	NO_FINISH_REASON,
	normalizeProviderError,
	requireApiKey,
} from "../utils/error-body.ts";
import { ReplyStream } from "../utils/event-stream.ts";
import { appendSystemUpdatesAsUser } from "../utils/transcript.ts";
import {
	buildGoogleHeaders,
	CUSTOM_FETCH_MESSAGE,
	GOOGLE_SINGLE_ATTEMPT,
	googleThinkingOptions,
	retryGoogleRequest,
} from "./google-shared.ts";
import {
	buildGoogleParams,
	consumeGoogleStream,
	resolveTimeoutMs,
	stripBlockIndexes,
} from "./google-stream.ts";
import { failStream } from "./shared-stream.ts";
import { buildBaseOptions } from "./simple-options.ts";

// PUBLIC SURFACE --------------------------------------------------------------

export interface GoogleOptions extends StreamOptions {
	toolChoice?: "auto" | "none" | "any";
	thinking?: {
		enabled: boolean;
		budgetTokens?: number;
		level?: GoogleApiThinkingLevel;
	};
}

// http options

interface HttpOptions {
	baseUrl?: string;
	apiVersion?: string;
	headers?: Record<string, string>;
	timeout?: number;
	retryOptions?: { attempts?: number };
}

// CLIENT SETUP ----------------------------------------------------------------

function createClient(
	model: Model<"google-generative-ai">,
	apiKey?: string,
	optionsHeaders?: ProviderHeaders,
	timeoutMs?: number,
): GoogleGenAI {
	const httpOptions: HttpOptions = model.baseUrl
		? { baseUrl: model.baseUrl, apiVersion: "" }
		: {};
	const timeout = resolveTimeoutMs(timeoutMs);
	if (timeout !== undefined) httpOptions.timeout = timeout;
	httpOptions.retryOptions = { attempts: GOOGLE_SINGLE_ATTEMPT };
	const headers = buildGoogleHeaders(model, optionsHeaders);

	if (headers) httpOptions.headers = headers;

	const hasOptions = Object.keys(httpOptions).length > 0;

	return new GoogleGenAI({
		apiKey,
		httpOptions: hasOptions ? httpOptions : undefined,
	});
}

// API -------------------------------------------------------------------------

export const stream: StreamFunction<"google-generative-ai", GoogleOptions> = (
	model: Model<"google-generative-ai">,
	context: TranscriptContext,
	options?: GoogleOptions,
): ReplyStream => {
	const stream = new ReplyStream();
	const transcript = appendSystemUpdatesAsUser(context);

	void (async () => {
		const output = createEmptyAssistantMessage(model);

		try {
			const customFetch = options?.fetch;
			if (customFetch && customFetch !== globalThis.fetch) {
				throw new Error(CUSTOM_FETCH_MESSAGE);
			}

			const apiKey = requireApiKey(model.provider, options?.apiKey);

			const client = createClient(
				model,
				apiKey,
				options?.headers,
				options?.timeoutMs,
			);
			let params = buildGoogleParams(model, transcript, options);

			const nextParams = await options?.onPayload?.(params, model);
			if (nextParams !== undefined)
				params = nextParams as GenerateContentParameters;

			const googleStream = await retryGoogleRequest(
				() => client.models.generateContentStream(params),
				options,
			);

			await consumeGoogleStream({
				googleStream,
				stream,
				output,
				model,
				options,
				pendingMessage: NO_FINISH_REASON,
			});
		} catch (error) {
			stripBlockIndexes(output);
			failStream(
				stream,
				output,
				formatProviderError(normalizeProviderError(error)),
				options?.signal,
			);
		}
	})();

	return stream;
};

export const streamSimple: StreamFunction<
	"google-generative-ai",
	SimpleStreamOptions
> = (
	model: Model<"google-generative-ai">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): ReplyStream => {
	const apiKey = requireApiKey(model.provider, options?.apiKey);

	const base = {
		...buildBaseOptions(model, context, options, apiKey),
		toolChoice: options?.toolChoice,
	} satisfies GoogleOptions;
	const thinking = googleThinkingOptions(
		model,
		options?.reasoning,
		options?.thinkingBudgets,
	);

	if (!thinking) {
		return stream(model, context, { ...base, thinking: { enabled: false } });
	}

	return stream(model, context, { ...base, thinking });
};
