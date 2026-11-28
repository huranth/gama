// MISTRAL CONVERSATIONS -------------------------------------------------------

import { calculateCost, clampThinkingLevel } from "../registry.ts";
import type {
	AssistantMessage,
	Message,
	Model,
	SimpleStreamOptions,
	StopReason,
	StreamFunction,
	StreamOptions,
	TextContent,
	ThinkingContent,
	Tool,
	ToolCall,
	TranscriptContext,
} from "../types.ts";
import { createEmptyAssistantMessage } from "../types.ts";
import { ABORTED_MESSAGE } from "../utils/abort.ts";
import {
	formatProviderError,
	MAX_PROVIDER_ERROR_BODY_CHARS,
	MISSING_RESPONSE_BODY,
	NO_FINISH_REASON,
	normalizeProviderError,
	requireApiKey,
	truncateErrorText,
	UNKNOWN_ERROR,
} from "../utils/error-body.ts";
import { ReplyStream } from "../utils/event-stream.ts";
import { getGamaUserAgent } from "../utils/gama-user-agent.ts";
import { shortHash } from "../utils/hash.ts";
import { headersToRecord } from "../utils/headers.ts";
import {
	parseJsonWithRepair,
	parseStreamingJson,
} from "../utils/json-parse.ts";
import { isRecord } from "../utils/record.ts";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.ts";
import { assertStreamEventSize } from "../utils/stream-buffer.ts";
import {
	ATTACHED_IMAGE_TEXT,
	getSystemMessageText,
	NO_TOOL_OUTPUT_TEXT,
	NON_VISION_IMAGE_TEXT,
	renderSystemMessageUpdate,
	toDataUrl,
} from "../utils/text.ts";
import { getCurrentTools, resolveTranscript } from "../utils/transcript.ts";
import {
	getJsonSchemaToolParameters,
	resolveJsonSchemaStrictSampling,
} from "./constrained-sampling.ts";
import { failStream } from "./shared-stream.ts";
import { buildBaseOptions } from "./simple-options.ts";
import { transformMessages } from "./transform-messages.ts";

// TYPES -----------------------------------------------------------------------

type MistralReasoningEffort = "none" | "low" | "medium" | "high" | "max";

// mistral options

export interface MistralOptions extends StreamOptions {
	toolChoice?:
		| "auto"
		| "none"
		| "any"
		| "required"
		| { type: "function"; function: { name: string } };
	promptMode?: "reasoning";
	reasoningEffort?: MistralReasoningEffort;
}

// content chunk

type MistralContentChunk =
	| { type: "text"; text: string }
	| { type: "image_url"; imageUrl: string }
	| { type: "thinking"; thinking: Array<{ type: "text"; text: string }> };

// tool call

type MistralRequestToolCall = {
	id: string;
	type: "function";
	function: { name: string; arguments: string };
	index: number;
};

// chat message

type MistralChatMessage = {
	role: "system" | "user" | "assistant" | "tool";
	content?: string | MistralContentChunk[];
	toolCalls?: MistralRequestToolCall[];
	toolCallId?: string;
	name?: string;
	prefix?: boolean;
};

// function tool

type MistralFunctionTool = {
	type: "function";
	function: {
		name: string;
		description: string;
		parameters: Record<string, unknown>;
		strict: boolean;
	};
};

// chat payload

type MistralChatPayload = {
	[key: string]: unknown;
	model: string;
	stream: boolean;
	messages: MistralChatMessage[];
	tools?: MistralFunctionTool[];
	temperature?: number;
	maxTokens?: number;
	toolChoice?: Exclude<MistralOptions["toolChoice"], undefined>;
	promptMode?: "reasoning";
	reasoningEffort?: MistralReasoningEffort;
	promptCacheKey?: string;
};

// content chunk

type MistralStreamContentChunk = {
	type: string;
	text?: string;
	thinking?: Array<{ text?: string }>;
};

// tool call

type MistralStreamToolCall = {
	id?: string;
	index?: number;
	function: {
		name: string;
		arguments: string | Record<string, unknown>;
	};
};

// completion event

