// ANTHROPIC MESSAGES ----------------------------------------------------------

import Anthropic, { type ClientOptions } from "@anthropic-ai/sdk";
import type {
	BetaInputTransformation,
	BetaMessageDeltaUsage,
	BetaStopReason,
	BetaTool,
	BetaToolResultBlockParam,
	BetaCacheControlEphemeral as CacheControlEphemeral,
	BetaContentBlockParam as ContentBlockParam,
	MessageCreateParamsStreaming,
	BetaMessageParam as MessageParam,
	BetaRawMessageStreamEvent as RawMessageStreamEvent,
	BetaRefusalStopDetails as RefusalStopDetails,
} from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import {
	ANTHROPIC_FEDERATION_RULE_ID_ENV,
	ANTHROPIC_IDENTITY_TOKEN_FILE_ENV,
	ANTHROPIC_ORGANIZATION_ID_ENV,
	ANTHROPIC_SERVICE_ACCOUNT_ID_ENV,
	ANTHROPIC_WORKSPACE_ID_ENV,
} from "../env-api-keys.ts";
import { calculateCost } from "../registry.ts";
import type {
	AssistantMessage,
	CacheRetention,
	FetchFunction,
	ImageContent,
	JsonObject,
	Message,
	Model,
	ProviderEnv,
	ProviderHeaders,
	SimpleStreamOptions,
	StopReason,
	StreamFunction,
	StreamOptions,
	TextContent,
	ThinkingContent,
	ThinkingLevel,
	Tool,
	ToolCall,
	ToolResultMessage,
} from "../types.ts";
import { createEmptyAssistantMessage } from "../types.ts";
import { ABORTED_MESSAGE, raceWithAbortSignal } from "../utils/abort.ts";
import {
	appendAssistantMessageDiagnostic,
	thrownMessage,
} from "../utils/diagnostics.ts";
import {
	formatProviderError,
	MISSING_RESPONSE_BODY,
	missingApiKeyError,
	normalizeProviderError,
} from "../utils/error-body.ts";
import { ReplyStream } from "../utils/event-stream.ts";
import { getGamaUserAgent } from "../utils/gama-user-agent.ts";
import {
	parseJsonWithRepair,
	parseStreamingJson,
} from "../utils/json-parse.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";
import { retryProviderRequest } from "../utils/provider-retry.ts";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.ts";
import { assertStreamEventSize } from "../utils/stream-buffer.ts";
import {
	ATTACHED_IMAGE_TEXT,
	getSystemMessageText,
	renderSystemMessageUpdate,
} from "../utils/text.ts";
import { normalizeToolCallId } from "../utils/tool-call-id.ts";
import {
	getCurrentTools,
	getInitialSystemMessage,
	resolveTranscript,
	type TranscriptContext,
} from "../utils/transcript.ts";
import { claudeCodeVersion, toClaudeCodeName } from "./claude-code.ts";
import {
	getJsonSchemaToolParameters,
	resolveJsonSchemaStrictSampling,
	type UnsupportedStrictSchemaKeywordCheck,
} from "./constrained-sampling.ts";
import {
	buildCopilotDynamicHeaders,
	hasCopilotVisionInput,
} from "./github-copilot-headers.ts";
import { matchesHost } from "./openai-compat.ts";
import {
	assertStreamFinished,
	buildRequestOptions,
	buildRetryOptions,
	failStream,
	reportResponse,
} from "./shared-stream.ts";
import {
	adjustMaxTokensForThinking,
	buildBaseOptions,
	clampMaxTokensToContext,
	DEFAULT_THINKING_BUDGET_TOKENS,
	hasHeader,
	MIN_ANSWER_TOKENS,
	resolveCacheRetention,
} from "./simple-options.ts";
import { transformMessages } from "./transform-messages.ts";

// TYPES -----------------------------------------------------------------------

export type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

// thinking display

export type AnthropicThinkingDisplay = "summarized" | "omitted";

// PUBLIC SURFACE --------------------------------------------------------------

export interface AnthropicOptions extends StreamOptions {
	thinkingEnabled?: boolean;
	thinkingBudgetTokens?: number;
	effort?: AnthropicEffort;
	thinkingDisplay?: AnthropicThinkingDisplay;
	interleavedThinking?: boolean;
	toolChoice?: "auto" | "any" | "none" | { type: "tool"; name: string };
	client?: Anthropic;
}

const TOOL_JSON_PARSE_INTERVAL_MS = 100;

// federation config

type AnthropicFederationConfig = NonNullable<ClientOptions["config"]>;

// streaming block

type StreamingBlock = (
	| TextContent
	| ThinkingContent
	| (ToolCall & { partialJson?: string })
) & {
	index?: number;
};

// sent event

interface ServerSentEvent {
	event: string | null;
	data: string;
}

// decoder state

interface SseDecoderState {
	event: string | null;
	data: string[];
	dataChars: number;
}

// result content

type ConvertedToolResultContent =
	| string
	| Array<
			| { type: "text"; text: string }
			| {
					type: "image";
					source: {
						type: "base64";
						media_type: ImageContent["mimeType"];
						data: string;
					};
			  }
	  >;

// anthropic messages

interface ConvertedAnthropicMessages {
	messages: MessageParam[];
	assistantLevels: Map<number, AnthropicEffort>;
}

// CONSTANTS -------------------------------------------------------------------

const FINE_GRAINED_TOOL_STREAMING_BETA =
	"fine-grained-tool-streaming-2025-05-14";

const INTERLEAVED_THINKING_BETA = "interleaved-thinking-2025-05-14";

const SERVER_SIDE_FALLBACK_BETA = "server-side-fallback-2026-07-01";

const MID_CONVERSATION_OUTPUT_CONFIG_BETA =
	"mid-conversation-output-config-2026-07-01";

const THINKING_BINDING_CONTROLS_BETA = "thinking-binding-controls-2026-08-01";

const INLINE_TOOLS_BETA = "inline-tools-2026-09-15";

const DEFERRED_TOOL_PLACEHOLDER: BetaTool = {
	name: "__pi_deferred_placeholder__",
	description: "Reserved placeholder, never available, never call it",
	input_schema: { type: "object", properties: {}, required: [] },
	defer_loading: true,
};

let federationClient:
	| { key: string; fetch: FetchFunction | undefined; client: Anthropic }
	| undefined;

const ANTHROPIC_MESSAGE_EVENTS = new Set<string>([
	"message_start",
	"message_delta",
	"message_stop",
	"content_block_start",
	"content_block_delta",
	"content_block_stop",
]);

const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 120_000;

const MESSAGE_CACHE_BREAKPOINTS = 2;

