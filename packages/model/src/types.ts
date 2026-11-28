// MODEL TYPES -----------------------------------------------------------------

import type { TelemetryContext } from "@huranth/gama-telemetry";
import type { TSchema } from "typebox";
import type { AssistantMessageDiagnostic } from "./utils/diagnostics.ts";
import type { ReplyStream } from "./utils/event-stream.ts";
import type { AnthropicOptions } from "./wire/anthropic-messages.ts";
import type { AzureOpenAIResponsesOptions } from "./wire/azure-openai-responses.ts";
import type { BedrockOptions } from "./wire/bedrock-converse-stream.ts";
import type { GamaMessagesOptions } from "./wire/gama-messages.ts";
import type { GoogleOptions } from "./wire/google-generative-ai.ts";
import type { GoogleVertexOptions } from "./wire/google-vertex.ts";
import type { MistralOptions } from "./wire/mistral-conversations.ts";
import type { OpenAICodexResponsesOptions } from "./wire/openai-codex-responses.ts";
import type { OpenAICompletionsOptions } from "./wire/openai-completions.ts";
import type { OpenAIResponsesOptions } from "./wire/openai-responses.ts";

export type { ReplyStream } from "./utils/event-stream.ts";

// IDS AND OPTIONS -------------------------------------------------------------

export type KnownApi =
	| "openai-completions"
	| "mistral-conversations"
	| "openai-responses"
	| "azure-openai-responses"
	| "openai-codex-responses"
	| "anthropic-messages"
	| "bedrock-converse-stream"
	| "google-generative-ai"
	| "google-vertex"
	| "gama-messages";

// api

export type Api = KnownApi | (string & {});

// image api

export type KnownImageApi = "openrouter-images";

// image api

export type ImageApi = KnownImageApi | (string & {});

// classifier api

export type KnownClassifierApi =
	| "typesafe-system-one"
	| "cloudflare-workers-ai-system-one"
	| "llama-cpp-classify";

// classifier api

export type ClassifierApi = KnownClassifierApi | (string & {});

// known provider

export type KnownProvider =
	| "amazon-bedrock"
	| "ant-ling"
	| "anthropic"
	| "google"
	| "google-vertex"
	| "openai"
	| "azure-openai-responses"
	| "openai-codex"
	| "radius"
	| "typesafe"
	| "nvidia"
	| "deepseek"
	| "github-copilot"
	| "xai"
	| "groq"
	| "cerebras"
	| "openrouter"
	| "vercel-ai-gateway"
	| "zai"
	| "zai-coding-cn"
	| "mistral"
	| "minimax"
	| "minimax-cn"
	| "moonshotai"
	| "moonshotai-cn"
	| "huggingface"
	| "fireworks"
	| "together"
	| "baseten"
	| "opencode"
	| "opencode-go"
	| "kimi-coding"
	| "meta"
	| "cloudflare-workers-ai"
	| "cloudflare-ai-gateway"
	| "qwen-token-plan"
	| "qwen-token-plan-cn"
	| "qwen-token-plan-individual"
	| "xiaomi"
	| "xiaomi-token-plan-cn"
	| "xiaomi-token-plan-ams"
	| "xiaomi-token-plan-sgp";

// provider id

export type ProviderId = KnownProvider | string;

// THINKING --------------------------------------------------------------------

export type ToolChoice = "auto" | "none";

// level

export type ThinkingLevel =
	| "minimal"
	| "low"
	| "medium"
	| "high"
	| "xhigh"
	| "max";

// google level

export type GoogleApiThinkingLevel =
	| "THINKING_LEVEL_UNSPECIFIED"
	| "MINIMAL"
	| "LOW"
	| "MEDIUM"
	| "HIGH";

// resolved level

export type ResolvedGoogleThinkingLevel = Exclude<
	ThinkingLevel,
	"xhigh" | "max"
>;

// model level

export type ModelThinkingLevel = "off" | ThinkingLevel;

// level map

