// GAMA MESSAGES ---------------------------------------------------------------

import type {
	AssistantMessage,
	AssistantMessageEvent,
	CacheRetention,
	JsonObject,
	JsonValue,
	Model,
	ProviderEnv,
	SimpleStreamOptions,
	StreamFunction,
	StreamOptions,
	ThinkingLevel,
	ToolCall,
	TranscriptContext,
} from "../types.ts";
import { createEmptyAssistantMessage } from "../types.ts";
import { ABORTED_MESSAGE, raceWithAbortSignal } from "../utils/abort.ts";
import {
	appendAssistantMessageDiagnostic,
	createAssistantMessageDiagnostic,
	formatThrownValue,
	thrownMessage,
} from "../utils/diagnostics.ts";
import { avoidLoneSurrogate, requireApiKey } from "../utils/error-body.ts";
import { ReplyStream } from "../utils/event-stream.ts";
import { headersToRecord, providerHeadersToRecord } from "../utils/headers.ts";
import { parseStreamingJson } from "../utils/json-parse.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";
import { assertStreamEventSize } from "../utils/stream-buffer.ts";

const MAX_DIAGNOSTIC_CHARS = 8192;

// PUBLIC SURFACE --------------------------------------------------------------

export interface GamaMessagesOptions extends StreamOptions {
	reasoning?: ThinkingLevel;
	toolChoice?:
		| "auto"
		| "none"
		| "required"
		| { type: "function"; function: { name: string } };
	debug?: boolean;
}

// messages usage

type GamaMessagesUsage = AssistantMessage["usage"];

// messages reason

type GamaMessagesStopReason = AssistantMessage["stopReason"];

// rewrite impact

export type GamaMessagesRewriteImpact = {
	policyId: string;
	policyVersion: number;
	changed: boolean;
	tokenCountChange: number;
	messageCountChange: number;
	systemPromptChanged: boolean;
};

// messages event

export type GamaMessagesEvent =
	| { type: "start" }
	| { type: "text_start"; contentIndex: number }
	| { type: "text_delta"; contentIndex: number; delta: string }
	| {
			type: "text_end";
			contentIndex: number;
			content: string;
			contentSignature?: string;
	  }
	| { type: "thinking_start"; contentIndex: number }
	| { type: "thinking_delta"; contentIndex: number; delta: string }
	| {
			type: "thinking_end";
			contentIndex: number;
			content: string;
			contentSignature?: string;
			redacted?: boolean;
	  }
	| {
			type: "toolcall_start";
			contentIndex: number;
			id: string;
			toolName: string;
	  }
	| { type: "toolcall_delta"; contentIndex: number; delta: string }
	| { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall }
	| {
			type: "done";
			reason: Extract<GamaMessagesStopReason, "stop" | "length" | "toolUse">;
			usage: GamaMessagesUsage;
			responseId?: string;
			providerThinkingLevel?: string;
			rewrite?: GamaMessagesRewriteImpact;
	  }
	| {
			type: "error";
			reason: Extract<GamaMessagesStopReason, "aborted" | "error">;
			usage: GamaMessagesUsage;
			errorMessage?: string;
			responseId?: string;
			providerThinkingLevel?: string;
			rewrite?: GamaMessagesRewriteImpact;
	  };

// terminal event

type GamaMessagesTerminalEvent =
	| Extract<GamaMessagesEvent, { type: "done" }>
	| Extract<GamaMessagesEvent, { type: "error" }>;

// error body

type GamaMessagesErrorBody = {
	error?: {
		message?: unknown;
		code?: unknown;
		details?: unknown;
		[key: string]: unknown;
	};
};

// CLASSES ---------------------------------------------------------------------

export class GamaMessagesResponseError extends Error {
	code?: string;
	readonly diagnosticDetails: JsonObject;

	constructor(
		message: string,
		code: string | undefined,
		diagnosticDetails: JsonObject,
	) {
		super(message);
		this.name = "GamaMessagesResponseError";
		this.code = code;
		this.diagnosticDetails = diagnosticDetails;
	}
}