const CACHEABLE_BLOCK_TYPES = new Set<string>([
	"text",
	"image",
	"tool_result",
	"tool_use",
	"tool_addition",
	"tool_removal",
]);

const ANTHROPIC_STRICT_UNSUPPORTED_KEYWORDS = new Set<string>([
	"minimum",
	"maximum",
	"exclusiveMinimum",
	"exclusiveMaximum",
	"multipleOf",
	"maxItems",
	"uniqueItems",
	"minContains",
	"maxContains",
	"minProperties",
	"maxProperties",
]);

const ANTHROPIC_STRICT_STRING_FORMATS = new Set<string>([
	"date-time",
	"time",
	"date",
	"duration",
	"email",
	"hostname",
	"uri",
	"ipv4",
	"ipv6",
	"uuid",
]);

// CLASSES ---------------------------------------------------------------------

class GamaAnthropic extends Anthropic {
	_shouldResolveDefaultCredentials(): boolean {
		return false;
	}
}

// INTERNALS -------------------------------------------------------------------

function mergeClientHeaders(
	...headerSources: (ProviderHeaders | undefined)[]
): ProviderHeaders {
	return mergeHeaderSources(
		{ "User-Agent": getGamaUserAgent() },
		...headerSources,
	);
}

// oauth token

function isOAuthToken(apiKey: string): boolean {
	return apiKey.includes("sk-ant-oat");
}

// tool result

function convertToolResult(msg: ToolResultMessage): ContentBlockParam {
	return {
		type: "tool_result",
		tool_use_id: msg.toolCallId,
		content: convertContentBlocks(
			msg.content,
		) as BetaToolResultBlockParam["content"],
		is_error: msg.isError,
	};
}

// beta header

function getBetaHeader(
	model: Model<"anthropic-messages">,
	options?: AnthropicOptions,
): string | null | undefined {
	const headers = { ...model.headers, ...options?.headers };
	let value: string | null | undefined;

	for (const [name, entry] of Object.entries(headers)) {
		if (name.toLowerCase() === "anthropic-beta") value = entry;
	}

	return value;
}

// fallback beta

function shouldUseServerSideFallbackBeta(
	model: Model<"anthropic-messages">,
): boolean {
	return (model.compat?.allowedFallbackModels?.length ?? 0) > 0;
}

// streaming beta

function shouldUseFineGrainedToolStreamingBeta(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
): boolean {
	return (
		getCurrentTools(context.messages).length > 0 &&
		!getAnthropicCompat(model).supportsEagerToolInputStreaming
	);
}

// request auth

function assertRequestAuth(
	provider: string,
	apiKey: string | undefined,
	headers: ProviderHeaders | undefined,
): void {
	if (!hasRequestAuth(apiKey, headers)) throw missingApiKeyError(provider);
}

// request auth

function hasRequestAuth(
	apiKey: string | undefined,
	headers: ProviderHeaders | undefined,
): boolean {
	return (
		!!apiKey ||
		hasHeader(headers, "authorization") ||
		hasHeader(headers, "x-api-key") ||
		hasHeader(headers, "cf-aig-authorization")
	);
}

// sse event

function flushSseEvent(state: SseDecoderState): ServerSentEvent | null {
	if (!state.event && state.data.length === 0) {
		return null;
	}

	const event = {
		event: state.event,
		data: state.data.join("\n"),
	};

	state.event = null;
	state.data = [];
	state.dataChars = 0;
	return event;
}

// map reason

function mapStopReason(
	reason: BetaStopReason | string,
	stopDetails?: RefusalStopDetails | null,
): { stopReason: StopReason; errorMessage?: string } {
	switch (reason) {
		case "end_turn":
			return { stopReason: "stop" };
		case "max_tokens":
			return { stopReason: "length" };
		case "tool_use":
			return { stopReason: "toolUse" };
		case "refusal":
			return {
				stopReason: "error",
				errorMessage:
					stopDetails?.explanation ||
					"The model refused to complete the request",
			};
		case "pause_turn":
			return { stopReason: "stop" };
		case "stop_sequence":
			return { stopReason: "stop" };
		case "sensitive":
			return {
				stopReason: "error",
				errorMessage: "Provider stopped with: sensitive",
			};
		default:
			return { stopReason: "stop" };
	}
}

// cache control

function getCacheControl(
	model: Model<"anthropic-messages">,
	cacheRetention?: CacheRetention,
	env?: ProviderEnv,
): { retention: CacheRetention; cacheControl?: CacheControlEphemeral } {
	const retention = resolveCacheRetention(cacheRetention, env);
	if (retention === "none") {
		return { retention };
	}

	const ttl =
		retention === "long" &&
		getAnthropicCompat(model).supportsLongCacheRetention
			? "1h"
			: undefined;
	return {
		retention,
		cacheControl: { type: "ephemeral", ...(ttl && { ttl }) },
	};
}

// merge headers

function mergeHeaderSources(
	...headerSources: (ProviderHeaders | undefined)[]
): ProviderHeaders {
	const merged: ProviderHeaders = {};
	for (const headers of headerSources) {
		if (headers) {
			Object.assign(merged, headers);
		}
	}

	return merged;
}

// break index

function nextLineBreakIndex(text: string): number {
	const carriageReturnIndex = text.indexOf("\r");
	const newlineIndex = text.indexOf("\n");
	if (carriageReturnIndex === -1) {
		return newlineIndex;
	}

	if (newlineIndex === -1) {
		return carriageReturnIndex;
	}

	return Math.min(carriageReturnIndex, newlineIndex);
}

// level effort

function mapThinkingLevelToEffort(
	model: Model<"anthropic-messages">,
	level: ThinkingLevel | undefined,
): AnthropicEffort {
	const mapped = level ? model.thinkingLevelMap?.[level] : undefined;
	if (typeof mapped === "string") return mapped as AnthropicEffort;
	switch (level) {
		case "minimal":
		case "low":
			return "low";
		case "medium":
			return "medium";
		case "high":
			return "high";
		default:
			return "high";
	}
}

// anthropic effort

function isAnthropicEffort(value: unknown): value is AnthropicEffort {
	return (
		value === "low" ||
		value === "medium" ||
		value === "high" ||
		value === "xhigh" ||
		value === "max"
	);
}

// PUBLIC API ------------------------------------------------------------------

function insertThinkingLevelMessages(
	converted: ConvertedAnthropicMessages,
	activeEffort: AnthropicEffort | undefined,
): MessageParam[] {
	const messages: MessageParam[] = [];
	for (let index = 0; index < converted.messages.length; index++) {
		const historicalEffort = converted.assistantLevels.get(index);
		if (historicalEffort !== undefined) {
			messages.push({
				role: "system",
				content: [],
				output_config: { effort: historicalEffort },
			} as MessageParam);
		}

		messages.push(converted.messages[index]);
	}

	if (activeEffort) {
		messages.push({
			role: "system",
			content: [],
			output_config: { effort: activeEffort },
		} as MessageParam);
	}

	return messages;
}