type MistralCompletionEvent = {
	data: {
		id?: string;
		usage?: {
			[key: string]: unknown;
			prompt_tokens?: number;
			completion_tokens?: number;
			total_tokens?: number;
		};
		choices: Array<{
			finish_reason?: string | null;
			delta: {
				content?: string | MistralStreamContentChunk[] | null;
				tool_calls?: MistralStreamToolCall[] | null;
			};
		}>;
	};
};

// CONSTANTS -------------------------------------------------------------------

const MISTRAL_TOOL_CALL_ID_LENGTH = 9;

const MISTRAL_STREAM_DONE = Symbol("mistral-stream-done");

// INTERNALS -------------------------------------------------------------------

// event boundary

function findMistralEventBoundary(
	buffer: string,
): { index: number; length: number } | undefined {
	const match = /\r\n\r\n|\r\n\r|\r\n\n|\r\r\n|\n\r\n|\r\r|\n\r|\n\n/u.exec(
		buffer,
	);
	return match?.index === undefined
		? undefined
		: { index: match.index, length: match[0].length };
}

// CLASSES ---------------------------------------------------------------------

class MistralHttpError extends Error {
	statusCode: number;
	body: string;

	constructor(statusCode: number, body: string, statusText: string) {
		super(statusText || `Request failed with status ${statusCode}`);
		this.name = "MistralHttpError";
		this.statusCode = statusCode;
		this.body = body;
	}
}

// header override

function hasMistralHeaderOverride(
	overrides: Record<string, string | null> | undefined,
	target: string,
): boolean {
	return (
		!!overrides &&
		Object.keys(overrides).some((name) => name.toLowerCase() === target)
	);
}

// prompt caching

function shouldUsePromptCaching(
	options?: MistralOptions,
): options is MistralOptions & { sessionId: string } {
	return options?.cacheRetention !== "none" && !!options?.sessionId;
}

// function tools

function toFunctionTools(tools: Tool[]): MistralFunctionTool[] {
	return tools.map((tool) => {
		const strict = resolveJsonSchemaStrictSampling(tool, true);
		return {
			type: "function",
			function: {
				name: tool.name,
				description: tool.description,
				parameters: stripSymbolKeys(
					getJsonSchemaToolParameters(tool, strict),
				) as Record<string, unknown>,
				strict: strict ?? false,
			},
		};
	});
}

// wire message

function toMistralWireMessage(
	message: MistralChatMessage,
): Record<string, unknown> {
	const wireMessage: Record<string, unknown> = { ...message };
	remapMistralProperty(wireMessage, "toolCalls", "tool_calls");
	remapMistralProperty(wireMessage, "toolCallId", "tool_call_id");
	if (Array.isArray(message.content)) {
		wireMessage.content = message.content.map((chunk) =>
			toMistralWireContentChunk(chunk),
		);
	}
	return wireMessage;
}

// content chunk

function toMistralWireContentChunk(
	chunk: MistralContentChunk,
): Record<string, unknown> {
	const wireChunk: Record<string, unknown> = { ...chunk };
	for (const [source, target] of [
		["imageUrl", "image_url"],
		["documentUrl", "document_url"],
		["documentName", "document_name"],
		["fileId", "file_id"],
		["referenceIds", "reference_ids"],
		["inputAudio", "input_audio"],
	] as const) {
		remapMistralProperty(wireChunk, source, target);
	}
	return wireChunk;
}

// GUARDS ----------------------------------------------------------------------

function remapMistralProperty(
	record: Record<string, unknown>,
	source: string,
	target: string,
): void {
	if (!(source in record)) return;
	record[target] = record[source];
	delete record[source];
}

// call id

function deriveMistralToolCallId(id: string, attempt: number): string {
	const normalized = id.replace(/[^a-zA-Z0-9]/g, "");
	if (attempt === 0 && normalized.length === MISTRAL_TOOL_CALL_ID_LENGTH)
		return normalized;
	const seedBase = normalized || id;
	const seed = attempt === 0 ? seedBase : `${seedBase}:${attempt}`;
	return shortHash(seed)
		.replace(/[^a-zA-Z0-9]/g, "")
		.slice(0, MISTRAL_TOOL_CALL_ID_LENGTH);
}

// chat reason