export type ThinkingLevelMap = Partial<
	Record<ModelThinkingLevel, string | null>
>;

// kwarg value

export type ChatTemplateKwargValue =
	| string
	| number
	| boolean
	| null
	| {
			$var: "thinking.enabled" | "thinking.effort" | "thinking.budget";
			omitWhenOff?: boolean;
	  };

// budget field

export type ThinkingTokenBudgetField =
	| "thinking_token_budget"
	| "thinking_budget"
	| "thinking_budget_tokens";

// thinking budgets

export interface ThinkingBudgets {
	minimal?: number;
	low?: number;
	medium?: number;
	high?: number;
}

// cache retention

export type CacheRetention = "none" | "short" | "long";

// prompt cache

export type ModelPromptCache = Partial<
	Record<Exclude<CacheRetention, "none">, number>
>;

// transport

export type Transport = "sse" | "websocket" | "websocket-cached" | "auto";

// OPTIONS ---------------------------------------------------------------------

export type ProviderEnv = Record<string, string>;

// provider headers

export type ProviderHeaders = Record<string, string | null>;

// fetch function

export type FetchFunction = typeof globalThis.fetch;

// session affinity

export type SessionAffinityFormat =
	| "openai"
	| "openai-nosession"
	| "openrouter";

// provider response

export interface ProviderResponse {
	status: number;
	headers: Record<string, string>;
}

// request options

export interface ProviderRequestOptions<TModel = Model<Api>> {
	signal?: AbortSignal;
	telemetryContext?: TelemetryContext;
	apiKey?: string;
	fetch?: FetchFunction;
	env?: ProviderEnv;
	onPayload?: (
		payload: unknown,
		model: TModel,
	) => unknown | undefined | Promise<unknown | undefined>;
	onResponse?: (
		response: ProviderResponse,
		model: TModel,
	) => void | Promise<void>;
	headers?: ProviderHeaders;
	timeoutMs?: number;
	maxRetries?: number;
	maxRetryDelayMs?: number;
}

// stream options

export interface StreamOptions extends ProviderRequestOptions<Model<Api>> {
	onResponse?: (
		response: ProviderResponse,
		model: Model<Api>,
	) => void | Promise<void>;
	onProviderStreamEvent?: (
		data: unknown,
		model: Model<Api>,
	) => void | Promise<void>;
	temperature?: number;
	samplingParams?: Record<string, unknown>;
	maxTokens?: number;
	transport?: Transport;
	cacheRetention?: CacheRetention;
	sessionId?: string;
	promptCacheKey?: string;
	websocketConnectTimeoutMs?: number;
	metadata?: Record<string, unknown>;
}

// provider stream

export type ProviderStreamOptions = StreamOptions & Record<string, unknown>;

// fetch options

export interface DeferredFetchOptions
	extends ProviderRequestOptions<Model<Api>> {
	wait?: number;
}

// cancel options

export type DeferredCancelOptions = ProviderRequestOptions<Model<Api>>;

// options map

export interface ApiOptionsMap {
	"anthropic-messages": AnthropicOptions;
	"openai-completions": OpenAICompletionsOptions;
	"openai-responses": OpenAIResponsesOptions;
	"openai-codex-responses": OpenAICodexResponsesOptions;
	"azure-openai-responses": AzureOpenAIResponsesOptions;
	"google-generative-ai": GoogleOptions;
	"google-vertex": GoogleVertexOptions;
	"mistral-conversations": MistralOptions;
	"bedrock-converse-stream": BedrockOptions;
	"gama-messages": GamaMessagesOptions;
}

// api stream

export type ApiStreamOptions<TApi extends Api> =
	TApi extends keyof ApiOptionsMap
		? ApiOptionsMap[TApi]
		: StreamOptions & Record<string, unknown>;

// STREAMING -------------------------------------------------------------------

