// OPENAI RESPONSES ------------------------------------------------------------

import OpenAI from "openai";
import type { ResponseCreateParamsStreaming } from "openai/resources/responses/responses.js";
import { resolveReasoningEffort } from "../registry.ts";
import type {
	CacheRetention,
	Model,
	OpenAIResponsesCompat,
	ProviderHeaders,
	SimpleStreamOptions,
	StreamFunction,
	StreamOptions,
	ThinkingLevel,
	TranscriptContext,
} from "../types.ts";
import { createEmptyAssistantMessage } from "../types.ts";
import {
	formatProviderError,
	normalizeProviderError,
} from "../utils/error-body.ts";
import { ReplyStream } from "../utils/event-stream.ts";
import { getGamaUserAgent } from "../utils/gama-user-agent.ts";
import { retryProviderRequest } from "../utils/provider-retry.ts";
import { isRecord } from "../utils/record.ts";
import {
	getDeclaredTools,
	resolveTranscript,
	resolveTranscriptTools,
} from "../utils/transcript.ts";
import { createGrammarToolInputProperties } from "./constrained-sampling.ts";
import {
	buildCopilotDynamicHeaders,
	hasCopilotVisionInput,
} from "./github-copilot-headers.ts";
import { matchesHost } from "./openai-compat.ts";
import {
	applyServiceTierPricing,
	DEFAULT_PRIORITY_MULTIPLIER,
} from "./openai-pricing.ts";
import {
	clampOpenAIPromptCacheKey,
	PROMPT_CACHE_BREAKPOINT_FIELD,
	supportsExplicitOpenAIPromptCache,
} from "./openai-prompt-cache.ts";
import {
	convertResponsesMessages,
	convertResponsesTools,
	OPENAI_RESPONSES_MIN_OUTPUT_TOKENS,
	processResponsesStream,
	stripResponsesBlockState,
} from "./openai-responses-shared.ts";
import {
	assertStreamFinished,
	buildRequestOptions,
	buildRetryOptions,
	failStream,
	reportResponse,
} from "./shared-stream.ts";
import {
	buildBaseOptions,
	getClientApiKey,
	resolveCacheRetention,
} from "./simple-options.ts";

// TYPES -----------------------------------------------------------------------

export interface OpenAIResponsesOptions extends StreamOptions {
	reasoningEffort?: ThinkingLevel;
	reasoningSummary?: "auto" | "detailed" | "concise" | null;
	serviceTier?: ResponseCreateParamsStreaming["service_tier"];
	toolChoice?: ResponseCreateParamsStreaming["tool_choice"];
}

// CONSTANTS -------------------------------------------------------------------

const OPENAI_TOOL_CALL_PROVIDERS = new Set([
	"openai",
	"openai-codex",
	"opencode",
]);

const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

// INTERNALS -------------------------------------------------------------------

function detectSessionAffinityFormat(
	model: Pick<Model<"openai-responses">, "provider" | "baseUrl">,
): "openai" | "openrouter" {
	const isOpenRouter = matchesHost(
		"openrouter",
		model.provider,
		model.baseUrl,
	);

	return isOpenRouter ? "openrouter" : "openai";
}

// cache retention

function getPromptCacheRetention(
	compat: Required<OpenAIResponsesCompat>,
	cacheRetention: CacheRetention,
): "24h" | undefined {
	const isLong = cacheRetention === "long";
	const supportsRetention = compat.supportsLongCacheRetention;
	const usesExplicitMode = compat.supportsExplicitPromptCacheMode;

	return isLong && supportsRetention && !usesExplicitMode ? "24h" : undefined;
}

// cache options

function getPromptCacheOptions(
	compat: Required<OpenAIResponsesCompat>,
	cacheRetention: CacheRetention,
): ResponseCreateParamsStreaming["prompt_cache_options"] {
	if (cacheRetention === "none") return undefined;

	return compat.supportsExplicitPromptCacheMode
		? { mode: "explicit" }
		: undefined;
}

// mark breakpoint