function mapChatStopReason(reason: string | null): {
	stopReason: StopReason;
	errorMessage?: string;
} {
	if (reason === null) return { stopReason: "stop" };
	switch (reason) {
		case "stop":
			return { stopReason: "stop" };
		case "length":
		case "model_length":
			return { stopReason: "length" };
		case "tool_calls":
			return { stopReason: "toolUse" };
		case "error":
			return {
				stopReason: "error",
				errorMessage: "Provider stopped with: error",
			};
		default:
			return {
				stopReason: "error",
				errorMessage: `Provider stopped with: ${reason}`,
			};
	}
}

// header overrides

function applyMistralHeaderOverrides(
	headers: Headers,
	overrides?: Record<string, string | null>,
): void {
	if (!overrides) return;
	for (const [name, value] of Object.entries(overrides)) {
		if (value === null) headers.delete(name);
		else headers.set(name, value);
	}
}

// wire payload

function toMistralWirePayload(
	payload: MistralChatPayload,
): Record<string, unknown> {
	const wirePayload: Record<string, unknown> = { ...payload };
	for (const [source, target] of [
		["topP", "top_p"],
		["maxTokens", "max_tokens"],
		["randomSeed", "random_seed"],
		["responseFormat", "response_format"],
		["toolChoice", "tool_choice"],
		["presencePenalty", "presence_penalty"],
		["frequencyPenalty", "frequency_penalty"],
		["parallelToolCalls", "parallel_tool_calls"],
		["reasoningEffort", "reasoning_effort"],
		["promptMode", "prompt_mode"],
		["promptCacheKey", "prompt_cache_key"],
		["safePrompt", "safe_prompt"],
	] as const) {
		remapMistralProperty(wirePayload, source, target);
	}
	wirePayload.messages = payload.messages.map((message) =>
		toMistralWireMessage(message),
	);
	const responseFormat = wirePayload.response_format;
	if (isRecord(responseFormat)) {
		const wireResponseFormat = { ...responseFormat };
		remapMistralProperty(wireResponseFormat, "jsonSchema", "json_schema");
		const jsonSchema = wireResponseFormat.json_schema;
		if (isRecord(jsonSchema)) {
			const wireJsonSchema = { ...jsonSchema };
			remapMistralProperty(wireJsonSchema, "schemaDefinition", "schema");
			wireResponseFormat.json_schema = wireJsonSchema;
		}
		wirePayload.response_format = wireResponseFormat;
	}
	return wirePayload;
}

// mistral headers

function buildMistralHeaders(
	model: Model<"mistral-conversations">,
	apiKey: string,
	options?: MistralOptions,
): Headers {
	const headers = new Headers({
		"User-Agent": getGamaUserAgent(),
		accept: "text/event-stream",
		authorization: `Bearer ${apiKey}`,
		"content-type": "application/json",
	});
	applyMistralHeaderOverrides(headers, model.headers);
	applyMistralHeaderOverrides(headers, options?.headers);
	const hasExplicitAffinity =
		hasMistralHeaderOverride(model.headers, "x-affinity") ||
		hasMistralHeaderOverride(options?.headers, "x-affinity");
	if (shouldUsePromptCaching(options) && !hasExplicitAffinity) {
		headers.set("x-affinity", options.sessionId);
	}
	return headers;
}

// CACHE -----------------------------------------------------------------------

async function requestMistralStream(
	model: Model<"mistral-conversations">,
	payload: MistralChatPayload,
	apiKey: string,
	options?: MistralOptions,
): Promise<AsyncIterable<MistralCompletionEvent>> {
	const baseUrl = new URL(model.baseUrl);
	baseUrl.pathname = `${baseUrl.pathname.replace(/\/+$/u, "")}/`;

	const url = new URL("v1/chat/completions", baseUrl);
	const headers = buildMistralHeaders(model, apiKey, options);
	const timeoutMs = options?.timeoutMs;
	const timeoutSignal =
		timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0
			? AbortSignal.timeout(Math.floor(timeoutMs))
			: undefined;
	const signal =
		options?.signal && timeoutSignal
			? AbortSignal.any([options.signal, timeoutSignal])
			: (options?.signal ?? timeoutSignal);
	const response = await (options?.fetch ?? globalThis.fetch)(url, {
		method: "POST",
		headers,
		body: JSON.stringify(toMistralWirePayload(payload)),
		signal,
	});
	await options?.onResponse?.(
		{ status: response.status, headers: headersToRecord(response.headers) },
		model,
	);
	if (!response.ok) {
		const body = await response.text();
		throw new MistralHttpError(response.status, body, response.statusText);
	}
	if (!response.body) {
		throw new Error(MISSING_RESPONSE_BODY);
	}
	return readMistralEvents(response.body, signal);
}