export interface ProviderStreams {
	stream(
		model: Model<Api>,
		context: TranscriptContext,
		options?: StreamOptions,
	): ReplyStream;
	streamSimple(
		model: Model<Api>,
		context: TranscriptContext,
		options?: SimpleStreamOptions,
	): ReplyStream;
	fetchDeferred?(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: DeferredFetchOptions,
	): ReplyStream;
	cancelDeferred?(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: DeferredCancelOptions,
	): Promise<void>;
}

// provider images

export interface ProviderImages {
	generateImages(
		model: ImageModel<ImageApi>,
		context: ImagesContext,
		options?: ImagesOptions,
	): Promise<AssistantImages>;
}

// provider classifier

export interface ProviderClassifier {
	classify(
		model: ClassifierModel<ClassifierApi>,
		context: ClassifierContext,
		options?: ClassifierOptions,
	): Promise<ClassifierResult>;
}

// classifier options

export interface ClassifierOptions
	extends ProviderRequestOptions<ClassifierModel<ClassifierApi>> {
	temperature?: number;
}

// images options

export interface ImagesOptions
	extends ProviderRequestOptions<ImageModel<ImageApi>> {
	metadata?: Record<string, unknown>;
}

// provider images

export type ProviderImagesOptions = ImagesOptions & Record<string, unknown>;

// fallback model

export interface AnthropicAllowedFallbackModel {
	provider: ProviderId;
	model: string;
	cost: ModelCost;
}

// simple stream

export interface SimpleStreamOptions extends StreamOptions {
	toolChoice?: ToolChoice;
	reasoning?: ThinkingLevel;
	deferred?: boolean | { window?: "15m" | "1h" | "24h" };
	thinkingBudgets?: ThinkingBudgets;
}

// stream function

export type StreamFunction<
	TApi extends Api = Api,
	TOptions extends StreamOptions = StreamOptions,
> = (
	model: Model<TApi>,
	context: TranscriptContext,
	options?: TOptions,
) => ReplyStream;

// images function

export type ImagesFunction<TOptions extends ImagesOptions = ImagesOptions> = (
	model: ImageModel<ImageApi>,
	context: ImagesContext,
	options?: TOptions,
) => Promise<AssistantImages>;

// classifier function

export type ClassifierFunction<
	TOptions extends ClassifierOptions = ClassifierOptions,
> = (
	model: ClassifierModel<ClassifierApi>,
	context: ClassifierContext,
	options?: TOptions,
) => Promise<ClassifierResult>;

// signature v1

export interface TextSignatureV1 {
	v: 1;
	id: string;
	phase?: "commentary" | "done";
}

// MESSAGES --------------------------------------------------------------------

export interface TextContent {
	type: "text";
	text: string;
	textSignature?: string;
}

// thinking content

export interface ThinkingContent {
	type: "thinking";
	thinking: string;
	thinkingSignature?: string;
	redacted?: boolean;
}

// image content

export interface ImageContent {
	type: "image";
	data: string;
	mimeType: string;
}

// tool call

export interface ToolCall {
	type: "toolCall";
	id: string;
	name: string;
	arguments: JsonObject;
	thoughtSignature?: string;
	namespace?: string;
}

// usage

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cacheWrite1h?: number;
	reasoning?: number;
	totalTokens: number;
	cost: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
	};
}

// empty usage

export function createEmptyUsage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

// stop reason

export type StopReason =
	| "pending"
	| "stop"
	| "length"
	| "toolUse"
	| "error"
	| "aborted"
	| "deferred";

// JSON ------------------------------------------------------------------------

export type JsonValue =
	| null
	| boolean
	| number
	| string
	| readonly JsonValue[]
	| JsonObject;

// json object

export type JsonObject = { [key: string]: JsonValue };

// is any

type IsAny<T> = 0 extends 1 & T ? true : false;

// json value

type IsExactlyJsonValue<T> = [T] extends [JsonValue]
	? [JsonValue] extends [T]
		? true
		: false
	: false;

// json property