// API -------------------------------------------------------------------------

function fromClaudeCodeName(name: string, tools?: Tool[]): string {
	if (tools && tools.length > 0) {
		const lowerName = name.toLowerCase();
		const matchedTool = tools.find(
			(tool) => tool.name.toLowerCase() === lowerName,
		);
		if (matchedTool) return matchedTool.name;
	}

	return name;
}

// consume line

function consumeLine(
	text: string,
	final = false,
): { line: string; rest: string } | null {
	const lineBreakIndex = nextLineBreakIndex(text);
	if (lineBreakIndex === -1) {
		return null;
	}

	if (
		text[lineBreakIndex] === "\r" &&
		lineBreakIndex === text.length - 1 &&
		!final
	) {
		return null;
	}

	let nextIndex = lineBreakIndex + 1;
	if (text[lineBreakIndex] === "\r" && text[nextIndex] === "\n") {
		nextIndex += 1;
	}

	return {
		line: text.slice(0, lineBreakIndex),
		rest: text.slice(nextIndex),
	};
}

// content blocks

function convertContentBlocks(
	content: (TextContent | ImageContent)[],
): ConvertedToolResultContent {
	const hasImages = content.some((c) => c.type === "image");
	if (!hasImages) {
		return sanitizeSurrogates(
			content.map((c) => (c as TextContent).text).join("\n"),
		);
	}

	const blocks: Exclude<ConvertedToolResultContent, string> = content.map(
		(block) => {
			if (block.type === "text") {
				return {
					type: "text",
					text: sanitizeSurrogates(block.text),
				};
			}

			return {
				type: "image",
				source: {
					type: "base64",
					media_type: block.mimeType,
					data: block.data,
				},
			};
		},
	);

	const hasText = blocks.some((b) => b.type === "text");
	if (!hasText) {
		blocks.unshift({
			type: "text",
			text: ATTACHED_IMAGE_TEXT,
		});
	}

	return blocks;
}

// anthropic federation

function getAnthropicFederation(
	model: Model<"anthropic-messages">,
	apiKey: string | undefined,
	headers: ProviderHeaders | undefined,
	env: ProviderEnv | undefined,
): AnthropicFederationConfig | undefined {
	if (model.provider !== "anthropic" || hasRequestAuth(apiKey, headers))
		return undefined;
	const federationRuleId = getProviderEnvValue(
		ANTHROPIC_FEDERATION_RULE_ID_ENV,
		env,
	);
	const organizationId = getProviderEnvValue(
		ANTHROPIC_ORGANIZATION_ID_ENV,
		env,
	);
	const identityTokenFile = getProviderEnvValue(
		ANTHROPIC_IDENTITY_TOKEN_FILE_ENV,
		env,
	);
	if (!federationRuleId || !organizationId || !identityTokenFile)
		return undefined;
	return {
		organization_id: organizationId,
		workspace_id: getProviderEnvValue(ANTHROPIC_WORKSPACE_ID_ENV, env),
		authentication: {
			type: "oidc_federation",
			federation_rule_id: federationRuleId,
			service_account_id: getProviderEnvValue(
				ANTHROPIC_SERVICE_ACCOUNT_ID_ENV,
				env,
			),
			identity_token: { source: "file", path: identityTokenFile },
		},
	} as AnthropicFederationConfig;
}

// cache breakpoints

export function applyMessageCacheBreakpoints(
	params: MessageParam[],
	cacheControl: CacheControlEphemeral | undefined,
): void {
	if (!cacheControl) return;
	const first = Math.max(0, params.length - MESSAGE_CACHE_BREAKPOINTS);
	for (let index = first; index < params.length; index++) {
		const block = cacheableTail(params[index]!);
		if (block) block.cache_control = cacheControl;
	}
}

// unsupported keyword

const isAnthropicStrictUnsupportedKeyword: UnsupportedStrictSchemaKeywordCheck =
	(key, value) => {
		if (ANTHROPIC_STRICT_UNSUPPORTED_KEYWORDS.has(key)) return true;
		if (key === "minItems") return value !== 0 && value !== 1;
		if (key === "format")
			return (
				typeof value !== "string" ||
				!ANTHROPIC_STRICT_STRING_FORMATS.has(value)
			);
		return false;
	};

// convert tools

function convertTools(
	tools: Tool[],
	useClaudeCodeNames: boolean,
	supportsEagerToolInputStreaming: boolean,
	supportsStrictTools: boolean,
	cacheControl?: CacheControlEphemeral,
): BetaTool[] {
	if (!tools) return [];
	return tools.map((tool, index) => {
		const strict = resolveJsonSchemaStrictSampling(
			tool,
			supportsStrictTools,
			isAnthropicStrictUnsupportedKeyword,
		);
		const parameters = getJsonSchemaToolParameters(tool, strict);
		const schema = parameters as {
			properties?: unknown;
			required?: string[];
		};
		const legacyInputSchema = {
			type: "object",
			properties: schema.properties ?? {},
			required: schema.required ?? [],
		};
		const inputSchema =
			strict === true
				? {
						...(parameters as Record<string, unknown>),
						...legacyInputSchema,
					}
				: legacyInputSchema;
		return {
			name: useClaudeCodeNames ? toClaudeCodeName(tool.name) : tool.name,
			description: tool.description,
			...(supportsEagerToolInputStreaming
				? { eager_input_streaming: true }
				: {}),
			...(strict === true ? { strict: true } : {}),
			input_schema: inputSchema,
			...(cacheControl && index === tools.length - 1
				? { cache_control: cacheControl }
				: {}),
		} as BetaTool;
	});
}

// cacheable tail

function cacheableTail(
	anchor: MessageParam,
): (ContentBlockParam & { cache_control?: CacheControlEphemeral }) | undefined {
	if (!Array.isArray(anchor.content)) return undefined;
	for (let index = anchor.content.length - 1; index >= 0; index--) {
		const block = anchor.content[index];
		if (!block || !CACHEABLE_BLOCK_TYPES.has(block.type ?? "")) continue;
		if (
			(block as { cache_control?: CacheControlEphemeral }).cache_control !==
			undefined
		)
			return undefined;
		return block as ContentBlockParam & {
			cache_control?: CacheControlEphemeral;
		};
	}
	return undefined;
}

// sse line