// id normalizer

function createMistralToolCallIdNormalizer(): (id: string) => string {
	const idMap = new Map<string, string>();
	const reverseMap = new Map<string, string>();

	return (id: string): string => {
		const existing = idMap.get(id);
		if (existing) return existing;

		let attempt = 0;
		while (true) {
			const candidate = deriveMistralToolCallId(id, attempt);
			const owner = reverseMap.get(candidate);
			if (!owner || owner === id) {
				idMap.set(id, candidate);
				reverseMap.set(candidate, id);

				return candidate;
			}

			attempt++;
		}
	};
}

// mistral error

function formatMistralError(error: unknown): string {
	return formatProviderError(
		normalizeProviderError(error),
		"Mistral API error",
	);
}

// prompt tokens

function getMistralCachedPromptTokens(
	usage: unknown,
	promptTokens: number,
): number {
	const rawUsage = usage as {
		promptTokensDetails?: { cachedTokens?: unknown } | null;
		prompt_tokens_details?: { cached_tokens?: unknown } | null;
		promptTokenDetails?: { cachedTokens?: unknown } | null;
		prompt_token_details?: { cached_tokens?: unknown } | null;
		numCachedTokens?: unknown;
		num_cached_tokens?: unknown;
	};
	const candidates = [
		rawUsage.promptTokensDetails?.cachedTokens,
		rawUsage.prompt_tokens_details?.cached_tokens,
		rawUsage.promptTokenDetails?.cachedTokens,
		rawUsage.prompt_token_details?.cached_tokens,
		rawUsage.numCachedTokens,
		rawUsage.num_cached_tokens,
	];

	let cachedTokens = 0;
	for (const candidate of candidates) {
		if (typeof candidate === "number" && Number.isFinite(candidate)) {
			cachedTokens = candidate;
			break;
		}
	}

	return Math.min(promptTokens, Math.max(0, cachedTokens));
}

// symbol keys

function stripSymbolKeys(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => stripSymbolKeys(item));
	}
	if (value && typeof value === "object") {
		const result: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value)) {
			result[key] = stripSymbolKeys(entry);
		}
		return result;
	}
	return value;
}

// result text

function buildToolResultText(
	text: string,
	hasImages: boolean,
	supportsImages: boolean,
	isError: boolean,
): string {
	const trimmed = text.trim();
	const errorPrefix = isError ? "[tool error] " : "";
	if (trimmed.length > 0) {
		const imageSuffix =
			hasImages && !supportsImages
				? "\n[tool image omitted: model does not support images]"
				: "";
		return `${errorPrefix}${trimmed}${imageSuffix}`;
	}
	if (hasImages) {
		if (supportsImages) {
			return isError
				? `[tool error] ${ATTACHED_IMAGE_TEXT}`
				: ATTACHED_IMAGE_TEXT;
		}
		return isError
			? `[tool error] ${NON_VISION_IMAGE_TEXT}`
			: NON_VISION_IMAGE_TEXT;
	}
	return isError ? `[tool error] ${NO_TOOL_OUTPUT_TEXT}` : NO_TOOL_OUTPUT_TEXT;
}

// tool choice

function mapToolChoice(
	choice: MistralOptions["toolChoice"],
):
	| "auto"
	| "none"
	| "any"
	| "required"
	| { type: "function"; function: { name: string } }
	| undefined {
	if (!choice) return undefined;
	if (
		choice === "auto" ||
		choice === "none" ||
		choice === "any" ||
		choice === "required"
	) {
		return choice;
	}
	return {
		type: "function",
		function: { name: choice.function.name },
	};
}

// PUBLIC API ------------------------------------------------------------------