// INTERNALS -------------------------------------------------------------------

// response error

function createGamaMessagesResponseError(
	model: Model<"gama-messages">,
	url: URL,
	response: Response,
	body: string,
): GamaMessagesResponseError {
	const errorBody = parseGamaMessagesErrorBody(body);
	const code =
		typeof errorBody?.error?.code === "string"
			? errorBody.error.code
			: undefined;
	return new GamaMessagesResponseError(
		formatGamaMessagesResponseError(response, body, errorBody),
		code,
		{
			version: 1,
			provider: model.provider,
			model: model.id,
			url: url.toString(),
			status: response.status,
			statusText: response.statusText,
			...(errorBody?.error === undefined
				? {}
				: { error: errorBody.error as JsonValue }),
			...(errorBody ? {} : { body: truncateDiagnosticString(body) }),
			timestampMs: Date.now(),
		},
	);
}

// format error

function formatGamaMessagesResponseError(
	response: Response,
	body: string,
	errorBody: GamaMessagesErrorBody | undefined,
): string {
	const message =
		typeof errorBody?.error?.message === "string"
			? errorBody.error.message
			: undefined;
	const code =
		typeof errorBody?.error?.code === "string"
			? errorBody.error.code
			: undefined;
	const suffix = message ?? body;
	const codeSuffix = code ? ` (${code})` : "";
	return `${response.status} ${response.statusText}: ${suffix}${codeSuffix}`;
}

// EVENT HANDLING --------------------------------------------------------------

function parseGamaMessagesEvent(raw: string): GamaMessagesEvent | undefined {
	const data = raw
		.split(/\r\n|\n|\r/u)
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).trimStart())
		.join("\n")
		.trim();

	if (!data || data === "[DONE]") return undefined;
	try {
		return JSON.parse(data) as GamaMessagesEvent;
	} catch (cause) {
		const preview = truncateDiagnosticString(data);
		throw new Error(
			`Malformed SSE JSON: ${formatThrownValue(cause)}: ${preview}`,
			{ cause },
		);
	}
}

// rewrite diagnostic

function appendRewriteDiagnostic(
	message: AssistantMessage,
	rewrite: GamaMessagesRewriteImpact | undefined,
): void {
	if (!rewrite) {
		return;
	}
	appendAssistantMessageDiagnostic(message, {
		type: "gama_messages_rewrite",
		timestamp: Date.now(),
		details: { ...rewrite },
	});
}

// cache retention

function resolveCacheRetention(
	cacheRetention?: CacheRetention,
	env?: ProviderEnv,
): CacheRetention | undefined {
	if (cacheRetention) {
		return cacheRetention;
	}
	return getProviderEnvValue("GAMA_CACHE_RETENTION", env) === "long"
		? "long"
		: undefined;
}

// PARSE -----------------------------------------------------------------------

function parseGamaMessagesErrorBody(
	body: string,
): GamaMessagesErrorBody | undefined {
	try {
		const parsed = JSON.parse(body) as GamaMessagesErrorBody | null;
		const error = parsed?.error;
		return parsed &&
			typeof error === "object" &&
			error !== null &&
			!Array.isArray(error)
			? parsed
			: undefined;
	} catch {
		return undefined;
	}
}

// diagnostic string

function truncateDiagnosticString(value: string): string {
	if (value.length <= MAX_DIAGNOSTIC_CHARS) return value;

	const end = avoidLoneSurrogate(value, MAX_DIAGNOSTIC_CHARS);

	return `${value.slice(0, end)}...`;
}

// API -------------------------------------------------------------------------

function createErrorEvent(
	model: Model<"gama-messages">,
	error: unknown,
	aborted: boolean,
	partial: AssistantMessage | undefined,
): AssistantMessageEvent {
	const reason = aborted ? "aborted" : "error";
	const assistantMessage: AssistantMessage =
		partial ?? createEmptyAssistantMessage(model);

	assistantMessage.stopReason = reason;
	assistantMessage.errorMessage = thrownMessage(error);

	if (!aborted && error instanceof GamaMessagesResponseError) {
		appendAssistantMessageDiagnostic(
			assistantMessage,
			createAssistantMessageDiagnostic(
				"gama_messages_response_failure",
				error,
				error.diagnosticDetails,
			),
		);
	}

	return { type: "error", reason, error: assistantMessage };
}