function markBreakpoint(
	message: unknown,
	breakpoint: Record<string, unknown>,
): boolean {
	if (!isRecord(message)) return false;

	if (typeof message.content === "string") {
		if (message.content.length === 0) return false;

		message.content = [
			{
				type: "input_text",
				text: message.content,
				[PROMPT_CACHE_BREAKPOINT_FIELD]: breakpoint,
			},
		];

		return true;
	}

	if (!Array.isArray(message.content)) return false;

	const parts = message.content as unknown[];
	for (let index = parts.length - 1; index >= 0; index--) {
		const part = parts[index];
		if (!isRecord(part)) continue;
		if (part.type !== "input_text" && part.type !== "output_text") continue;

		part[PROMPT_CACHE_BREAKPOINT_FIELD] = breakpoint;

		return true;
	}

	return false;
}

// CACHE -----------------------------------------------------------------------

function applyExplicitPromptCacheBreakpoints(
	messages: readonly unknown[],
	compat: Required<OpenAIResponsesCompat>,
	cacheRetention: CacheRetention,
): void {
	if (!compat.supportsExplicitPromptCacheMode || cacheRetention === "none")
		return;

	const prefixBreakpoint = {
		mode: "explicit",
		...(cacheRetention === "long" && compat.supportsLongCacheRetention
			? { ttl: "12h" }
			: {}),
	};
	const instructionIndex = findInstructionIndex(messages);

	if (instructionIndex !== -1)
		markBreakpoint(messages[instructionIndex], prefixBreakpoint);
	markTailBreakpoint(messages, instructionIndex);
}

// instruction index

function findInstructionIndex(messages: readonly unknown[]): number {
	return messages.findIndex((message) => {
		if (!isRecord(message)) return false;
		if (message.type !== undefined && message.type !== "message")
			return false;

		return message.role === "developer" || message.role === "system";
	});
}

// tail breakpoint

function markTailBreakpoint(
	messages: readonly unknown[],
	instructionIndex: number,
): void {
	for (let index = messages.length - 2; index >= 0; index--) {
		if (index === instructionIndex) continue;

		const marked = markBreakpoint(messages[index], { mode: "explicit" });
		if (marked) return;
	}
}

// GUARDS ----------------------------------------------------------------------

// gptsign in

function isChatGPTSignIn(
	model: Model<"openai-responses">,
	apiKey: string | undefined,
): boolean {
	const baseUrl = model.baseUrl.replace(/\/+$/, "");

	return (
		model.provider === "openai" &&
		baseUrl === "https://api.openai.com/v1" &&
		apiKey !== undefined &&
		!apiKey.startsWith("sk-")
	);
}

// REQUEST SETUP ---------------------------------------------------------------

function getCompat(
	model: Model<"openai-responses">,
): Required<OpenAIResponsesCompat> {
	return {
		priorityServiceTierMultiplier:
			model.compat?.priorityServiceTierMultiplier ??
			DEFAULT_PRIORITY_MULTIPLIER,
		supportsDeveloperRole: model.compat?.supportsDeveloperRole ?? true,
		supportsMidConvoSystemMessages:
			model.compat?.supportsMidConvoSystemMessages ?? false,
		sessionAffinityFormat:
			model.compat?.sessionAffinityFormat ??
			detectSessionAffinityFormat(model),
		supportsLongCacheRetention:
			model.compat?.supportsLongCacheRetention ?? true,
		supportsStrictMode: model.compat?.supportsStrictMode ?? false,
		supportsOpenAIGrammarTools:
			model.compat?.supportsOpenAIGrammarTools ?? false,
		supportsAdditionalTools: model.compat?.supportsAdditionalTools ?? false,
		supportsToolSearch: model.compat?.supportsToolSearch ?? false,
		supportsExplicitPromptCacheMode:
			model.compat?.supportsExplicitPromptCacheMode ??
			supportsExplicitOpenAIPromptCache({
				id: model.id,
				provider: model.provider,
				baseUrl: model.baseUrl,
				explicit: model.compat?.supportsExplicitPromptCacheMode,
			}),
		supportsMaxOutputTokens: model.compat?.supportsMaxOutputTokens ?? true,
	};
}

// create client

function createClient(
	model: Model<"openai-responses">,
	context: TranscriptContext,
	apiKey: string,
	optionsHeaders?: ProviderHeaders,
	fetch?: typeof globalThis.fetch,
	sessionId?: string,
) {
	const compat = getCompat(model);
	const headers: ProviderHeaders = {
		"User-Agent": getGamaUserAgent(),
		...model.headers,
	};
	if (model.provider === "github-copilot") {
		const hasImages = hasCopilotVisionInput(context.messages);
		const copilotHeaders = buildCopilotDynamicHeaders({
			messages: context.messages,
			hasImages,
		});
		Object.assign(headers, copilotHeaders);
	}

	if (sessionId)
		addSessionHeaders(headers, compat.sessionAffinityFormat, sessionId);

	if (optionsHeaders) Object.assign(headers, optionsHeaders);

	return new OpenAI({
		apiKey,
		baseURL: model.baseUrl,
		dangerouslyAllowBrowser: true,
		fetch,
		defaultHeaders: headers,
	});
}