type IsJsonProperty<T> = IsAny<T> extends true
	? false
	: unknown extends T
		? false
		: [Exclude<T, undefined>] extends [never]
			? true
			: IsJsonCompatible<Exclude<T, undefined>>;

// json keys

type InvalidJsonKeys<T extends object> = {
	[TKey in keyof T]-?: TKey extends string | number
		? IsJsonProperty<T[TKey]> extends true
			? never
			: TKey
		: TKey;
}[keyof T];

// json compatible

type IsJsonCompatible<T> = IsAny<T> extends true
	? false
	: unknown extends T
		? false
		: IsExactlyJsonValue<T> extends true
			? true
			: T extends null | boolean | number | string
				? true
				: T extends undefined
					? false
					: T extends readonly (infer TItem)[]
						? IsJsonCompatible<TItem>
						: T extends (...args: never[]) => unknown
							? false
							: T extends object
								? [InvalidJsonKeys<T>] extends [never]
									? true
									: false
								: false;

// json representation

export type JsonRepresentation<T> = IsAny<T> extends true
	? JsonValue
	: unknown extends T
		? JsonValue
		: [T] extends [JsonValue]
			? T
			: T extends readonly unknown[]
				? {
						[TKey in keyof T]: JsonRepresentation<
							Exclude<T[TKey], undefined>
						>;
					}
				: T extends object
					? {
							[TKey in keyof T]: JsonRepresentation<
								Exclude<T[TKey], undefined>
							>;
						}
					: never;

// DEFERRED --------------------------------------------------------------------

export interface DeferredHandle {
	provider: string;
	modelId: string;
	api: string;
	id: string;
	expiresAt?: number;
	pollAfterMs?: number;
	data?: JsonValue;
}

// system message

export interface SystemMessage {
	role: "system";
	content: string | TextContent[];
	sections?: Record<string, string | null>;
	toolsAdded?: Tool[];
	toolsRemoved?: ToolReference[];
	timestamp: number;
}

// user message

export interface UserMessage {
	role: "user";
	content: string | (TextContent | ImageContent)[];
	timestamp: number;
	steering?: boolean;
}

// assistant message

export interface AssistantMessage {
	role: "assistant";
	content: (TextContent | ThinkingContent | ToolCall)[];
	api: Api;
	provider: ProviderId;
	model: string;
	responseModel?: string;
	responseId?: string;
	providerThinkingLevel?: string;
	textPhaseAware?: boolean;
	thinkingLevel?: ModelThinkingLevel;
	diagnostics?: AssistantMessageDiagnostic[];
	usage: Usage;
	stopReason: StopReason;
	deferred?: DeferredHandle;
	errorMessage?: string;
	rawStopReason?: string;
	endTurn?: boolean;
	timestamp: number;
	promptHash?: string;
	promptPrefixHash?: string;
	promptMessages?: number;
}

// empty message

export function createEmptyAssistantMessage<T extends Api>(
	model: Model<T>,
): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: createEmptyUsage(),
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

// call record

export interface NestedToolCallRecord {
	id: string;
	name: string;
	arguments?: JsonObject;
	argumentsBytes?: number;
	status: "ok" | "error" | "unfinished";
	durationMs?: number;
	error?: string;
}

// tool calls

export interface NestedToolCalls {
	calls: NestedToolCallRecord[];
	complete: boolean;
}

// result message

export type ToolResultMessage<TDetails = JsonValue> =
	IsJsonCompatible<TDetails> extends true
		? {
				role: "toolResult";
				toolCallId: string;
				toolName: string;
				content: (TextContent | ImageContent)[];
				details?: JsonRepresentation<TDetails>;
				usage?: Usage;
				nestedCalls?: NestedToolCalls;
				isError: boolean;
				timestamp: number;
			}
		: never;

// message

export type Message =
	| SystemMessage
	| UserMessage
	| AssistantMessage
	| ToolResultMessage;

// IMAGES ----------------------------------------------------------------------

export type ImagesInputContent = TextContent | ImageContent;

// output content

export type ImagesOutputContent = TextContent | ImageContent;