// event converter

function createEventConverter(model: Model<"gama-messages">): {
	convert: (event: GamaMessagesEvent) => AssistantMessageEvent;
	partial: AssistantMessage;
} {
	const partial: AssistantMessage = {
		...createEmptyAssistantMessage(model),
		textPhaseAware: true,
	};
	const toolJson = new Map<number, string>();

	const applyTerminal = (event: GamaMessagesTerminalEvent) => {
		partial.stopReason = event.reason;
		partial.usage = event.usage;
		partial.responseId = event.responseId;

		if (event.type === "error") partial.errorMessage = event.errorMessage;
		if (event.providerThinkingLevel !== undefined) {
			partial.providerThinkingLevel = event.providerThinkingLevel;
		}

		appendRewriteDiagnostic(partial, event.rewrite);
	};

	const convert = (event: GamaMessagesEvent): AssistantMessageEvent => {
		switch (event.type) {
			case "done":
				applyTerminal(event);

				return { type: "done", reason: event.reason, message: partial };
			case "error":
				applyTerminal(event);

				return { type: "error", reason: event.reason, error: partial };
			case "start":
				break;
			case "text_start":
				partial.content[event.contentIndex] = { type: "text", text: "" };
				break;
			case "text_delta":
				(partial.content[event.contentIndex] as { text: string }).text +=
					event.delta;
				break;
			case "text_end":
				Object.assign(
					partial.content[event.contentIndex] as { text: string },
					{
						text: event.content,
						textSignature: event.contentSignature,
					},
				);
				break;
			case "thinking_start":
				partial.content[event.contentIndex] = {
					type: "thinking",
					thinking: "",
				};
				break;
			case "thinking_delta":
				(
					partial.content[event.contentIndex] as { thinking: string }
				).thinking += event.delta;
				break;
			case "thinking_end":
				Object.assign(
					partial.content[event.contentIndex] as { thinking: string },
					{
						thinking: event.content,
						thinkingSignature: event.contentSignature,
						redacted: event.redacted,
					},
				);
				break;
			case "toolcall_start":
				partial.content[event.contentIndex] = {
					type: "toolCall",
					id: event.id,
					name: event.toolName,
					arguments: {},
				};
				toolJson.set(event.contentIndex, "");
				break;
			case "toolcall_delta": {
				const json = `${toolJson.get(event.contentIndex) ?? ""}${event.delta}`;
				toolJson.set(event.contentIndex, json);
				(partial.content[event.contentIndex] as ToolCall).arguments =
					parseStreamingJson<ToolCall["arguments"]>(json);
				break;
			}
			case "toolcall_end":
				Object.assign(
					partial.content[event.contentIndex] as ToolCall,
					event.toolCall,
				);
				toolJson.delete(event.contentIndex);
				return {
					type: "toolcall_end",
					contentIndex: event.contentIndex,
					toolCall: partial.content[event.contentIndex] as ToolCall,
					partial,
				};
		}

		return { ...event, partial } as AssistantMessageEvent;
	};

	return { convert, partial };
}

// PUBLIC API ------------------------------------------------------------------

function buildPayload(
	model: Model<"gama-messages">,
	context: TranscriptContext,
	options?: GamaMessagesOptions,
): unknown {
	return {
		model: model.id,
		context,
		options: {
			temperature: options?.temperature,
			maxTokens: options?.maxTokens,
			reasoning: options?.reasoning,
			cacheRetention: resolveCacheRetention(
				options?.cacheRetention,
				options?.env,
			),
			sessionId: options?.sessionId,
			toolChoice: options?.toolChoice,
		},
	};
}