// ENTRY POINTS ----------------------------------------------------------------

export const stream: StreamFunction<
	"openai-responses",
	OpenAIResponsesOptions
> = (
	model: Model<"openai-responses">,
	context: TranscriptContext,
	options?: OpenAIResponsesOptions,
): ReplyStream => {
	const stream = new ReplyStream();
	const normalizedContext = resolveTranscript(
		context,
		getCompat(model).supportsMidConvoSystemMessages,
	);

	(async () => {
		const output = createEmptyAssistantMessage(model);

		try {
			const apiKey = getClientApiKey(
				model.provider,
				options?.apiKey,
				options?.headers,
			);
			const cacheRetention = resolveCacheRetention(
				options?.cacheRetention,
				options?.env,
			);
			const cacheSessionId =
				cacheRetention === "none" ? undefined : options?.sessionId;
			const compat = getCompat(model);
			const grammarToolInputProperties = createGrammarToolInputProperties(
				getDeclaredTools(normalizedContext.messages),
				compat.supportsOpenAIGrammarTools,
			);
			const client = createClient(
				model,
				normalizedContext,
				apiKey,
				options?.headers,
				options?.fetch,
				cacheSessionId,
			);
			let params = buildParams(
				model,
				normalizedContext,
				options,
				compat,
				grammarToolInputProperties,
			);
			const nextParams = await options?.onPayload?.(params, model);
			if (nextParams !== undefined) {
				params = nextParams as ResponseCreateParamsStreaming;
			}
			const requestOptions = buildRequestOptions(options);
			const { data: openaiStream, response } = await retryProviderRequest(
				() =>
					client.responses.create(params, requestOptions).withResponse(),
				buildRetryOptions(options),
			);
			await reportResponse(response, model, options);
			stream.push({ type: "start", partial: output });

			await processResponsesStream(openaiStream, output, stream, model, {
				onProviderStreamEvent: options?.onProviderStreamEvent,
				serviceTier: options?.serviceTier,
				grammarToolInputProperties,
				applyServiceTierPricing: (usage, serviceTier) =>
					applyServiceTierPricing(usage, serviceTier, model, {
						fastIsPriority: true,
					}),
			});

			assertStreamFinished(output, options);

			stream.push({
				type: "done",
				reason: output.stopReason,
				message: output,
			});
			stream.end();
		} catch (error) {
			stripResponsesBlockState(output);
			failStream(
				stream,
				output,
				describeError(model, error),
				options?.signal,
			);
		}
	})();

	return stream;
};

export const streamSimple: StreamFunction<
	"openai-responses",
	SimpleStreamOptions
> = (
	model: Model<"openai-responses">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): ReplyStream => {
	getClientApiKey(model.provider, options?.apiKey, options?.headers);

	const base = {
		...buildBaseOptions(model, context, options, options?.apiKey),
		toolChoice: options?.toolChoice,
	} satisfies OpenAIResponsesOptions;
	const reasoningEffort = resolveReasoningEffort(model, options?.reasoning);

	return stream(model, context, {
		...base,
		reasoningEffort,
	} satisfies OpenAIResponsesOptions);
};

// build params