function decodeSseLine(
	line: string,
	state: SseDecoderState,
): ServerSentEvent | null {
	if (line === "") {
		return flushSseEvent(state);
	}

	if (line.startsWith(":")) {
		return null;
	}

	const delimiterIndex = line.indexOf(":");
	const fieldName =
		delimiterIndex === -1 ? line : line.slice(0, delimiterIndex);
	let value = delimiterIndex === -1 ? "" : line.slice(delimiterIndex + 1);
	if (value.startsWith(" ")) {
		value = value.slice(1);
	}

	if (fieldName === "event") {
		state.event = value;
	} else if (fieldName === "data") {
		state.data.push(value);
		state.dataChars += value.length;
		assertStreamEventSize(state.dataChars);
	}

	return null;
}

// anthropic compat

function getAnthropicCompat(model: Model<"anthropic-messages">) {
	const isOpenRouter = matchesHost(
		"openrouter",
		model.provider,
		model.baseUrl,
	);
	return {
		supportsEagerToolInputStreaming:
			model.compat?.supportsEagerToolInputStreaming ?? true,
		supportsLongCacheRetention:
			model.compat?.supportsLongCacheRetention ?? true,
		sendSessionAffinityHeaders:
			model.compat?.sendSessionAffinityHeaders ?? isOpenRouter,
		sessionAffinityFormat:
			model.compat?.sessionAffinityFormat ??
			(isOpenRouter ? "openrouter" : undefined),
		supportsCacheControlOnTools:
			model.compat?.supportsCacheControlOnTools ?? true,
		supportsTemperature: model.compat?.supportsTemperature ?? true,
		allowEmptySignature: model.compat?.allowEmptySignature ?? false,
		supportsStrictTools: model.compat?.supportsStrictTools ?? false,
		supportsMidConvoSystemMessages:
			model.compat?.supportsMidConvoSystemMessages ?? false,
		supportsMidConvoToolChanges:
			model.compat?.supportsMidConvoToolChanges ?? false,
	};
}

// create client

function createClient(
	model: Model<"anthropic-messages">,
	apiKey: string | undefined,
	optionsHeaders: ProviderHeaders | undefined,
	fetch: FetchFunction | undefined,
	dynamicHeaders: Record<string, string> | undefined,
	sessionId: string | undefined,
	federation: AnthropicFederationConfig | undefined,
): { client: Anthropic; isOAuthToken: boolean } {
	if (model.provider === "github-copilot") {
		const client = new GamaAnthropic({
			apiKey: null,
			authToken: apiKey ?? null,
			baseURL: model.baseUrl,
			dangerouslyAllowBrowser: true,
			fetch,
			defaultHeaders: mergeClientHeaders(
				{
					accept: "application/json",
					"anthropic-dangerous-direct-browser-access": "true",
				},
				model.headers,
				dynamicHeaders,
				optionsHeaders,
			),
		});
		return { client, isOAuthToken: false };
	}

	if (apiKey && isOAuthToken(apiKey)) {
		const client = new GamaAnthropic({
			apiKey: null,
			authToken: apiKey,
			baseURL: model.baseUrl,
			dangerouslyAllowBrowser: true,
			fetch,
			defaultHeaders: mergeClientHeaders(
				{
					accept: "application/json",
					"anthropic-dangerous-direct-browser-access": "true",
					"user-agent": `claude-cli/${claudeCodeVersion}`,
					"x-app": "cli",
				},
				model.headers,
				optionsHeaders,
			),
		});
		return { client, isOAuthToken: true };
	}

	const compat = getAnthropicCompat(model);
	const sessionAffinityHeaders: ProviderHeaders = {};
	if (sessionId && compat.sendSessionAffinityHeaders) {
		const header =
			compat.sessionAffinityFormat === "openrouter"
				? "x-session-id"
				: "x-session-affinity";
		sessionAffinityHeaders[header] = sessionId;
	}

	const defaultHeaders = mergeClientHeaders(
		{
			accept: "application/json",
			"anthropic-dangerous-direct-browser-access": "true",
		},
		sessionAffinityHeaders,
		model.headers,
		optionsHeaders,
	);
	if (federation) {
		const key = JSON.stringify([model.baseUrl, federation]);
		if (federationClient?.key !== key || federationClient!.fetch !== fetch) {
			const client = new GamaAnthropic({
				apiKey: null,
				authToken: null,
				config: federation,
				baseURL: model.baseUrl,
				dangerouslyAllowBrowser: true,
				fetch,
			});
			federationClient = { key, fetch, client };
		}

		return {
			client: federationClient!.client.withOptions({ defaultHeaders }),
			isOAuthToken: false,
		};
	}

	const client = new GamaAnthropic({
		apiKey: apiKey ?? null,
		authToken: null,
		baseURL: model.baseUrl,
		dangerouslyAllowBrowser: true,
		fetch,
		defaultHeaders,
	});
	return { client, isOAuthToken: false };
}

// beta features

function getBetaFeatures(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	isOAuthToken: boolean,
	nativeToolChanges: boolean,
	options?: AnthropicOptions,
): NonNullable<MessageCreateParamsStreaming["betas"]> {
	const configuredFeatures = getBetaHeader(model, options);

	if (configuredFeatures === null) return [];
	if (configuredFeatures !== undefined) {
		return [
			...new Set(
				configuredFeatures
					.split(",")
					.map((feature) => feature.trim())
					.filter((feature) => feature.length > 0),
			),
		];
	}

	const features: NonNullable<MessageCreateParamsStreaming["betas"]> = [];
	if (isOAuthToken) features.push("oauth-2025-04-20");
	if (shouldUseFineGrainedToolStreamingBeta(model, context))
		features.push(FINE_GRAINED_TOOL_STREAMING_BETA);
	if (
		model.reasoning &&
		options?.thinkingEnabled === true &&
		(options.interleavedThinking ?? true) &&
		model.compat?.forceAdaptiveThinking !== true
	) {
		features.push(INTERLEAVED_THINKING_BETA);
	}

	if (shouldUseServerSideFallbackBeta(model))
		features.push(SERVER_SIDE_FALLBACK_BETA);
	if (model.compat?.supportsMidConvoEffort === true) {
		features.push(
			MID_CONVERSATION_OUTPUT_CONFIG_BETA,
			THINKING_BINDING_CONTROLS_BETA,
		);
	}

	if (nativeToolChanges) features.push(INLINE_TOOLS_BETA);
	return [...new Set(features)];
}

// thinking config