// images context

export interface ImagesContext {
	input: ImagesInputContent[];
}

// images reason

export type ImagesStopReason = "stop" | "error" | "aborted";

// assistant images

export interface AssistantImages {
	api: ImageApi;
	provider: ProviderId;
	model: string;
	output: ImagesOutputContent[];
	responseId?: string;
	usage?: Usage;
	stopReason: ImagesStopReason;
	errorMessage?: string;
	timestamp: number;
}

// CLASSIFIER ------------------------------------------------------------------

export interface ClassifierChoiceQuestion {
	type: "choice";
	instructions: string;
	criteria: Record<string, string>;
}

// score question

export interface ClassifierScoreQuestion {
	type: "score";
	instructions: string;
	criteria: string[];
}

// bool question

export interface ClassifierBoolQuestion {
	type: "bool";
	instructions: string;
	criteria: { true: string; false: string };
}

// classifier question

export type ClassifierQuestion =
	| ClassifierChoiceQuestion
	| ClassifierScoreQuestion
	| ClassifierBoolQuestion;

// classifier context

export interface ClassifierContext {
	state: JsonObject;
	questions: Record<string, ClassifierQuestion>;
}

// choice answer

export interface ClassifierChoiceAnswer {
	type: "choice";
	choice: string;
	probabilities: Record<string, number>;
	confidence: number;
}

// score answer

export interface ClassifierScoreAnswer {
	type: "score";
	score: number;
	confidence: number;
}

// bool answer

export interface ClassifierBoolAnswer {
	type: "bool";
	probability: number;
}

// classifier answer

export type ClassifierAnswer =
	| ClassifierChoiceAnswer
	| ClassifierScoreAnswer
	| ClassifierBoolAnswer;

// classifier reason

export type ClassifierStopReason = "stop" | "error" | "aborted";

// classifier result

export interface ClassifierResult {
	api: ClassifierApi;
	provider: ProviderId;
	model: string;
	answers: Record<string, ClassifierAnswer>;
	usage?: Usage;
	stopReason: ClassifierStopReason;
	errorMessage?: string;
	timestamp: number;
}

// grammar format

export type GrammarFormat = "openai_lark" | "openai_regex";

// grammar variants

export type GrammarVariants = Partial<Record<GrammarFormat, string>>;

// sampling config

export type ConstrainedSamplingConfig =
	| {
			type: "json_schema";
			strict: "prefer" | "require";
	  }
	| {
			type: "grammar";
			variants: GrammarVariants;
	  };

// TOOLS -----------------------------------------------------------------------

export interface Tool<TParameters extends TSchema = TSchema> {
	name: string;
	description: string;
	parameters: TParameters;
	constrainedSampling?: false | ConstrainedSamplingConfig;
}

// tool reference

export interface ToolReference {
	name: string;
}

// context

export interface Context {
	systemPrompt?: string;
	messages: Message[];
	tools?: Tool[];
}

// transcript context

export type TranscriptContext = {
	messages: Message[];
	readonly [transcriptContextBrand]: true;
};

// message event

export type AssistantMessageEvent =
	| { type: "start"; partial: AssistantMessage }
	| { type: "text_start"; contentIndex: number; partial: AssistantMessage }
	| {
			type: "text_delta";
			contentIndex: number;
			delta: string;
			partial: AssistantMessage;
	  }
	| {
			type: "text_end";
			contentIndex: number;
			content: string;
			partial: AssistantMessage;
	  }
	| { type: "thinking_start"; contentIndex: number; partial: AssistantMessage }
	| {
			type: "thinking_delta";
			contentIndex: number;
			delta: string;
			partial: AssistantMessage;
	  }
	| {
			type: "thinking_end";
			contentIndex: number;
			content: string;
			partial: AssistantMessage;
	  }
	| { type: "toolcall_start"; contentIndex: number; partial: AssistantMessage }
	| {
			type: "toolcall_delta";
			contentIndex: number;
			delta: string;
			partial: AssistantMessage;
	  }
	| {
			type: "toolcall_end";
			contentIndex: number;
			toolCall: ToolCall;
			partial: AssistantMessage;
	  }
	| {
			type: "done";
			reason: Extract<
				StopReason,
				"stop" | "length" | "toolUse" | "deferred"
			>;
			message: AssistantMessage;
	  }
	| {
			type: "error";
			reason: Extract<StopReason, "aborted" | "error">;
			error: AssistantMessage;
	  };