export const stream: StreamFunction<"gama-messages", GamaMessagesOptions> = (
	model,
	context,
	options,
) => {
	const eventStream = new ReplyStream();
	const converter = createEventConverter(model);

	void (async () => {
		try {
			const apiKey = requireApiKey(model.provider, options?.apiKey);

			const url = new URL(`${model.baseUrl.replace(/\/+$/u, "")}/messages`);
			if (options?.debug) {
				url.searchParams.set("debug", "1");
			}

			let payload: unknown = buildPayload(model, context, options);
			const nextPayload = await options?.onPayload?.(payload, model);
			if (nextPayload !== undefined) {
				payload = nextPayload;
			}

			const response = await (options?.fetch ?? globalThis.fetch)(url, {
				method: "POST",
				headers: {
					authorization: `Bearer ${apiKey}`,
					accept: "text/event-stream",
					"content-type": "application/json",
					...providerHeadersToRecord(options?.headers),
				},
				body: JSON.stringify(payload),
				signal: options?.signal,
			});

			await options?.onResponse?.(
				{
					status: response.status,
					headers: headersToRecord(response.headers),
				},
				model,
			);

			if (!response.ok) {
				const body = await response.text();
				throw createGamaMessagesResponseError(model, url, response, body);
			}
			if (!response.body) {
				throw new Error(`Missing body: ${model.provider}`);
			}

			for await (const gamaEvent of readGamaMessagesEvents(
				response.body,
				options?.signal,
			)) {
				await options?.onProviderStreamEvent?.(gamaEvent, model);
				const event = converter.convert(gamaEvent);
				eventStream.push(event);
				if (event.type === "done" || event.type === "error") {
					return;
				}
			}

			throw new Error(`No terminal event: ${model.provider}`);
		} catch (error) {
			eventStream.push(
				createErrorEvent(
					model,
					error,
					options?.signal?.aborted ?? false,
					converter.partial,
				),
			);
		}
	})();

	return eventStream;
};

export const streamSimple: StreamFunction<
	"gama-messages",
	SimpleStreamOptions
> = (
	model: Model<"gama-messages">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): ReplyStream => {
	const extra = options as GamaMessagesOptions | undefined;
	return stream(model, context, {
		...options,
		reasoning: options?.reasoning,
		toolChoice: options?.toolChoice,
		debug: extra?.debug,
	});
};

// event boundary

function findEventBoundary(
	buffer: string,
): { index: number; length: number } | undefined {
	const match = /\r\n\r\n|\r\n\r|\r\n\n|\r\r\n|\n\r\n|\r\r|\n\r|\n\n/u.exec(
		buffer,
	);
	if (!match) return undefined;

	const endsWithCR =
		match[0].endsWith("\r") &&
		match.index + match[0].length === buffer.length;
	if (endsWithCR) return undefined;

	return { index: match.index, length: match[0].length };
}

async function* readGamaMessagesEvents(
	stream: ReadableStream<Uint8Array>,
	signal?: AbortSignal,
): AsyncGenerator<GamaMessagesEvent> {
	const decoder = new TextDecoder();
	const reader = stream.getReader();
	let buffer = "";

	try {
		while (true) {
			if (signal?.aborted) throw new Error(ABORTED_MESSAGE);
			const read = reader.read();
			const { done, value } = signal
				? await raceWithAbortSignal(read, signal)
				: await read;
			buffer += done
				? decoder.decode()
				: decoder.decode(value, { stream: true });
			assertStreamEventSize(buffer.length);

			let boundary = findEventBoundary(buffer);
			while (boundary) {
				const event = parseGamaMessagesEvent(
					buffer.slice(0, boundary.index),
				);
				if (event) {
					yield event;
				}
				buffer = buffer.slice(boundary.index + boundary.length);
				boundary = findEventBoundary(buffer);
			}

			if (done) {
				break;
			}
		}

		if (buffer.trim()) {
			const event = parseGamaMessagesEvent(buffer);
			if (event) {
				yield event;
			}
		}
	} finally {
		// best effort
		await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}