function applyThinkingConfig(
	params: MessageCreateParamsStreaming,
	model: Model<"anthropic-messages">,
	options: AnthropicOptions | undefined,
): void {
	if (model.compat?.supportsMidConvoEffort === true) {
		params.thinking = {
			type: "adaptive",
			display: options?.thinkingDisplay ?? "summarized",
			block_binding: { prefix_mismatch_behavior: "drop_block" },
		};
		if (options?.effort) params.output_config = { effort: options.effort };
		return;
	}

	if (!model.reasoning) return;

	if (options?.thinkingEnabled) {
		const display = options.thinkingDisplay ?? "summarized";

		if (model.compat?.forceAdaptiveThinking === true) {
			params.thinking = { type: "adaptive", display };

			if (options.effort) params.output_config = { effort: options.effort };
			return;
		}

		params.thinking = {
			type: "enabled",
			budget_tokens:
				options.thinkingBudgetTokens || DEFAULT_THINKING_BUDGET_TOKENS,
			display,
		};
		return;
	}

	if (
		options?.thinkingEnabled === false &&
		model.thinkingLevelMap?.off !== null
	) {
		params.thinking = { type: "disabled" };
	}
}

// MESSAGE CONVERSION ----------------------------------------------------------

function convertMessages(
	transformedMessages: Message[],
	isOAuthToken: boolean,
	cacheControl: CacheControlEphemeral | undefined,
	allowEmptySignature = false,
	managedProvider?: string,
	convertToolDefinitions?: (tools: Tool[]) => BetaTool[],
	addMessageCacheBreakpoints = false,
): ConvertedAnthropicMessages {
	const params: MessageParam[] = [];
	const assistantLevels = new Map<number, AnthropicEffort>();
	const pendingSystemMessages: MessageParam[] = [];
	const flushPendingSystemMessages = () => {
		params.push(...pendingSystemMessages);
		pendingSystemMessages.length = 0;
	};

	for (let i = 0; i < transformedMessages.length; i++) {
		const msg = transformedMessages[i];
		if (msg.role === "system") {
			const text = renderSystemMessageUpdate(msg);
			const blocks: ContentBlockParam[] = [];
			if (text.length > 0)
				blocks.push({ type: "text", text: sanitizeSurrogates(text) });
			if (convertToolDefinitions) {
				const added = msg.toolsAdded ?? [];
				const redefined = new Set(added.map((tool) => tool.name));
				for (const tool of msg.toolsRemoved ?? []) {
					if (redefined.has(tool.name)) continue;
					blocks.push({
						type: "tool_removal",
						tool: {
							type: "tool_reference",
							name: isOAuthToken
								? toClaudeCodeName(tool.name)
								: tool.name,
						},
					});
				}

				for (const definition of convertToolDefinitions(added)) {
					blocks.push({
						type: "tool_addition",
						tool: { type: "tool_definition", definition },
					});
				}
			}

			if (blocks.length > 0)
				pendingSystemMessages.push({ role: "system", content: blocks });
		} else if (msg.role === "user") {
			flushPendingSystemMessages();
			if (typeof msg.content === "string") {
				if (msg.content.trim().length > 0) {
					params.push({
						role: "user",
						content: sanitizeSurrogates(msg.content),
					});
				}
			} else {
				const blocks = msg.content.map((item) => {
					if (item.type === "text") {
						return {
							type: "text",
							text: sanitizeSurrogates(item.text),
						};
					} else {
						return {
							type: "image",
							source: {
								type: "base64",
								media_type: item.mimeType,
								data: item.data,
							},
						};
					}
				}) as ContentBlockParam[];
				const filteredBlocks = blocks.filter((b) => {
					if (b.type === "text") {
						return b.text.trim().length > 0;
					}

					return true;
				});
				if (filteredBlocks.length === 0) continue;
				params.push({
					role: "user",
					content: filteredBlocks,
				});
			}
		} else if (msg.role === "assistant") {
			flushPendingSystemMessages();
			const blocks: ContentBlockParam[] = [];
			for (const block of msg.content) {
				if (block.type === "text") {
					if (block.text.trim().length === 0) continue;
					blocks.push({
						type: "text",
						text: sanitizeSurrogates(block.text),
					});
				} else if (block.type === "thinking") {
					if (block.redacted) {
						blocks.push({
							type: "redacted_thinking",
							data: block.thinkingSignature!,
						});
						continue;
					}

					const signature = block.thinkingSignature;
					const hasSignature = !!signature && signature.trim().length > 0;
					const thinking = sanitizeSurrogates(block.thinking);

					if (thinking.trim().length === 0 && !hasSignature) continue;

					if (hasSignature) {
						blocks.push({ type: "thinking", thinking, signature });
						continue;
					}

					if (allowEmptySignature) {
						blocks.push({ type: "thinking", thinking, signature: "" });
						continue;
					}

					blocks.push({ type: "text", text: thinking });
				} else if (block.type === "toolCall") {
					blocks.push({
						type: "tool_use",
						id: block.id,
						name: isOAuthToken
							? toClaudeCodeName(block.name)
							: block.name,
						input: block.arguments ?? {},
					});
				}
			}

			if (blocks.length === 0) continue;
			const messageIndex = params.length;
			params.push({
				role: "assistant",
				content: blocks,
			});
			if (
				managedProvider !== undefined &&
				msg.api === "anthropic-messages" &&
				msg.provider === managedProvider &&
				isAnthropicEffort(msg.providerThinkingLevel)
			) {
				assistantLevels.set(messageIndex, msg.providerThinkingLevel);
			}
		} else if (msg.role === "toolResult") {
			const toolResults: ContentBlockParam[] = [];
			let j = i;
			while (
				j < transformedMessages.length &&
				transformedMessages[j].role === "toolResult"
			) {
				toolResults.push(
					convertToolResult(transformedMessages[j] as ToolResultMessage),
				);
				j++;
			}

			i = j - 1;
			params.push({
				role: "user",
				content: toolResults,
			});
		}
	}

	flushPendingSystemMessages();
	if (cacheControl && params.length > 0) {
		const lastMessage = params[params.length - 1];
		if (lastMessage.role === "user" || lastMessage.role === "system") {
			if (Array.isArray(lastMessage.content)) {
				const lastBlock = lastMessage.content[
					lastMessage.content.length - 1
				] as
					| (ContentBlockParam & { cache_control?: CacheControlEphemeral })
					| undefined;
				if (
					lastBlock &&
					(lastBlock.type === "text" ||
						lastBlock.type === "image" ||
						lastBlock.type === "tool_result" ||
						lastBlock.type === "tool_addition" ||
						lastBlock.type === "tool_removal")
				) {
					lastBlock.cache_control = cacheControl;
				}
			} else if (typeof lastMessage.content === "string") {
				lastMessage.content = [
					{
						type: "text",
						text: lastMessage.content,
						cache_control: cacheControl,
					},
				] as MessageParam["content"];
			}
		}
	}

	if (addMessageCacheBreakpoints)
		applyMessageCacheBreakpoints(params, cacheControl);
	return { messages: params, assistantLevels };
}