function parseMistralEvent(
	raw: string,
): MistralCompletionEvent | typeof MISTRAL_STREAM_DONE | undefined {
	const data = raw
		.split(/\r\n|\r|\n/u)
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).trimStart())
		.join("\n")
		.trim();
	if (!data) return undefined;
	if (data === "[DONE]") return MISTRAL_STREAM_DONE;
	const parsed: unknown = parseStreamEventData(data);
	if (!isRecord(parsed) || !Array.isArray(parsed.choices)) {
		throw new Error(`Invalid stream event: ${previewEventData(data)}`);
	}
	return { data: parsed as MistralCompletionEvent["data"] };
}

// event data

function parseStreamEventData(data: string): unknown {
	try {
		return parseJsonWithRepair(data);
	} catch (error) {
		throw new Error(`Malformed stream event: ${previewEventData(data)}`, {
			cause: error,
		});
	}
}

// preview event

function previewEventData(data: string): string {
	return truncateErrorText(data, MAX_PROVIDER_ERROR_BODY_CHARS);
}

// PAYLOAD BUILDING ------------------------------------------------------------

function buildChatPayload(
	model: Model<"mistral-conversations">,
	context: TranscriptContext,
	messages: Message[],
	options?: MistralOptions,
): MistralChatPayload {
	const payload: MistralChatPayload = {
		model: model.id,
		stream: true,
		messages: toChatMessages(messages, model.input.includes("image")),
	};
	const currentTools = getCurrentTools(context.messages);
	if (currentTools.length > 0) payload.tools = toFunctionTools(currentTools);
	if (options?.temperature !== undefined)
		payload.temperature = options.temperature;
	if (options?.maxTokens !== undefined) payload.maxTokens = options.maxTokens;
	if (options?.toolChoice)
		payload.toolChoice = mapToolChoice(options.toolChoice);
	if (options?.promptMode) payload.promptMode = options.promptMode;
	if (options?.reasoningEffort)
		payload.reasoningEffort = options.reasoningEffort;
	if (shouldUsePromptCaching(options))
		payload.promptCacheKey = options.promptCacheKey ?? options.sessionId;
	return payload;
}

async function* readMistralEvents(
	body: ReadableStream<Uint8Array>,
	signal: AbortSignal | undefined,
): AsyncGenerator<MistralCompletionEvent> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const onAbort = () => {
		// best effort
		void reader.cancel().catch(() => undefined);
	};
	signal?.addEventListener("abort", onAbort, { once: true });
	try {
		while (true) {
			if (signal?.aborted) throw signal.reason;
			const { done, value } = await reader.read();
			if (signal?.aborted) throw signal.reason;
			buffer += done
				? decoder.decode()
				: decoder.decode(value, { stream: true });
			assertStreamEventSize(buffer.length);
			let boundary = findMistralEventBoundary(buffer);
			while (boundary) {
				const event = parseMistralEvent(buffer.slice(0, boundary.index));
				buffer = buffer.slice(boundary.index + boundary.length);
				if (event === MISTRAL_STREAM_DONE) return;
				if (event) yield event;
				boundary = findMistralEventBoundary(buffer);
			}
			if (done) break;
		}
		if (buffer.trim()) {
			const event = parseMistralEvent(buffer);
			if (event !== MISTRAL_STREAM_DONE && event) yield event;
		}
	} finally {
		signal?.removeEventListener("abort", onAbort);
		try {
			await reader.cancel();
		} catch {
			// cleanup
		}
		try {
			reader.releaseLock();
		} catch {
			// cleanup
		}
	}
}

// chat messages

