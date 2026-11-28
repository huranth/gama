// FAUX ------------------------------------------------------------------------

import { createProvider, type Provider } from "../registry.ts";
import type {
	AssistantMessage,
	DeferredCancelOptions,
	DeferredFetchOptions,
	DeferredHandle,
	ImageContent,
	Message,
	Model,
	ReplyStream,
	SimpleStreamOptions,
	StreamFunction,
	StreamOptions,
	TextContent,
	ThinkingContent,
	ToolCall,
	ToolResultMessage,
	TranscriptContext,
} from "../types.ts";
import { createEmptyUsage } from "../types.ts";
import { ABORTED_MESSAGE } from "../utils/abort.ts";
import { thrownMessage } from "../utils/diagnostics.ts";
import { NO_STOP_REASON } from "../utils/error-body.ts";
import { CHARS_PER_TOKEN } from "../utils/estimate.ts";
import { createReplyStream } from "../utils/event-stream.ts";
import { getSystemMessageText } from "../utils/text.ts";

// TYPES -----------------------------------------------------------------------

export interface FauxModelDefinition {
	id: string;
	name?: string;
	reasoning?: boolean;
	input?: ("text" | "image")[];
	inputLimits?: Model<string>["inputLimits"];
	cost?: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
	};
	contextWindow?: number;
	maxTokens?: number;
}

// content block

export type FauxContentBlock = TextContent | ThinkingContent | ToolCall;

// provider state

export interface FauxProviderState {
	callCount: number;
	deferredFetchCount: number;
	cancelledDeferred: DeferredHandle[];
}

// response factory

export type FauxResponseFactory = (
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	state: FauxProviderState,
	model: Model<string>,
) => AssistantMessage | Promise<AssistantMessage>;

// response step

export type FauxResponseStep = AssistantMessage | FauxResponseFactory;

// provider options

export interface RegisterFauxProviderOptions {
	api?: string;
	provider?: string;
	models?: FauxModelDefinition[];
	deferred?: {
		pendingFetches?: number;
		pollAfterMs?: number;
	};
	tokensPerSecond?: number;
	tokenSize?: {
		min?: number;
		max?: number;
	};
}

// provider registration

export interface FauxProviderRegistration {
	api: string;
	models: [Model<string>, ...Model<string>[]];
	getModel(): Model<string>;
	getModel(modelId: string): Model<string> | undefined;
	state: FauxProviderState;
	setResponses: (responses: FauxResponseStep[]) => void;
	appendResponses: (responses: FauxResponseStep[]) => void;
	getPendingResponseCount: () => number;
	unregister: () => void;
}

// faux provider

export interface FauxProviderHandle {
	provider: Provider;
	api: string;
	models: [Model<string>, ...Model<string>[]];
	getModel(): Model<string>;
	getModel(modelId: string): Model<string> | undefined;
	state: FauxProviderState;
	setResponses: (responses: FauxResponseStep[]) => void;
	appendResponses: (responses: FauxResponseStep[]) => void;
	getPendingResponseCount: () => number;
}

// CONSTANTS -------------------------------------------------------------------

const DEFAULT_API = "faux";

const DEFAULT_PROVIDER = "faux";

const DEFAULT_MODEL_ID = "faux-1";

const DEFAULT_MODEL_NAME = "Faux Model";

const DEFAULT_BASE_URL = "http://localhost:0";

const DEFAULT_CONTEXT_WINDOW = 128_000;

const DEFAULT_MAX_TOKENS = 16_384;

const DEFAULT_MIN_TOKEN_SIZE = 3;

const DEFAULT_MAX_TOKEN_SIZE = 5;

// BUILDERS --------------------------------------------------------------------

export function fauxText(text: string): TextContent {
	return { type: "text", text };
}

// faux thinking

export function fauxThinking(thinking: string): ThinkingContent {
	return { type: "thinking", thinking };
}

// HELPERS ---------------------------------------------------------------------

function estimateTokens(text: string): number {
	return Math.ceil(text.length / CHARS_PER_TOKEN);
}