// COMPAT ----------------------------------------------------------------------

export interface OpenAICompletionsCompat {
	supportsStore?: boolean;
	supportsDeveloperRole?: boolean;
	supportsReasoningEffort?: boolean;
	supportsUsageInStreaming?: boolean;
	supportsFinishReason?: boolean;
	maxTokensField?: "max_completion_tokens" | "max_tokens";
	requiresToolResultName?: boolean;
	requiresAssistantAfterToolResult?: boolean;
	requiresThinkingAsText?: boolean;
	requiresReasoningContentOnAssistantMessages?: boolean;
	thinkingFormat?:
		| "openai"
		| "openrouter"
		| "deepseek"
		| "together"
		| "baseten"
		| "zai"
		| "qwen"
		| "chat-template"
		| "qwen-chat-template"
		| "string-thinking"
		| "ant-ling";
	chatTemplateKwargs?: Record<string, ChatTemplateKwargValue>;
	chatTemplateArgs?: Record<string, ChatTemplateKwargValue>;
	openRouterRouting?: OpenRouterRouting;
	vercelGatewayRouting?: VercelGatewayRouting;
	zaiToolStream?: boolean;
	thinkingTokenBudgetField?: ThinkingTokenBudgetField;
	supportsThinkingTokenBudget?: boolean;
	supportsOpenAIGrammarTools?: boolean;
	supportsMidConvoSystemMessages?: boolean;
	supportsMidConvoToolAdditions?: boolean;
	supportsStrictMode?: boolean;
	cacheControlFormat?: "anthropic" | "none";
	supportsExplicitPromptCacheMode?: boolean;
	sendSessionAffinityHeaders?: boolean;
	sessionAffinityFormat?: SessionAffinityFormat;
	supportsLongCacheRetention?: boolean;
	sendPromptCacheKey?: boolean;
	vllmPriority?: number;
}

// airesponses compat

export interface OpenAIResponsesCompat {
	priorityServiceTierMultiplier?: number;
	supportsDeveloperRole?: boolean;
	supportsMidConvoSystemMessages?: boolean;
	sessionAffinityFormat?: SessionAffinityFormat;
	supportsLongCacheRetention?: boolean;
	supportsStrictMode?: boolean;
	supportsOpenAIGrammarTools?: boolean;
	supportsAdditionalTools?: boolean;
	supportsToolSearch?: boolean;
	supportsExplicitPromptCacheMode?: boolean;
	supportsMaxOutputTokens?: boolean;
}

// messages compat

export interface AnthropicMessagesCompat {
	supportsEagerToolInputStreaming?: boolean;
	supportsLongCacheRetention?: boolean;
	sendSessionAffinityHeaders?: boolean;
	sessionAffinityFormat?: "openrouter";
	supportsCacheControlOnTools?: boolean;
	supportsTemperature?: boolean;
	forceAdaptiveThinking?: boolean;
	allowEmptySignature?: boolean;
	supportsStrictTools?: boolean;
	supportsMidConvoEffort?: boolean;
	supportsMidConvoSystemMessages?: boolean;
	supportsMidConvoToolChanges?: boolean;
	allowedFallbackModels?: AnthropicAllowedFallbackModel[];
}

// bedrock compat

export interface BedrockCompat {
	supportsStrictMode?: boolean;
	supportsAdaptiveThinking?: boolean;
	supportsNativeXhighEffort?: boolean;
	supportsThinkingBlockBinding?: boolean;
	supportsThinkingSignature?: boolean;
}