function toChatMessages(
	messages: Message[],
	supportsImages: boolean,
): MistralChatMessage[] {
	const result: MistralChatMessage[] = [];
	for (const [index, msg] of messages.entries()) {
		if (msg.role === "system") {
			const text =
				index === 0
					? getSystemMessageText(msg)
					: renderSystemMessageUpdate(msg);
			if (text.length > 0)
				result.push({ role: "system", content: sanitizeSurrogates(text) });
			continue;
		}
		if (msg.role === "user") {
			if (typeof msg.content === "string") {
				result.push({
					role: "user",
					content: sanitizeSurrogates(msg.content),
				});
				continue;
			}
			const hadImages = msg.content.some((item) => item.type === "image");
			const content: MistralContentChunk[] = msg.content
				.filter((item) => item.type === "text" || supportsImages)
				.map((item) => {
					if (item.type === "text")
						return { type: "text", text: sanitizeSurrogates(item.text) };
					return {
						type: "image_url",
						imageUrl: toDataUrl(item.mimeType, item.data),
					};
				});
			if (content.length > 0) {
				result.push({ role: "user", content });
				continue;
			}
			if (hadImages && !supportsImages) {
				result.push({
					role: "user",
					content: "(image omitted: model does not support images)",
				});
			}
			continue;
		}
		if (msg.role === "assistant") {
			const contentParts: MistralContentChunk[] = [];
			const toolCalls: MistralRequestToolCall[] = [];
			for (const block of msg.content) {
				if (block.type === "text") {
					if (block.text.trim().length > 0) {
						contentParts.push({
							type: "text",
							text: sanitizeSurrogates(block.text),
						});
					}
					continue;
				}
				if (block.type === "thinking") {
					if (block.thinking.trim().length > 0) {
						contentParts.push({
							type: "thinking",
							thinking: [
								{
									type: "text",
									text: sanitizeSurrogates(block.thinking),
								},
							],
						});
					}
					continue;
				}
				toolCalls.push({
					id: block.id,
					type: "function",
					function: {
						name: block.name,
						arguments: JSON.stringify(block.arguments || {}),
					},
					index: toolCalls.length,
				});
			}
			const assistantMessage: MistralChatMessage = {
				role: "assistant",
				prefix: false,
			};
			if (contentParts.length > 0) assistantMessage.content = contentParts;
			if (toolCalls.length > 0) assistantMessage.toolCalls = toolCalls;
			if (contentParts.length > 0 || toolCalls.length > 0)
				result.push(assistantMessage);
			continue;
		}
		const toolContent: MistralContentChunk[] = [];
		const textResult = msg.content
			.filter((part) => part.type === "text")
			.map((part) =>
				part.type === "text" ? sanitizeSurrogates(part.text) : "",
			)
			.join("\n");
		const hasImages = msg.content.some((part) => part.type === "image");
		const toolText = buildToolResultText(
			textResult,
			hasImages,
			supportsImages,
			msg.isError,
		);
		toolContent.push({ type: "text", text: toolText });
		for (const part of msg.content) {
			if (!supportsImages) continue;
			if (part.type !== "image") continue;
			toolContent.push({
				type: "image_url",
				imageUrl: toDataUrl(part.mimeType, part.data),
			});
		}
		result.push({
			role: "tool",
			toolCallId: msg.toolCallId,
			name: msg.toolName,
			content: toolContent,
		});
	}
	return result;
}

// STREAM CONSUMPTION ----------------------------------------------------------