export const stream: StreamFunction<"anthropic-messages", AnthropicOptions> = (
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options?: AnthropicOptions,
): ReplyStream => {
	const stream = new ReplyStream();
	const normalizedContext = resolveTranscript(
		context,
		getAnthropicCompat(model).supportsMidConvoSystemMessages,
	);
	const currentTools = getCurrentTools(normalizedContext.messages);

	(async () => {
		const providerThinkingLevel = model.compat?.supportsMidConvoEffort
			? options?.effort
			: undefined;
		const output: AssistantMessage = {
			...createEmptyAssistantMessage(model),
			...(providerThinkingLevel === undefined
				? {}
				: { providerThinkingLevel }),
		};

		try {
			let client: Anthropic;
			let isOAuth: boolean;
			let usageModel = model;
			let inputTransformations: BetaInputTransformation[] | undefined;
			if (options?.client) {
				client = options.client;
				isOAuth = false;
			} else {
				const apiKey = options?.apiKey;
				const federation = getAnthropicFederation(
					model,
					apiKey,
					options?.headers,
					options?.env,
				);
				if (!federation)
					assertRequestAuth(model.provider, apiKey, options?.headers);
				let copilotDynamicHeaders: Record<string, string> | undefined;
				if (model.provider === "github-copilot") {
					const hasImages = hasCopilotVisionInput(
						normalizedContext.messages,
					);
					copilotDynamicHeaders = buildCopilotDynamicHeaders({
						messages: normalizedContext.messages,
						hasImages,
					});
				}

				const cacheRetention = resolveCacheRetention(
					options?.cacheRetention,
					options?.env,
				);
				const cacheSessionId =
					cacheRetention === "none" ? undefined : options?.sessionId;
				const created = createClient(
					model,
					apiKey,
					options?.headers,
					options?.fetch,
					copilotDynamicHeaders,
					cacheSessionId,
					federation,
				);
				client = created.client;
				isOAuth = created.isOAuthToken;
			}

			let params = buildParams(model, normalizedContext, isOAuth, options);
			const nextParams = await options?.onPayload?.(params, model);
			if (nextParams !== undefined) {
				params = {
					...(nextParams as MessageCreateParamsStreaming),
					stream: true,
				};
			}

			const requestOptions = buildRequestOptions(options);
			const response = await retryProviderRequest(
				() =>
					client.beta.messages.create(params, requestOptions).asResponse(),
				buildRetryOptions(options),
			);
			await reportResponse(response, model, options);
			stream.push({ type: "start", partial: output });
			const blocks = output.content as StreamingBlock[];
			let lastToolJsonParseAt = 0;
			for await (const event of iterateAnthropicEvents(
				response,
				options?.signal,
				options?.timeoutMs,
			)) {
				await options?.onProviderStreamEvent?.(event, model);
				if (event.type === "message_start") {
					output.responseId = event.message.id;
					const transformations = event.message.input_transformations;
					if (Array.isArray(transformations))
						inputTransformations = transformations;
					const responseModel = event.message.model;
					if (responseModel !== model.id)
						output.responseModel = responseModel;
					const fallbackCost =
						responseModel === model.id
							? undefined
							: model.compat?.allowedFallbackModels?.find(
									(fallback) =>
										fallback.provider === model.provider &&
										fallback.model === responseModel,
								)?.cost;
					usageModel = fallbackCost
						? { ...model, id: responseModel, cost: fallbackCost }
						: model;
					output.usage.input = event.message.usage.input_tokens || 0;
					output.usage.output = event.message.usage.output_tokens || 0;
					output.usage.cacheRead =
						event.message.usage.cache_read_input_tokens || 0;
					output.usage.cacheWrite =
						event.message.usage.cache_creation_input_tokens || 0;
					output.usage.cacheWrite1h =
						event.message.usage.cache_creation
							?.ephemeral_1h_input_tokens || 0;
					output.usage.totalTokens =
						output.usage.input +
						output.usage.output +
						output.usage.cacheRead +
						output.usage.cacheWrite;
					calculateCost(usageModel, output.usage);
				} else if (event.type === "content_block_start") {
					if (event.content_block.type === "fallback") {
						if (output.content.length > 0) {
							throw new Error("Unsupported model fallback");
						}

						continue;
					}

					if (event.content_block.type === "text") {
						const block: StreamingBlock = {
							type: "text",
							text: event.content_block.text ?? "",
							index: event.index,
						};
						output.content.push(block);
						stream.push({
							type: "text_start",
							contentIndex: output.content.length - 1,
							partial: output,
						});
					} else if (event.content_block.type === "thinking") {
						const block: StreamingBlock = {
							type: "thinking",
							thinking: event.content_block.thinking ?? "",
							thinkingSignature: event.content_block.signature ?? "",
							index: event.index,
						};
						output.content.push(block);
						stream.push({
							type: "thinking_start",
							contentIndex: output.content.length - 1,
							partial: output,
						});
					} else if (event.content_block.type === "redacted_thinking") {
						const block: StreamingBlock = {
							type: "thinking",
							thinking: "[Reasoning redacted]",
							thinkingSignature: event.content_block.data,
							redacted: true,
							index: event.index,
						};
						output.content.push(block);
						stream.push({
							type: "thinking_start",
							contentIndex: output.content.length - 1,
							partial: output,
						});
					} else if (event.content_block.type === "tool_use") {
						const block: StreamingBlock = {
							type: "toolCall",
							id: event.content_block.id,
							name: isOAuth
								? fromClaudeCodeName(
										event.content_block.name,
										currentTools,
									)
								: event.content_block.name,
							arguments: (event.content_block.input as JsonObject) ?? {},
							partialJson: "",
							index: event.index,
						};
						output.content.push(block);
						stream.push({
							type: "toolcall_start",
							contentIndex: output.content.length - 1,
							partial: output,
						});
					}
				} else if (event.type === "content_block_delta") {
					if (event.delta.type === "text_delta") {
						const index = blocks.findIndex(
							(b) => b.index === event.index,
						);
						const block = blocks[index];
						if (block && block.type === "text") {
							block.text += event.delta.text;
							stream.push({
								type: "text_delta",
								contentIndex: index,
								delta: event.delta.text,
								partial: output,
							});
						}
					} else if (event.delta.type === "thinking_delta") {
						const index = blocks.findIndex(
							(b) => b.index === event.index,
						);
						const block = blocks[index];
						if (block && block.type === "thinking") {
							block.thinking += event.delta.thinking;
							stream.push({
								type: "thinking_delta",
								contentIndex: index,
								delta: event.delta.thinking,
								partial: output,
							});
						}
					} else if (event.delta.type === "input_json_delta") {
						const index = blocks.findIndex(
							(b) => b.index === event.index,
						);
						const block = blocks[index];
						if (block && block.type === "toolCall") {
							block.partialJson! += event.delta.partial_json;
							const now = Date.now();
							if (
								now - lastToolJsonParseAt >=
								TOOL_JSON_PARSE_INTERVAL_MS
							) {
								lastToolJsonParseAt = now;
								block.arguments = parseStreamingJson(
									block.partialJson!,
								);
							}
							stream.push({
								type: "toolcall_delta",
								contentIndex: index,
								delta: event.delta.partial_json,
								partial: output,
							});
						}
					} else if (event.delta.type === "signature_delta") {
						const index = blocks.findIndex(
							(b) => b.index === event.index,
						);
						const block = blocks[index];
						if (block && block.type === "thinking") {
							block.thinkingSignature = block.thinkingSignature || "";
							block.thinkingSignature += event.delta.signature;
						}
					}
				} else if (event.type === "content_block_stop") {
					const index = blocks.findIndex((b) => b.index === event.index);
					const block = blocks[index];
					if (block) {
						delete block.index;
						if (block.type === "text") {
							stream.push({
								type: "text_end",
								contentIndex: index,
								content: block.text,
								partial: output,
							});
						} else if (block.type === "thinking") {
							stream.push({
								type: "thinking_end",
								contentIndex: index,
								content: block.thinking,
								partial: output,
							});
						} else if (block.type === "toolCall") {
							if (block.partialJson!.length > 0) {
								block.arguments = parseStreamingJson(
									block.partialJson!,
								);
							}

							delete block.partialJson;
							stream.push({
								type: "toolcall_end",
								contentIndex: index,
								toolCall: block,
								partial: output,
							});
						}
					}
				} else if (event.type === "message_delta") {
					const transformations = event.input_transformations;
					if (Array.isArray(transformations))
						inputTransformations = transformations;
					if (event.delta.stop_reason) {
						output.rawStopReason = event.delta.stop_reason;
						const stopReasonResult = mapStopReason(
							event.delta.stop_reason,
							event.delta.stop_details,
						);
						output.stopReason = stopReasonResult.stopReason;
						if (stopReasonResult.errorMessage) {
							output.errorMessage = stopReasonResult.errorMessage;
						}
					}

					if (event.usage) {
						if (event.usage.input_tokens != null) {
							output.usage.input = event.usage.input_tokens;
						}

						if (event.usage.output_tokens != null) {
							output.usage.output = event.usage.output_tokens;
						}

						if (event.usage.cache_read_input_tokens != null) {
							output.usage.cacheRead =
								event.usage.cache_read_input_tokens;
						}

						if (event.usage.cache_creation_input_tokens != null) {
							output.usage.cacheWrite =
								event.usage.cache_creation_input_tokens;
						}

						const cacheCreation = (
							event.usage as BetaMessageDeltaUsage & {
								cache_creation?: {
									ephemeral_1h_input_tokens?: number | null;
								};
							}
						).cache_creation;
						if (cacheCreation?.ephemeral_1h_input_tokens != null) {
							output.usage.cacheWrite1h =
								cacheCreation.ephemeral_1h_input_tokens;
						}

						const thinkingTokens =
							event.usage.output_tokens_details?.thinking_tokens;
						if (thinkingTokens != null) {
							output.usage.reasoning = thinkingTokens;
						}
					}

					output.usage.totalTokens =
						output.usage.input +
						output.usage.output +
						output.usage.cacheRead +
						output.usage.cacheWrite;
					calculateCost(usageModel, output.usage);
				}
			}

			assertStreamFinished(output, options);

			if (inputTransformations && inputTransformations.length > 0) {
				appendAssistantMessageDiagnostic(output, {
					type: "anthropic_input_transformations",
					timestamp: Date.now(),
					details: {
						transformations: inputTransformations.map(
							(transformation) => ({
								type: transformation.type ?? undefined,
								path: transformation.path ?? undefined,
								reason: transformation.reason ?? undefined,
							}),
						),
					},
				});
			}

			stream.push({
				type: "done",
				reason: output.stopReason,
				message: output,
			});
			stream.end();
		} catch (error) {
			for (const block of output.content) {
				delete (block as StreamingBlock).index;
				delete (block as StreamingBlock & { partialJson?: string })
					.partialJson;
			}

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
	"anthropic-messages",
	SimpleStreamOptions
> = (
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): ReplyStream => {
	if (
		!getAnthropicFederation(
			model,
			options?.apiKey,
			options?.headers,
			options?.env,
		)
	) {
		assertRequestAuth(model.provider, options?.apiKey, options?.headers);
	}

	const base = {
		...buildBaseOptions(model, context, options, options?.apiKey),
		toolChoice: options?.toolChoice,
	};
	if (!options?.reasoning) {
		return stream(model, context, {
			...base,
			thinkingEnabled: false,
		});
	}

	if (model.compat?.forceAdaptiveThinking === true) {
		const effort = mapThinkingLevelToEffort(model, options.reasoning);
		return stream(model, context, {
			...base,
			thinkingEnabled: true,
			effort,
		});
	}

	const adjusted = adjustMaxTokensForThinking(
		base.maxTokens,
		model.maxTokens,
		options.reasoning,
		options.thinkingBudgets,
	);
	const maxTokens = clampMaxTokensToContext(
		model,
		context,
		adjusted.maxTokens,
	);
	return stream(model, context, {
		...base,
		maxTokens,
		thinkingEnabled: true,
		thinkingBudgetTokens: Math.min(
			adjusted.thinkingBudget,
			Math.max(0, maxTokens - MIN_ANSWER_TOKENS),
		),
	});
};

async function* iterateAnthropicEvents(
	response: Response,
	signal?: AbortSignal,
	idleTimeoutMs?: number,
): AsyncGenerator<RawMessageStreamEvent> {
	if (!response.body) {
		throw new Error(MISSING_RESPONSE_BODY);
	}

	let sawMessageStart = false;
	let sawMessageEnd = false;
	for await (const sse of iterateSseMessages(
		response.body,
		signal,
		idleTimeoutMs,
	)) {
		if (sse.event === "error") {
			let message = sse.data;
			try {
				const payload = parseJsonWithRepair(sse.data) as {
					error?: { message?: string };
					message?: string;
				};
				message = payload.error?.message ?? payload.message ?? sse.data;
			} catch {
				// bad data
			}
			throw new Error(message);
		}

		if (sse.event && !ANTHROPIC_MESSAGE_EVENTS.has(sse.event)) {
			continue;
		}
		if (sse.data.trim() === "") continue;

		let event: RawMessageStreamEvent;
		try {
			event = parseJsonWithRepair(sse.data) as RawMessageStreamEvent;
		} catch (error) {
			if (!sse.event && !sse.data.trimStart().startsWith("{")) continue;
			throw new Error(`Invalid SSE event: ${thrownMessage(error)}`);
		}

		const errorPayload = event as {
			type?: string;
			error?: { message?: string };
		};
		if (errorPayload.type === "error") {
			throw new Error(errorPayload.error?.message ?? sse.data);
		}
		if (!ANTHROPIC_MESSAGE_EVENTS.has(event.type)) {
			continue;
		}
		if (event.type === "message_start") {
			sawMessageStart = true;
		} else if (event.type === "message_stop") {
			sawMessageEnd = true;
		}

		yield event;
	}

	if (sawMessageStart && !sawMessageEnd) {
		throw new Error("Missing message_stop");
	}
}

// idle timeout

function readWithIdleTimeout(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	idleTimeoutMs: number = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
	signal?: AbortSignal,
): ReturnType<typeof reader.read> {
	if (signal?.aborted) return Promise.reject(new Error(ABORTED_MESSAGE));

	const read = signal
		? raceWithAbortSignal(reader.read(), signal)
		: reader.read();
	if (idleTimeoutMs <= 0) return read;

	let timer: ReturnType<typeof setTimeout> | undefined;
	const idle = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`Idle timeout: ${idleTimeoutMs}ms`)),
			idleTimeoutMs,
		);
	});

	return Promise.race([read, idle]).finally(() => clearTimeout(timer));
}

