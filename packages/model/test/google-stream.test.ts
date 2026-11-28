// GOOGLE STREAM ---------------------------------------------------------------

import type { GenerateContentResponse } from "@google/genai";
import { describe, expect, it } from "vitest";
import type {
	AssistantMessage,
	AssistantMessageEvent,
	Model,
	Tool,
	TranscriptContext,
} from "../src/types.ts";
import { ReplyStream } from "../src/utils/event-stream.ts";
import { normalizeContext } from "../src/utils/transcript.ts";
import {
	buildGoogleParams,
	consumeGoogleStream,
	type GoogleRequestOptions,
	resolveTimeoutMs,
	stripBlockIndexes,
} from "../src/wire/google-stream.ts";

// model

function googleModel(id = "gemini-2.5-flash"): Model<"google-generative-ai"> {
	return {
		id,
		name: id,
		api: "google-generative-ai",
		provider: "google",
		baseUrl: "https://example.invalid",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 8192,
	};
}

// tool

function tool(name = "bash"): Tool {
	return {
		name,
		description: "Run a command",
		parameters: {
			type: "object",
			properties: { command: { type: "string" } },
			required: ["command"],
		} as unknown as Tool["parameters"],
	};
}

// context

function context(tools: Tool[] = []): TranscriptContext {
	return normalizeContext({
		systemPrompt: "System prompt",
		messages: [{ role: "user", content: "Hello", timestamp: 0 }],
		tools,
	});
}

// output

function output(): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "google-generative-ai",
		provider: "google",
		model: "gemini-2.5-flash",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: 0,
	};
}

// chunks

async function* chunks(
	...values: GenerateContentResponse[]
): AsyncIterable<GenerateContentResponse> {
	for (const value of values) yield value;
}

// chunk

function chunk(value: Record<string, unknown>): GenerateContentResponse {
	return value as unknown as GenerateContentResponse;
}

// run consume

async function consume(
	values: GenerateContentResponse[],
	options?: GoogleRequestOptions,
	pendingMessage = "No finish reason",
) {
	const stream = new ReplyStream();
	const message = output();
	const events: AssistantMessageEvent[] = [];
	const collected = (async () => {
		for await (const event of stream) events.push(event);
	})();

	try {
		await consumeGoogleStream({
			googleStream: chunks(...values),
			stream,
			output: message,
			model: googleModel(),
			options,
			pendingMessage,
		});
	} catch (error) {
		stream.end(message);
		await collected;
		throw error;
	}
	await collected;

	return { events, message };
}

describe("Google stream helpers", () => {
	it("normalizes finite positive timeouts only", () => {
		expect(resolveTimeoutMs(undefined)).toBeUndefined();
		expect(resolveTimeoutMs(Number.NaN)).toBeUndefined();
		expect(resolveTimeoutMs(Number.POSITIVE_INFINITY)).toBeUndefined();
		expect(resolveTimeoutMs(0)).toBeUndefined();
		expect(resolveTimeoutMs(-5)).toBeUndefined();
		expect(resolveTimeoutMs(1500.9)).toBe(1500);
	});

	it("removes block indexes without touching other fields", () => {
		const message = {
			content: [
				{ type: "text", text: "hello", index: 0 },
				{
					type: "toolCall",
					id: "1",
					name: "bash",
					arguments: {},
					index: 1,
				},
			],
		} as unknown as AssistantMessage;

		stripBlockIndexes(message);

		expect(message.content).toEqual([
			{ type: "text", text: "hello" },
			{ type: "toolCall", id: "1", name: "bash", arguments: {} },
		]);
	});
});

describe("buildGoogleParams", () => {
	it("maps sampling options, system prompt, and tools", () => {
		const params = buildGoogleParams(googleModel(), context([tool()]), {
			temperature: 0.25,
			maxTokens: 512,
			toolChoice: "none",
		});

		expect(params.model).toBe("gemini-2.5-flash");
		expect(params.config?.temperature).toBe(0.25);
		expect(params.config?.maxOutputTokens).toBe(512);
		expect(params.config?.systemInstruction).toBe("System prompt");
		expect(params.config?.tools).toHaveLength(1);
		expect(params.config?.toolConfig?.functionCallingConfig?.mode).toBe(
			"NONE",
		);
	});

	it("omits tools and tool config when no tools are active", () => {
		const params = buildGoogleParams(googleModel(), context(), {
			toolChoice: "any",
		});

		expect(params.config?.tools).toBeUndefined();
		expect(params.config?.toolConfig).toBeUndefined();
	});

	it("disables thinking when requested and enables a token budget otherwise", () => {
		const disabled = buildGoogleParams(googleModel(), context(), {
			thinking: { enabled: false },
		});
		expect(disabled.config?.thinkingConfig).toBeDefined();
		expect(disabled.config?.thinkingConfig?.includeThoughts).not.toBe(true);

		const enabled = buildGoogleParams(googleModel(), context(), {
			thinking: { enabled: true, budgetTokens: 1024 },
		});
		expect(enabled.config?.thinkingConfig).toMatchObject({
			includeThoughts: true,
			thinkingBudget: 1024,
		});
	});

	it("ignores thinking options for non-reasoning models", () => {
		const model = { ...googleModel(), reasoning: false };
		const params = buildGoogleParams(model, context(), {
			thinking: { enabled: true, budgetTokens: 10 },
		});

		expect(params.config?.thinkingConfig).toBeUndefined();
	});

	it("rejects a pre-aborted signal and forwards a live one", () => {
		const aborted = new AbortController();
		aborted.abort();
		expect(() =>
			buildGoogleParams(googleModel(), context(), {
				signal: aborted.signal,
			}),
		).toThrow("Request aborted");

		const live = new AbortController();
		const params = buildGoogleParams(googleModel(), context(), {
			signal: live.signal,
		});
		expect(params.config?.abortSignal).toBe(live.signal);
	});
});