// conversations compat

export interface MistralConversationsCompat {
	supportsMidConvoSystemMessages?: boolean;
}

// router routing

export interface OpenRouterRouting {
	allow_fallbacks?: boolean;
	require_parameters?: boolean;
	data_collection?: "deny" | "allow";
	zdr?: boolean;
	enforce_distillable_text?: boolean;
	order?: string[];
	only?: string[];
	ignore?: string[];
	quantizations?: string[];
	sort?:
		| string
		| {
				by?: string;
				partition?: string | null;
		  };
	max_price?: {
		prompt?: number | string;
		completion?: number | string;
		image?: number | string;
		audio?: number | string;
		request?: number | string;
	};
	preferred_min_throughput?:
		| number
		| {
				p50?: number;
				p75?: number;
				p90?: number;
				p99?: number;
		  };
	preferred_max_latency?:
		| number
		| {
				p50?: number;
				p75?: number;
				p90?: number;
				p99?: number;
		  };
}

// gateway routing

export interface VercelGatewayRouting {
	only?: string[];
	order?: string[];
}

// MODELS ----------------------------------------------------------------------

export interface ModelCostRates {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

// cost tier

export interface ModelCostTier extends ModelCostRates {
	inputTokensAbove: number;
}

// model cost

export interface ModelCost extends ModelCostRates {
	tiers?: ModelCostTier[];
}

// resize options

export interface ModelImageResizeOptions {
	maxWidth?: number;
	maxHeight?: number;
	maxBytes?: number;
	jpegQuality?: number;
}

// image limits

export interface ModelImageInputLimits {
	resize?: ModelImageResizeOptions;
	maxPerMessage?: number;
	maxPerRequest?: number;
}

// input limits

export interface ModelInputLimits {
	maxRequestBytes?: number;
	images?: ModelImageInputLimits;
}

// token estimate

export interface ModelTokenEstimate {
	charsPerToken?: number;
	imageChars?: number;
	imageTokens?: number;
}

// MODELS ----------------------------------------------------------------------

export interface BaseModel<TApi extends string> {
	id: string;
	name: string;
	api: TApi;
	provider: ProviderId;
	baseUrl: string;
	input: ("text" | "image")[];
	inputLimits?: ModelInputLimits;
	cost: ModelCost;
	headers?: Record<string, string>;
	tokenEstimate?: number | ModelTokenEstimate;
}

// model

export interface Model<TApi extends Api> extends BaseModel<TApi> {
	type?: "chat";
	reasoning: boolean;
	thinkingLevelMap?: ThinkingLevelMap;
	thinkingLevelMode?: "level" | "budget";
	promptCache?: ModelPromptCache;
	contextWindow: number;
	maxTokens: number;
	samplingParams?: Record<string, unknown>;
	compat?: TApi extends "openai-completions"
		? OpenAICompletionsCompat
		: TApi extends
					| "openai-responses"
					| "azure-openai-responses"
					| "openai-codex-responses"
			? OpenAIResponsesCompat
			: TApi extends "anthropic-messages"
				? AnthropicMessagesCompat
				: TApi extends "bedrock-converse-stream"
					? BedrockCompat
					: TApi extends "mistral-conversations"
						? MistralConversationsCompat
						: never;
}

// image model

export interface ImageModel<TApi extends ImageApi> extends BaseModel<TApi> {
	type: "image";
	output: ("text" | "image")[];
}

// classifier model

export interface ClassifierModel<TApi extends ClassifierApi>
	extends BaseModel<TApi> {
	type: "classifier";
	contextWindow: number;
}

// type map

export interface ModelTypeMap {
	chat: Model<Api>;
	image: ImageModel<ImageApi>;
	classifier: ClassifierModel<ClassifierApi>;
}

// model type

export type ModelType = keyof ModelTypeMap;

// any model

export type AnyModel = ModelTypeMap[ModelType];

declare const transcriptContextBrand: unique symbol;