async function* iterateSseMessages(
	body: ReadableStream<Uint8Array>,
	signal?: AbortSignal,
	idleTimeoutMs?: number,
): AsyncGenerator<ServerSentEvent> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	const state: SseDecoderState = { event: null, data: [], dataChars: 0 };
	let buffer = "";

	try {
		while (true) {
			if (signal?.aborted) {
				throw new Error(ABORTED_MESSAGE);
			}

			const { value, done } = await readWithIdleTimeout(
				reader,
				idleTimeoutMs,
				signal,
			);
			if (done) {
				break;
			}

			buffer += decoder.decode(value, { stream: true });
			assertStreamEventSize(buffer.length);
			let consumed = consumeLine(buffer);
			while (consumed) {
				buffer = consumed.rest;
				const event = decodeSseLine(consumed.line, state);
				if (event) {
					yield event;
				}

				consumed = consumeLine(buffer);
			}
		}

		buffer += decoder.decode();
		assertStreamEventSize(buffer.length);
		let consumed = consumeLine(buffer, true);
		while (consumed) {
			buffer = consumed.rest;
			const event = decodeSseLine(consumed.line, state);
			if (event) {
				yield event;
			}

			consumed = consumeLine(buffer, true);
		}

		if (buffer.length > 0) {
			const event = decodeSseLine(buffer, state);
			if (event) {
				yield event;
			}
		}

		const trailingEvent = flushSseEvent(state);
		if (trailingEvent) {
			yield trailingEvent;
		}
	} finally {
		// best effort
		await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

// build params

function buildParams(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	isOAuthToken: boolean,
	options?: AnthropicOptions,
): MessageCreateParamsStreaming {
	const { cacheControl } = getCacheControl(
		model,
		options?.cacheRetention,
		options?.env,
	);
	const compat = getAnthropicCompat(model);
	const initialSystemMessage = getInitialSystemMessage(context.messages);
	const initialSystemText = initialSystemMessage
		? getSystemMessageText(initialSystemMessage)
		: "";
	const transformedMessages = transformMessages(
		context.messages,
		model,
		normalizeToolCallId,
	);
	const conversationMessages = initialSystemMessage
		? transformedMessages.slice(1)
		: transformedMessages;
	const initialTools = initialSystemMessage?.toolsAdded ?? [];
	const nativeToolChanges =
		compat.supportsMidConvoSystemMessages &&
		compat.supportsMidConvoToolChanges &&
		initialTools.length > 0;
	const addMessageCacheBreakpoints = cacheControl !== undefined;
	const converted = convertMessages(
		conversationMessages,
		isOAuthToken,
		cacheControl,
		compat.allowEmptySignature,
		model.compat?.supportsMidConvoEffort === true
			? model.provider
			: undefined,
		nativeToolChanges
			? (tools) =>
					convertTools(
						tools,
						isOAuthToken,
						compat.supportsEagerToolInputStreaming,
						compat.supportsStrictTools,
					)
			: undefined,
		addMessageCacheBreakpoints,
	);
	const activeEffort = options?.effort;
	const betaFeatures = getBetaFeatures(
		model,
		context,
		isOAuthToken,
		nativeToolChanges,
		options,
	);
	const params: MessageCreateParamsStreaming = {
		model: model.id,
		messages:
			model.compat?.supportsMidConvoEffort === true
				? insertThinkingLevelMessages(converted, activeEffort)
				: converted.messages,
		max_tokens: options?.maxTokens ?? model.maxTokens,
		stream: true,
		...(betaFeatures.length > 0 ? { betas: betaFeatures } : {}),
	};
	if (initialSystemText) {
		params.system = [
			{
				type: "text",
				text: sanitizeSurrogates(initialSystemText),
				...(cacheControl ? { cache_control: cacheControl } : {}),
			},
		];
	}

	if (
		options?.temperature !== undefined &&
		!options?.thinkingEnabled &&
		model.compat?.supportsMidConvoEffort !== true &&
		compat.supportsTemperature
	) {
		params.temperature = options.temperature;
	}

	const toolCacheControl = compat.supportsCacheControlOnTools
		? cacheControl
		: undefined;
	if (nativeToolChanges) {
		params.tools = [
			...convertTools(
				initialTools,
				isOAuthToken,
				compat.supportsEagerToolInputStreaming,
				compat.supportsStrictTools,
				toolCacheControl,
			),
			DEFERRED_TOOL_PLACEHOLDER,
		];
	} else {
		const tools = getCurrentTools(context.messages);
		if (tools.length > 0) {
			params.tools = convertTools(
				tools,
				isOAuthToken,
				compat.supportsEagerToolInputStreaming,
				compat.supportsStrictTools,
				toolCacheControl,
			);
		}
	}

	applyThinkingConfig(params, model, options);

	if (options?.metadata) {
		const userId = options.metadata.user_id;
		if (typeof userId === "string") {
			params.metadata = { user_id: userId };
		}
	}

	if (options?.toolChoice) {
		if (typeof options.toolChoice === "string") {
			params.tool_choice = { type: options.toolChoice };
		} else {
			params.tool_choice = options.toolChoice;
		}
	}

	const allowedFallbackModels = model.compat?.allowedFallbackModels;
	if (allowedFallbackModels && allowedFallbackModels.length > 0) {
		params.fallbacks = allowedFallbackModels.map((fallback) => ({
			model: fallback.model,
		}));
	}

	return params;
}