// random id

function randomId(prefix: string): string {
	return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
}

// result text

function toolResultToText(message: ToolResultMessage): string {
	return [
		message.toolName,
		...message.content.map((block) => contentToText([block])),
	].join("\n");
}

// serialize context

function serializeContext(context: TranscriptContext): string {
	return context.messages
		.map((message) => `${message.role}:${messageToText(message)}`)
		.join("\n\n");
}

// MESSAGES --------------------------------------------------------------------

function createDeferredMessage(
	model: Model<string>,
	handle: DeferredHandle,
): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: createEmptyUsage(),
		stopReason: "deferred",
		deferred: handle,
		timestamp: Date.now(),
	};
}

// error message

function createErrorMessage(
	error: unknown,
	api: string,
	provider: string,
	modelId: string,
): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api,
		provider,
		model: modelId,
		usage: createEmptyUsage(),
		stopReason: "error",
		errorMessage: thrownMessage(error),
		timestamp: Date.now(),
	};
}

// aborted message

function createAbortedMessage(partial: AssistantMessage): AssistantMessage {
	return {
		...partial,
		stopReason: "aborted",
		errorMessage: ABORTED_MESSAGE,
		timestamp: Date.now(),
	};
}

// abort stream

function abortStream(stream: ReplyStream, partial: AssistantMessage): void {
	const aborted = createAbortedMessage(partial);

	stream.push({ type: "error", reason: "aborted", error: aborted });
	stream.end(aborted);
}

// API -------------------------------------------------------------------------

export function fauxToolCall(
	name: string,
	arguments_: ToolCall["arguments"],
	options: { id?: string } = {},
): ToolCall {
	return {
		type: "toolCall",
		id: options.id ?? randomId("tool"),
		name,
		arguments: arguments_,
	};
}

// assistant content

function normalizeFauxAssistantContent(
	content: string | FauxContentBlock | FauxContentBlock[],
): FauxContentBlock[] {
	if (typeof content === "string") {
		return [fauxText(content)];
	}
	return Array.isArray(content) ? content : [content];
}

// assistant message

export function fauxAssistantMessage(
	content: string | FauxContentBlock | FauxContentBlock[],
	options: {
		stopReason?: AssistantMessage["stopReason"];
		deferred?: DeferredHandle;
		errorMessage?: string;
		responseId?: string;
		timestamp?: number;
	} = {},
): AssistantMessage {
	return {
		role: "assistant",
		content: normalizeFauxAssistantContent(content),
		api: DEFAULT_API,
		provider: DEFAULT_PROVIDER,
		model: DEFAULT_MODEL_ID,
		usage: createEmptyUsage(),
		stopReason: options.stopReason ?? "stop",
		...(options.deferred === undefined ? {} : { deferred: options.deferred }),
		...(options.errorMessage === undefined
			? {}
			: { errorMessage: options.errorMessage }),
		...(options.responseId === undefined
			? {}
			: { responseId: options.responseId }),
		timestamp: options.timestamp ?? Date.now(),
	};
}

// token size

function splitStringByTokenSize(
	text: string,
	minTokenSize: number,
	maxTokenSize: number,
): string[] {
	const chunks: string[] = [];
	let index = 0;
	while (index < text.length) {
		const tokenSize =
			minTokenSize +
			Math.floor(Math.random() * (maxTokenSize - minTokenSize + 1));
		const charSize = Math.max(1, tokenSize * CHARS_PER_TOKEN);

		chunks.push(text.slice(index, index + charSize));
		index += charSize;
	}
	return chunks.length > 0 ? chunks : [""];
}

// clone message

function cloneMessage(
	message: AssistantMessage,
	api: string,
	provider: string,
	modelId: string,
): AssistantMessage {
	const cloned = structuredClone(message);
	return {
		...cloned,
		api,
		provider,
		model: modelId,
		timestamp: cloned.timestamp ?? Date.now(),
		usage: cloned.usage ?? createEmptyUsage(),
	};
}