async function consumeChatStream(
	model: Model<"mistral-conversations">,
	output: AssistantMessage,
	stream: ReplyStream,
	mistralStream: AsyncIterable<MistralCompletionEvent>,
	onProviderStreamEvent: StreamOptions["onProviderStreamEvent"],
): Promise<void> {
	let currentBlock: TextContent | ThinkingContent | null = null;
	let lastToolCallKey: string | number | undefined;
	const blocks = output.content;
	const blockIndex = () => blocks.length - 1;
	const toolBlocksByKey = new Map<string | number, number>();
	const finishCurrentBlock = (block?: typeof currentBlock) => {
		if (!block) return;
		if (block.type === "text") {
			stream.push({
				type: "text_end",
				contentIndex: blockIndex(),
				content: block.text,
				partial: output,
			});
			return;
		}
		if (block.type === "thinking") {
			stream.push({
				type: "thinking_end",
				contentIndex: blockIndex(),
				content: block.thinking,
				partial: output,
			});
		}
	};
	const pushBlock = (kind: "text" | "thinking", delta: string) => {
		if (!delta) return;

		if (!currentBlock || currentBlock.type !== kind) {
			finishCurrentBlock(currentBlock);
			currentBlock =
				kind === "text"
					? { type: "text", text: "" }
					: { type: "thinking", thinking: "" };
			output.content.push(currentBlock);
			stream.push({
				type: kind === "text" ? "text_start" : "thinking_start",
				contentIndex: blockIndex(),
				partial: output,
			});
		}

		if (currentBlock.type === "text") {
			currentBlock.text += delta;
		} else if (currentBlock.type === "thinking") {
			currentBlock.thinking += delta;
		}
		stream.push({
			type: kind === "text" ? "text_delta" : "thinking_delta",
			contentIndex: blockIndex(),
			delta,
			partial: output,
		});
	};
	const pushText = (delta: string) => pushBlock("text", delta);
	const pushThinking = (delta: string) => pushBlock("thinking", delta);

	for await (const event of mistralStream) {
		const chunk = event.data;
		await onProviderStreamEvent?.(chunk, model);
		output.responseId ||= chunk.id;
		if (chunk.usage) {
			const promptTokens = chunk.usage.prompt_tokens || 0;
			const cachedPromptTokens = getMistralCachedPromptTokens(
				chunk.usage,
				promptTokens,
			);
			output.usage.input = Math.max(0, promptTokens - cachedPromptTokens);
			output.usage.output = chunk.usage.completion_tokens || 0;
			output.usage.cacheRead = cachedPromptTokens;
			output.usage.cacheWrite = 0;
			output.usage.totalTokens =
				chunk.usage.total_tokens ||
				output.usage.input +
					output.usage.output +
					output.usage.cacheRead +
					output.usage.cacheWrite;
			calculateCost(model, output.usage);
		}
		const choice = chunk.choices[0];
		if (!choice) continue;
		if (choice.finish_reason) {
			output.rawStopReason = choice.finish_reason;
			const stopReasonResult = mapChatStopReason(choice.finish_reason);
			output.stopReason = stopReasonResult.stopReason;
			if (stopReasonResult.errorMessage) {
				output.errorMessage = stopReasonResult.errorMessage;
			}
		}
		const delta = choice.delta;
		if (!delta) continue;
		if (delta.content !== null && delta.content !== undefined) {
			const contentItems =
				typeof delta.content === "string" ? [delta.content] : delta.content;
			for (const item of contentItems) {
				if (typeof item === "string") {
					pushText(sanitizeSurrogates(item));
					continue;
				}
				if (item.type === "thinking") {
					const parts = item.thinking ?? [];
					const text = parts
						.map((part) => part.text ?? "")
						.filter((part) => part.length > 0)
						.join("");

					pushThinking(sanitizeSurrogates(text));
					continue;
				}
				if (item.type === "text") {
					pushText(sanitizeSurrogates(item.text ?? ""));
				}
			}
		}
		const toolCalls = delta.tool_calls || [];
		for (const toolCall of toolCalls) {
			if (currentBlock) {
				finishCurrentBlock(currentBlock);
				currentBlock = null;
			}
			const providedId =
				toolCall.id && toolCall.id !== "null" ? toolCall.id : undefined;
			const key =
				toolCall.index ??
				providedId ??
				lastToolCallKey ??
				deriveMistralToolCallId(`toolcall:${toolCall.index ?? 0}`, 0);
			lastToolCallKey = key;
			const callId =
				providedId ??
				(typeof key === "string"
					? key
					: deriveMistralToolCallId(`toolcall:${key}`, 0));
			const existingIndex = toolBlocksByKey.get(key);
			let block: (ToolCall & { partialArgs?: string }) | undefined;
			if (existingIndex !== undefined) {
				const existing = output.content[existingIndex];
				if (existing?.type === "toolCall") {
					block = existing as ToolCall & { partialArgs?: string };
				}
			}
			if (!block) {
				block = {
					type: "toolCall",
					id: callId,
					name: toolCall.function.name,
					arguments: {},
					partialArgs: "",
				};
				output.content.push(block);
				toolBlocksByKey.set(key, output.content.length - 1);
				stream.push({
					type: "toolcall_start",
					contentIndex: output.content.length - 1,
					partial: output,
				});
			} else if (!block.name && toolCall.function.name) {
				block.name = toolCall.function.name;
			}
			const args = toolCall.function.arguments;
			const argsDelta =
				typeof args === "string" ? args : JSON.stringify(args || {});

			block.partialArgs = (block.partialArgs || "") + argsDelta;
			block.arguments = parseStreamingJson<ToolCall["arguments"]>(
				block.partialArgs,
			);
			stream.push({
				type: "toolcall_delta",
				contentIndex: toolBlocksByKey.get(key)!,
				delta: argsDelta,
				partial: output,
			});
		}
	}

	finishCurrentBlock(currentBlock);

	for (const index of toolBlocksByKey.values()) {
		const block = output.content[index];
		if (!block || block.type !== "toolCall") continue;

		const toolBlock = block as ToolCall & { partialArgs?: string };
		toolBlock.arguments = parseStreamingJson<ToolCall["arguments"]>(
			toolBlock.partialArgs,
		);
		delete toolBlock.partialArgs;
		stream.push({
			type: "toolcall_end",
			contentIndex: index,
			toolCall: toolBlock,
			partial: output,
		});
	}
}