describe("consumeGoogleStream", () => {
	it("streams thinking before text and closes each block", async () => {
		const { events, message } = await consume([
			chunk({
				responseId: "response-1",
				candidates: [
					{
						content: {
							parts: [
								{ text: "plan", thought: true },
								{ text: "answer" },
							],
						},
						finishReason: "STOP",
					},
				],
			}),
		]);

		expect(message.responseId).toBe("response-1");
		expect(message.content).toEqual([
			{ type: "thinking", thinking: "plan", thinkingSignature: undefined },
			{ type: "text", text: "answer" },
		]);
		expect(events.map((event) => event.type)).toEqual([
			"start",
			"thinking_start",
			"thinking_delta",
			"thinking_end",
			"text_start",
			"text_delta",
			"text_end",
			"done",
		]);
		expect(message.stopReason).toBe("stop");
	});

	it("maps usage, cached tokens, and reasoning tokens", async () => {
		const { message } = await consume([
			chunk({
				candidates: [
					{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" },
				],
				usageMetadata: {
					promptTokenCount: 100,
					cachedContentTokenCount: 40,
					candidatesTokenCount: 8,
					thoughtsTokenCount: 2,
					totalTokenCount: 150,
				},
			}),
		]);

		expect(message.usage).toMatchObject({
			input: 60,
			output: 10,
			cacheRead: 40,
			cacheWrite: 0,
			reasoning: 2,
			totalTokens: 150,
		});
	});

	it("keeps tool calls and upgrades a stop to toolUse", async () => {
		const { events, message } = await consume([
			chunk({
				candidates: [
					{
						content: {
							parts: [
								{
									functionCall: {
										id: "call-1",
										name: "bash",
										args: { command: "ls" },
									},
								},
							],
						},
						finishReason: "STOP",
					},
				],
			}),
		]);

		expect(message.stopReason).toBe("toolUse");
		expect(message.content).toEqual([
			{
				type: "toolCall",
				id: "call-1",
				name: "bash",
				arguments: { command: "ls" },
			},
		]);
		expect(events.some((event) => event.type === "toolcall_start")).toBe(
			true,
		);
		expect(events.some((event) => event.type === "toolcall_end")).toBe(true);
	});

	it("generates ids for missing and duplicate function calls", async () => {
		const { message } = await consume([
			chunk({
				candidates: [
					{
						content: {
							parts: [
								{ functionCall: { id: "same", name: "one", args: {} } },
								{ functionCall: { id: "same", name: "two", args: {} } },
								{ functionCall: { name: "three", args: {} } },
							],
						},
						finishReason: "STOP",
					},
				],
			}),
		]);

		const ids = message.content.map((block) =>
			block.type === "toolCall" ? block.id : "",
		);
		expect(ids[0]).toBe("same");
		expect(ids[1]).not.toBe("same");
		expect(ids[2]).toMatch(/^three_/);
	});

	it("carries thought signatures onto text and tool calls", async () => {
		const { message } = await consume([
			chunk({
				candidates: [
					{
						content: {
							parts: [
								{ text: "answer", thoughtSignature: "c2lnLXRleHQ=" },
								{
									functionCall: {
										id: "call-1",
										name: "bash",
										args: {},
									},
								},
							],
						},
						finishReason: "STOP",
					},
				],
			}),
		]);

		expect(message.content[0]).toMatchObject({
			type: "text",
			textSignature: "c2lnLXRleHQ=",
		});
	});

	it("reports provider completion reasons", async () => {
		const length = await consume([
			chunk({
				candidates: [
					{
						content: { parts: [{ text: "cut" }] },
						finishReason: "MAX_TOKENS",
					},
				],
			}),
		]);
		expect(length.message.stopReason).toBe("length");

		await expect(
			consume([
				chunk({
					candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }],
				}),
			]),
		).rejects.toThrow("Provider error: SAFETY");
	});

	it("rejects pending, aborted, and error completions", async () => {
		await expect(
			consume([
				chunk({ candidates: [{ content: { parts: [{ text: "x" }] } }] }),
			]),
		).rejects.toThrow("No finish reason");

		const aborted = new AbortController();
		aborted.abort();
		await expect(
			consume(
				[
					chunk({
						candidates: [
							{
								content: { parts: [{ text: "x" }] },
								finishReason: "STOP",
							},
						],
					}),
				],
				{ signal: aborted.signal },
			),
		).rejects.toThrow("Request was aborted");
	});

	it("delivers every provider chunk to the observer", async () => {
		const seen: unknown[] = [];
		const model = googleModel();
		const stream = new ReplyStream();
		const message = output();
		await consumeGoogleStream({
			googleStream: chunks(
				chunk({ candidates: [{ content: { parts: [{ text: "a" }] } }] }),
				chunk({
					candidates: [
						{ content: { parts: [{ text: "b" }] }, finishReason: "STOP" },
					],
				}),
			),
			stream,
			output: message,
			model,
			options: {
				onProviderStreamEvent: (event) => {
					seen.push(event);
				},
			},
			pendingMessage: "missing",
		});

		expect(seen).toHaveLength(2);
		expect(message.content).toEqual([{ type: "text", text: "ab" }]);
	});
});