// prefix length

function commonPrefixLength(a: string, b: string): number {
	const length = Math.min(a.length, b.length);
	let index = 0;
	while (index < length && a[index] === b[index]) {
		index++;
	}
	return index;
}

// schedule chunk

function scheduleChunk(
	chunk: string,
	tokensPerSecond: number | undefined,
): Promise<void> {
	if (!tokensPerSecond || tokensPerSecond <= 0) {
		return new Promise((resolve) => queueMicrotask(resolve));
	}
	const delayMs = (estimateTokens(chunk) / tokensPerSecond) * 1000;
	return new Promise((resolve) => setTimeout(resolve, delayMs));
}

// TEXT ------------------------------------------------------------------------

function contentToText(
	content: string | Array<TextContent | ImageContent>,
): string {
	if (typeof content === "string") {
		return content;
	}
	return content
		.map((block) => {
			if (block.type === "text") {
				return block.text;
			}
			return `[image:${block.mimeType}:${block.data.length}]`;
		})
		.join("\n");
}

// content text

function assistantContentToText(
	content: Array<TextContent | ThinkingContent | ToolCall>,
): string {
	return content
		.map((block) => {
			if (block.type === "text") {
				return block.text;
			}
			if (block.type === "thinking") {
				return block.thinking;
			}
			return `${block.name}:${JSON.stringify(block.arguments)}`;
		})
		.join("\n");
}

// CACHE -----------------------------------------------------------------------