function buildParams(
	model: Model<"openai-responses">,
	context: TranscriptContext,
	options: OpenAIResponsesOptions | undefined,
	compat: Required<OpenAIResponsesCompat> = getCompat(model),
	grammarToolInputProperties: ReadonlyMap<
		string,
		string
	> = createGrammarToolInputProperties(
		getDeclaredTools(context.messages),
		compat.supportsOpenAIGrammarTools,
	),
) {
	const transcriptTools = resolveTranscriptTools(
		context.messages,
		compat.supportsAdditionalTools || compat.supportsToolSearch,
	);
	const messages = convertResponsesMessages(
		model,
		context,
		OPENAI_TOOL_CALL_PROVIDERS,
		{
			grammarToolInputProperties,
			supportsMidConvoSystemMessages: compat.supportsMidConvoSystemMessages,
			supportsAdditionalTools: compat.supportsAdditionalTools,
			supportsToolSearch: compat.supportsToolSearch,
			toolOptions: {
				supportsStrictMode: compat.supportsStrictMode,
				supportsOpenAIGrammarTools: compat.supportsOpenAIGrammarTools,
			},
		},
	);

	const cacheRetention = resolveCacheRetention(
		options?.cacheRetention,
		options?.env,
	);
	const omitUnsupportedFields = isChatGPTSignIn(model, options?.apiKey);
	if (!omitUnsupportedFields) {
		applyExplicitPromptCacheBreakpoints(messages, compat, cacheRetention);
	}

	const requestedCacheKey = options?.promptCacheKey ?? options?.sessionId;
	const promptCacheKey =
		cacheRetention === "none"
			? undefined
			: clampOpenAIPromptCacheKey(requestedCacheKey);
	const params: ResponseCreateParamsStreaming = {
		model: model.id,
		input: messages,
		stream: true,
		prompt_cache_key: promptCacheKey,
		prompt_cache_retention: omitUnsupportedFields
			? undefined
			: getPromptCacheRetention(compat, cacheRetention),
		prompt_cache_options: omitUnsupportedFields
			? undefined
			: getPromptCacheOptions(compat, cacheRetention),
		store: false,
	};

	if (
		options?.maxTokens &&
		compat.supportsMaxOutputTokens &&
		!omitUnsupportedFields
	) {
		params.max_output_tokens = Math.max(
			options.maxTokens,
			OPENAI_RESPONSES_MIN_OUTPUT_TOKENS,
		);
	}

	if (options?.temperature !== undefined && !omitUnsupportedFields) {
		params.temperature = options?.temperature;
	}

	if (options?.serviceTier !== undefined) {
		params.service_tier = options.serviceTier;
	}

	if (transcriptTools.requestTools.length > 0) {
		params.tools = convertResponsesTools(transcriptTools.requestTools, {
			supportsStrictMode: compat.supportsStrictMode,
			supportsOpenAIGrammarTools: compat.supportsOpenAIGrammarTools,
		});
	}

	if (options?.toolChoice !== undefined) {
		params.tool_choice = options.toolChoice;
	}

	applyReasoning(params, model, options);
	Object.assign(params, model.samplingParams, options?.samplingParams);

	return params;
}

// PUBLIC API ------------------------------------------------------------------

function applyReasoning(
	params: ResponseCreateParamsStreaming,
	model: Model<"openai-responses">,
	options: OpenAIResponsesOptions | undefined,
): void {
	if (!model.reasoning) return;

	if (options?.reasoningEffort || options?.reasoningSummary) {
		const requested = options?.reasoningEffort;
		const effort = requested
			? (model.thinkingLevelMap?.[requested] ?? requested)
			: "medium";

		params.reasoning = {
			effort: effort as NonNullable<typeof params.reasoning>["effort"],
			summary: options?.reasoningSummary || "auto",
		};
		params.include = ["reasoning.encrypted_content"];

		return;
	}

	const supportsOff = model.thinkingLevelMap?.off !== null;
	if (model.provider !== "github-copilot" && supportsOff) {
		params.reasoning = {
			effort: (model.thinkingLevelMap?.off ?? "none") as NonNullable<
				typeof params.reasoning
			>["effort"],
		};
	}

	if (model.provider === "xai")
		params.include = ["reasoning.encrypted_content"];
}

// session headers

function addSessionHeaders(
	headers: ProviderHeaders,
	format: OpenAIResponsesCompat["sessionAffinityFormat"],
	sessionId: string,
): void {
	if (format === "openrouter") {
		headers["x-session-id"] = sessionId;

		return;
	}

	if (format === "openai") headers.session_id = sessionId;
	headers["x-client-request-id"] = sessionId;
}

// describe error

function describeError(
	model: Model<"openai-responses">,
	error: unknown,
): string {
	const normalized = normalizeProviderError(error);
	const label = model.provider === "openai" ? "OpenAI" : model.provider;
	const message = formatProviderError(normalized, `${label} API error`);
	const raw = `${normalized.body ?? ""} ${normalized.message}`;
	const isUsageLimit = raw.includes(
		"subscription_sharing_usage_limit_exceeded",
	);

	return isUsageLimit
		? `${message}\nCheck your ChatGPT usage: ${CHATGPT_USAGE_URL}`
		: message;
}