// ENTRY POINTS ----------------------------------------------------------------

export const stream: StreamFunction<"mistral-conversations", MistralOptions> = (
	model: Model<"mistral-conversations">,
	context: TranscriptContext,
	options?: MistralOptions,
): ReplyStream => {
	const stream = new ReplyStream();
	const normalizedContext = resolveTranscript(
		context,
		model.compat?.supportsMidConvoSystemMessages,
	);
	(async () => {
		const output = createEmptyAssistantMessage(model);
		try {
			const apiKey = requireApiKey(model.provider, options?.apiKey);
			const normalizeMistralToolCallId = createMistralToolCallIdNormalizer();
			const transformedMessages = transformMessages(
				normalizedContext.messages,
				model,
				normalizeMistralToolCallId,
			);

			let payload = buildChatPayload(
				model,
				normalizedContext,
				transformedMessages,
				options,
			);
			const nextPayload = await options?.onPayload?.(payload, model);
			if (nextPayload !== undefined) {
				payload = nextPayload as MistralChatPayload;
			}
			const mistralStream = await requestMistralStream(
				model,
				payload,
				apiKey,
				options,
			);
			stream.push({ type: "start", partial: output });
			await consumeChatStream(
				model,
				output,
				stream,
				mistralStream,
				options?.onProviderStreamEvent,
			);
			if (options?.signal?.aborted) {
				throw new Error(ABORTED_MESSAGE);
			}
			if (output.stopReason === "pending") {
				throw new Error(NO_FINISH_REASON);
			}
			if (output.stopReason === "aborted" || output.stopReason === "error") {
				throw new Error(output.errorMessage || UNKNOWN_ERROR);
			}
			stream.push({
				type: "done",
				reason: output.stopReason,
				message: output,
			});
			stream.end();
		} catch (error) {
			for (const block of output.content) {
				delete (block as { partialArgs?: string }).partialArgs;
			}
			failStream(stream, output, formatMistralError(error), options?.signal);
		}
	})();
	return stream;
};

export const streamSimple: StreamFunction<
	"mistral-conversations",
	SimpleStreamOptions
> = (
	model: Model<"mistral-conversations">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): ReplyStream => {
	const apiKey = requireApiKey(model.provider, options?.apiKey);
	const base = {
		...buildBaseOptions(model, context, options, apiKey),
		toolChoice: options?.toolChoice,
	} satisfies MistralOptions;
	const clampedReasoning = options?.reasoning
		? clampThinkingLevel(model, options.reasoning)
		: undefined;
	const reasoning = clampedReasoning === "off" ? undefined : clampedReasoning;
	const effortMap = model.reasoning ? model.thinkingLevelMap : undefined;

	let reasoningEffort: MistralReasoningEffort | undefined;
	if (effortMap) {
		const mapped =
			(reasoning ? effortMap[reasoning] : effortMap.off) ?? undefined;

		reasoningEffort = (mapped ?? (reasoning ? "high" : undefined)) as
			| MistralReasoningEffort
			| undefined;
	}

	return stream(model, context, {
		...base,
		promptMode:
			model.reasoning && !effortMap && reasoning ? "reasoning" : undefined,
		reasoningEffort,
	} satisfies MistralOptions);
};