function withUsageEstimate(
	message: AssistantMessage,
	context: TranscriptContext,
	options: StreamOptions | undefined,
	promptCache: Map<string, string>,
): AssistantMessage {
	const promptText = serializeContext(context);
	const promptTokens = estimateTokens(promptText);
	const outputTokens = estimateTokens(assistantContentToText(message.content));

	let input = promptTokens;
	let cacheRead = 0;
	let cacheWrite = 0;

	const sessionId = options?.sessionId;

	if (sessionId && options?.cacheRetention !== "none") {
		const previousPrompt = promptCache.get(sessionId);
		if (previousPrompt) {
			const cachedChars = commonPrefixLength(previousPrompt, promptText);
			cacheRead = estimateTokens(previousPrompt.slice(0, cachedChars));
			cacheWrite = estimateTokens(promptText.slice(cachedChars));
			input = Math.max(0, promptTokens - cacheRead - cacheWrite);
		} else {
			cacheWrite = promptTokens;
			input = 0;
		}
		promptCache.set(sessionId, promptText);
	}

	return {
		...message,
		usage: {
			input,
			output: outputTokens,
			cacheRead,
			cacheWrite,
			totalTokens: input + outputTokens + cacheRead + cacheWrite,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
}

// message text

function messageToText(message: Message): string {
	if (message.role === "system") {
		return [
			getSystemMessageText(message),
			...(message.toolsRemoved?.map(
				(tool) => `tool-:${JSON.stringify(tool)}`,
			) ?? []),
			...(message.toolsAdded?.map(
				(tool) => `tool+:${JSON.stringify(tool)}`,
			) ?? []),
		]
			.filter((part) => part.length > 0)
			.join("\n");
	}
	if (message.role === "user") {
		return contentToText(message.content);
	}
	if (message.role === "assistant") {
		return assistantContentToText(message.content);
	}
	return toolResultToText(message);
}

// STREAMING -------------------------------------------------------------------

async function streamWithDeltas(
	stream: ReplyStream,
	message: AssistantMessage,
	minTokenSize: number,
	maxTokenSize: number,
	tokensPerSecond: number | undefined,
	signal: AbortSignal | undefined,
): Promise<void> {
	const partial: AssistantMessage = {
		...message,
		content: [],
		stopReason: "pending",
	};

	if (signal?.aborted) {
		abortStream(stream, partial);
		return;
	}

	stream.push({ type: "start", partial: { ...partial } });

	for (let index = 0; index < message.content.length; index++) {
		if (signal?.aborted) {
			abortStream(stream, partial);
			return;
		}

		const block = message.content[index];

		if (block.type === "thinking") {
			const target: ThinkingContent = { type: "thinking", thinking: "" };

			partial.content = [...partial.content, target];
			stream.push({
				type: "thinking_start",
				contentIndex: index,
				partial: { ...partial },
			});

			for (const chunk of splitStringByTokenSize(
				block.thinking,
				minTokenSize,
				maxTokenSize,
			)) {
				await scheduleChunk(chunk, tokensPerSecond);

				if (signal?.aborted) {
					abortStream(stream, partial);
					return;
				}

				target.thinking += chunk;
				stream.push({
					type: "thinking_delta",
					contentIndex: index,
					delta: chunk,
					partial: { ...partial },
				});
			}

			stream.push({
				type: "thinking_end",
				contentIndex: index,
				content: block.thinking,
				partial: { ...partial },
			});
			continue;
		}

		if (block.type === "text") {
			const target: TextContent = { type: "text", text: "" };

			partial.content = [...partial.content, target];
			stream.push({
				type: "text_start",
				contentIndex: index,
				partial: { ...partial },
			});

			for (const chunk of splitStringByTokenSize(
				block.text,
				minTokenSize,
				maxTokenSize,
			)) {
				await scheduleChunk(chunk, tokensPerSecond);

				if (signal?.aborted) {
					abortStream(stream, partial);
					return;
				}

				target.text += chunk;
				stream.push({
					type: "text_delta",
					contentIndex: index,
					delta: chunk,
					partial: { ...partial },
				});
			}

			stream.push({
				type: "text_end",
				contentIndex: index,
				content: block.text,
				partial: { ...partial },
			});
			continue;
		}

		const target: ToolCall = {
			type: "toolCall",
			id: block.id,
			name: block.name,
			arguments: {},
		};

		partial.content = [...partial.content, target];
		stream.push({
			type: "toolcall_start",
			contentIndex: index,
			partial: { ...partial },
		});

		const argsJson = JSON.stringify(block.arguments);
		const chunks = splitStringByTokenSize(
			argsJson,
			minTokenSize,
			maxTokenSize,
		);

		for (const chunk of chunks) {
			await scheduleChunk(chunk, tokensPerSecond);

			if (signal?.aborted) {
				abortStream(stream, partial);
				return;
			}

			stream.push({
				type: "toolcall_delta",
				contentIndex: index,
				delta: chunk,
				partial: { ...partial },
			});
		}

		target.arguments = block.arguments;

		stream.push({
			type: "toolcall_end",
			contentIndex: index,
			toolCall: block,
			partial: { ...partial },
		});
	}

	if (message.stopReason === "pending") {
		throw new Error(NO_STOP_REASON);
	}

	if (message.stopReason === "error" || message.stopReason === "aborted") {
		stream.push({
			type: "error",
			reason: message.stopReason,
			error: message,
		});
		stream.end(message);
		return;
	}

	stream.push({ type: "done", reason: message.stopReason, message });
	stream.end(message);
}

// PROVIDER --------------------------------------------------------------------

export function fauxProvider(
	options: RegisterFauxProviderOptions = {},
): FauxProviderHandle {
	const core = createFauxCore(options);
	const provider = createProvider({
		id: core.provider,
		auth: { apiKey: { name: "Faux", resolve: async () => ({ auth: {} }) } },
		models: core.models,
		api: {
			stream: core.stream,
			streamSimple: core.streamSimple,
			fetchDeferred: core.fetchDeferred,
			cancelDeferred: core.cancelDeferred,
		},
	});
	return {
		provider,
		api: core.api,
		models: core.models,
		getModel: core.getModel,
		state: core.state,
		setResponses: core.setResponses,
		appendResponses: core.appendResponses,
		getPendingResponseCount: core.getPendingResponseCount,
	};
}

// faux core

export function createFauxCore(options: RegisterFauxProviderOptions) {
	const api = options.api ?? randomId(DEFAULT_API);
	const provider = options.provider ?? DEFAULT_PROVIDER;

	const minTokenSize = Math.max(
		1,
		Math.min(
			options.tokenSize?.min ?? DEFAULT_MIN_TOKEN_SIZE,
			options.tokenSize?.max ?? DEFAULT_MAX_TOKEN_SIZE,
		),
	);
	const maxTokenSize = Math.max(
		minTokenSize,
		options.tokenSize?.max ?? DEFAULT_MAX_TOKEN_SIZE,
	);
	let pendingResponses: FauxResponseStep[] = [];
	const tokensPerSecond = options.tokensPerSecond;
	const state: FauxProviderState = {
		callCount: 0,
		deferredFetchCount: 0,
		cancelledDeferred: [],
	};
	const promptCache = new Map<string, string>();

	const deferredResponses = new Map<
		string,
		{
			handle: DeferredHandle;
			step: FauxResponseStep;
			context: TranscriptContext;
			options: SimpleStreamOptions | undefined;
			model: Model<string>;
			pendingFetches: number;
			cancelled: boolean;
			final?: AssistantMessage;
		}
	>();

	const modelDefinitions = options.models?.length
		? options.models
		: [
				{
					id: DEFAULT_MODEL_ID,
					name: DEFAULT_MODEL_NAME,
					reasoning: false,
					input: ["text", "image"] as ("text" | "image")[],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: DEFAULT_CONTEXT_WINDOW,
					maxTokens: DEFAULT_MAX_TOKENS,
				},
			];

	const models = modelDefinitions.map((definition) => ({
		id: definition.id,
		name: definition.name ?? definition.id,
		api,
		provider,
		baseUrl: DEFAULT_BASE_URL,
		reasoning: definition.reasoning ?? false,
		input: definition.input ?? ["text", "image"],
		inputLimits: definition.inputLimits,
		cost: definition.cost ?? {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		},
		contextWindow: definition.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
		maxTokens: definition.maxTokens ?? DEFAULT_MAX_TOKENS,
	})) as [Model<string>, ...Model<string>[]];

	const resolveResponse = async (
		step: FauxResponseStep,
		context: TranscriptContext,
		streamOptions: SimpleStreamOptions | undefined,
		requestModel: Model<string>,
	): Promise<AssistantMessage> => {
		const resolved =
			typeof step === "function"
				? await step(context, streamOptions, state, requestModel)
				: step;
		return withUsageEstimate(
			cloneMessage(resolved, api, provider, requestModel.id),
			context,
			streamOptions,
			promptCache,
		);
	};

	const stream: StreamFunction<string, SimpleStreamOptions> = (
		requestModel,
		context,
		streamOptions,
	) => {
		const outer = createReplyStream();
		const step = pendingResponses.shift();
		state.callCount++;

		queueMicrotask(async () => {
			try {
				await streamOptions?.onResponse?.(
					{ status: 200, headers: {} },
					requestModel,
				);
				if (!step) {
					let message = createErrorMessage(
						new Error("No responses queued"),
						api,
						provider,
						requestModel.id,
					);
					message = withUsageEstimate(
						message,
						context,
						streamOptions,
						promptCache,
					);
					outer.push({ type: "error", reason: "error", error: message });
					outer.end(message);
					return;
				}

				if (streamOptions?.deferred) {
					const handle: DeferredHandle = {
						provider: requestModel.provider,
						modelId: requestModel.id,
						api: requestModel.api,
						id: randomId("deferred"),
						...(options.deferred?.pollAfterMs !== undefined
							? { pollAfterMs: options.deferred.pollAfterMs }
							: {}),
					};
					deferredResponses.set(handle.id, {
						handle,
						step,
						context,
						options: streamOptions,
						model: requestModel,
						pendingFetches: Math.max(
							0,
							Math.floor(options.deferred?.pendingFetches ?? 0),
						),
						cancelled: false,
					});
					await streamWithDeltas(
						outer,
						createDeferredMessage(requestModel, handle),
						minTokenSize,
						maxTokenSize,
						tokensPerSecond,
						streamOptions.signal,
					);
					return;
				}

				const message = await resolveResponse(
					step,
					context,
					streamOptions,
					requestModel,
				);
				await streamWithDeltas(
					outer,
					message,
					minTokenSize,
					maxTokenSize,
					tokensPerSecond,
					streamOptions?.signal,
				);
			} catch (error) {
				const message = createErrorMessage(
					error,
					api,
					provider,
					requestModel.id,
				);
				outer.push({ type: "error", reason: "error", error: message });
				outer.end(message);
			}
		});

		return outer;
	};

	const streamSimple: StreamFunction<string, SimpleStreamOptions> = (
		streamModel,
		context,
		streamOptions,
	) => stream(streamModel, context, streamOptions);

	const fetchDeferred = (
		requestModel: Model<string>,
		handle: DeferredHandle,
		fetchOptions?: DeferredFetchOptions,
	): ReplyStream => {
		const outer = createReplyStream();
		state.deferredFetchCount++;

		queueMicrotask(async () => {
			try {
				await fetchOptions?.onResponse?.(
					{ status: 200, headers: {} },
					requestModel,
				);
				const entry = deferredResponses.get(handle.id);
				if (
					!entry ||
					entry.handle.provider !== handle.provider ||
					entry.handle.modelId !== handle.modelId ||
					entry.handle.api !== handle.api
				) {
					throw new Error(`Unknown response: ${handle.id}`);
				}
				if (entry.cancelled)
					throw new Error(`Response cancelled: ${handle.id}`);

				if (entry.pendingFetches > 0) {
					entry.pendingFetches--;
					await streamWithDeltas(
						outer,
						createDeferredMessage(requestModel, entry.handle),
						minTokenSize,
						maxTokenSize,
						tokensPerSecond,
						fetchOptions?.signal,
					);
					return;
				}

				if (!entry.final) {
					const {
						deferred: _deferred,
						signal: _submissionSignal,
						onResponse: _submissionOnResponse,
						...submissionOptions
					} = entry.options ?? {};
					try {
						entry.final = await resolveResponse(
							entry.step,
							entry.context,
							submissionOptions,
							entry.model,
						);
					} catch (error) {
						entry.final = createErrorMessage(
							error,
							api,
							provider,
							entry.model.id,
						);
					}
				}
				await streamWithDeltas(
					outer,
					entry.final,
					minTokenSize,
					maxTokenSize,
					tokensPerSecond,
					fetchOptions?.signal,
				);
			} catch (error) {
				const message = createErrorMessage(
					error,
					api,
					provider,
					requestModel.id,
				);
				outer.push({ type: "error", reason: "error", error: message });
				outer.end(message);
			}
		});

		return outer;
	};

	const cancelDeferred = async (
		requestModel: Model<string>,
		handle: DeferredHandle,
		cancelOptions?: DeferredCancelOptions,
	): Promise<void> => {
		state.cancelledDeferred.push(structuredClone(handle));

		const entry = deferredResponses.get(handle.id);
		if (entry) entry.cancelled = true;
		await cancelOptions?.onResponse?.(
			{ status: 200, headers: {} },
			requestModel,
		);
	};

	function getModel(): Model<string>;
	function getModel(requestedModelId: string): Model<string> | undefined;
	function getModel(requestedModelId?: string): Model<string> | undefined {
		if (!requestedModelId) {
			return models[0];
		}
		return models.find((candidate) => candidate.id === requestedModelId);
	}

	return {
		api,
		provider,
		models,
		stream,
		streamSimple,
		fetchDeferred,
		cancelDeferred,
		getModel,
		state,
		setResponses(responses: FauxResponseStep[]) {
			pendingResponses = [...responses];
		},
		appendResponses(responses: FauxResponseStep[]) {
			pendingResponses.push(...responses);
		},
		getPendingResponseCount() {
			return pendingResponses.length;
		},
	};
}
