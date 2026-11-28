// MISTRAL PAYLOAD -------------------------------------------------------------

import { describe, expect, it } from "vitest";
import type {
	AssistantMessageEvent,
	Model,
	Tool,
	TranscriptContext,
} from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";
import {
	type MistralOptions,
	stream,
	streamSimple,
} from "../src/wire/mistral-conversations.ts";

// model

function mistralModel(overrides: Partial<Model<"mistral-conversations">> = {}) {
	const model: Model<"mistral-conversations"> = {
		id: "mistral-large-latest",
		name: "Mistral Large",
		api: "mistral-conversations",
		provider: "mistral",
		baseUrl: "https://example.invalid/api/",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
	};
	return { ...model, ...overrides };
}

// tool

function tool(): Tool {
	return {
		name: "bash",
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
		systemPrompt: "Be helpful",
		messages: [{ role: "user", content: "Hello", timestamp: 0 }],
		tools,
	});
}

// stream body

function sseBody(
	events: string[],
	separator = "\n\n",
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	const body = events.map((event) => `data: ${event}${separator}`).join("");
	return new ReadableStream({
		start(controller) {
			controller.enqueue(encoder.encode(body));
			controller.close();
		},
	});
}

// response

function sseResponse(...events: string[]): Response {
	return new Response(sseBody(events), {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

// fetch capture

function captureFetch() {
	const requests: { url: string; init: RequestInit }[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		requests.push({ url: String(input), init: init ?? {} });
		return sseResponse('{"choices":[{"delta":{},"finish_reason":"stop"}]}');
	};
	return { fetcher, requests };
}

// payload capture

async function capturePayload(
	options: Partial<MistralOptions> = {},
	model = mistralModel(),
	tools: Tool[] = [tool()],
) {
	let payload: Record<string, unknown> | undefined;
	const message = await stream(model, context(tools), {
		apiKey: "test",
		fetch: async () =>
			sseResponse('{"choices":[{"delta":{},"finish_reason":"stop"}]}'),
		onPayload: (request) => {
			payload = request as Record<string, unknown>;
			throw new Error("payload captured");
		},
		...options,
	}).result();

	expect(message.errorMessage).toContain("payload captured");
	expect(payload).toBeDefined();
	return payload!;
}

describe("mistral request payload", () => {
	it("maps messages, tools, sampling, reasoning, and prompt caching", async () => {
		const payload = await capturePayload({
			temperature: 0.3,
			maxTokens: 256,
			toolChoice: { type: "function", function: { name: "bash" } },
			promptMode: "reasoning",
			reasoningEffort: "medium",
			sessionId: "session-1",
		});

		expect(payload).toMatchObject({
			model: "mistral-large-latest",
			stream: true,
			temperature: 0.3,
			maxTokens: 256,
			promptMode: "reasoning",
			reasoningEffort: "medium",
			promptCacheKey: "session-1",
			toolChoice: { type: "function", function: { name: "bash" } },
		});
		const messages = payload.messages as Array<Record<string, unknown>>;
		expect(messages[0]).toEqual({ role: "system", content: "Be helpful" });
		expect(messages[1]).toEqual({ role: "user", content: "Hello" });
		const tools = payload.tools as Array<Record<string, unknown>>;
		expect(tools).toHaveLength(1);
		expect(tools[0]).toMatchObject({
			type: "function",
			function: { name: "bash", description: "Run a command" },
		});
	});

	it("omits prompt caching when retention is disabled", async () => {
		const payload = await capturePayload({
			sessionId: "session-1",
			cacheRetention: "none",
		});
		expect(payload.promptCacheKey).toBeUndefined();
	});

	it("sends the session affinity header and joins base paths", async () => {
		const { fetcher, requests } = captureFetch();
		await stream(mistralModel(), context(), {
			apiKey: "secret",
			sessionId: "affinity-1",
			fetch: fetcher,
		}).result();

		expect(requests[0].url).toBe(
			"https://example.invalid/api/v1/chat/completions",
		);
		const headers = new Headers(requests[0].init.headers);
		expect(headers.get("authorization")).toBe("Bearer secret");
		expect(headers.get("x-affinity")).toBe("affinity-1");
		expect(headers.get("content-type")).toBe("application/json");
	});

	it("honors explicit affinity overrides and removes null headers", async () => {
		const { fetcher, requests } = captureFetch();
		await stream(
			mistralModel({ headers: { "x-affinity": "model-affinity" } }),
			context(),
			{
				apiKey: "secret",
				sessionId: "affinity-1",
				fetch: fetcher,
			},
		).result();
		const withModel = new Headers(requests[0].init.headers);
		expect(withModel.get("x-affinity")).toBe("model-affinity");

		const { fetcher: deletingFetcher, requests: deletingRequests } =
			captureFetch();
		await stream(mistralModel(), context(), {
			apiKey: "secret",
			sessionId: "affinity-1",
			headers: { "x-affinity": null },
			fetch: deletingFetcher,
		}).result();
		expect(
			new Headers(deletingRequests[0].init.headers).get("x-affinity"),
		).toBeNull();
	});
});

describe("mistral streaming", () => {
	it("accumulates text and tool call arguments", async () => {
		const reply = stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: async () =>
				sseResponse(
					'{"id":"cmpl-1","choices":[{"delta":{"content":"Hel"}}]}',
					'{"choices":[{"delta":{"content":"lo"}}]}',
					'{"choices":[{"delta":{"tool_calls":[{"id":"Call_123456789","index":0,"function":{"name":"bash","arguments":"{\\"comm"}}]}}]}',
					'{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"","arguments":"and\\":\\"ls\\"}"}}]}}]}',
					'{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
					"[DONE]",
				),
		});
		const events: AssistantMessageEvent[] = [];
		const collected = (async () => {
			for await (const event of reply) events.push(event);
		})();
		const message = await reply.result();
		await collected;

		expect(message.responseId).toBe("cmpl-1");
		expect(message.content).toEqual([
			{ type: "text", text: "Hello" },
			{
				type: "toolCall",
				id: "Call_123456789",
				name: "bash",
				arguments: { command: "ls" },
			},
		]);
		expect(message.stopReason).toBe("toolUse");
		expect(
			events.filter((event) => event.type === "toolcall_delta"),
		).toHaveLength(2);
		expect(
			events.filter((event) => event.type === "toolcall_end"),
		).toHaveLength(1);
	});

	it("streams thinking content before text", async () => {
		const message = await stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: async () =>
				sseResponse(
					'{"choices":[{"delta":{"content":[{"type":"thinking","thinking":[{"text":"step"}]}]}}]}',
					'{"choices":[{"delta":{"content":[{"type":"text","text":"answer"}]}}]}',
					'{"choices":[{"delta":{},"finish_reason":"stop"}]}',
				),
		}).result();

		expect(message.content).toEqual([
			{ type: "thinking", thinking: "step" },
			{ type: "text", text: "answer" },
		]);
	});

	it("maps cached prompt usage and falls back to summed totals", async () => {
		const cached = await stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: async () =>
				sseResponse(
					'{"usage":{"prompt_tokens":100,"completion_tokens":5,"total_tokens":200,"prompt_tokens_details":{"cached_tokens":30}},"choices":[]}',
					'{"choices":[{"delta":{},"finish_reason":"stop"}]}',
				),
		}).result();
		expect(cached.usage).toMatchObject({
			input: 70,
			output: 5,
			cacheRead: 30,
			cacheWrite: 0,
			totalTokens: 200,
		});

		const summed = await stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: async () =>
				sseResponse(
					'{"usage":{"prompt_tokens":10,"completion_tokens":4,"prompt_tokens_details":{"cached_tokens":2}},"choices":[]}',
					'{"choices":[{"delta":{},"finish_reason":"stop"}]}',
				),
		}).result();
		expect(summed.usage).toMatchObject({
			input: 8,
			output: 4,
			cacheRead: 2,
			totalTokens: 14,
		});
	});

	it("maps every finish reason", async () => {
		const cases = [
			["length", "length"],
			["model_length", "length"],
			["stop", "stop"],
		] as const;
		for (const [reason, expected] of cases) {
			const message = await stream(mistralModel(), context(), {
				apiKey: "test",
				fetch: async () =>
					sseResponse(
						`{"choices":[{"delta":{},"finish_reason":"${reason}"}]}`,
					),
			}).result();
			expect(message.stopReason).toBe(expected);
		}

		const error = await stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: async () =>
				sseResponse('{"choices":[{"delta":{},"finish_reason":"error"}]}'),
		}).result();
		expect(error.stopReason).toBe("error");
		expect(error.errorMessage).toBe("Provider stopped with: error");

		const unknown = await stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: async () =>
				sseResponse('{"choices":[{"delta":{},"finish_reason":"mystery"}]}'),
		}).result();
		expect(unknown.errorMessage).toBe("Provider stopped with: mystery");
	});

	it("accepts CRLF event boundaries", async () => {
		const body = new TextEncoder().encode(
			'data: {"choices":[{"delta":{"content":"line"},"finish_reason":"stop"}]}\r\n\r\n',
		);
		const response = new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(body);
					controller.close();
				},
			}),
			{ status: 200 },
		);
		const message = await stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: async () => response,
		}).result();

		expect(message.content).toEqual([{ type: "text", text: "line" }]);
	});

	it("allows onPayload to replace the request", async () => {
		const { fetcher, requests } = captureFetch();
		await stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: fetcher,
			onPayload: (payload) => ({
				...(payload as Record<string, unknown>),
				temperature: 0.9,
			}),
		}).result();

		expect(JSON.parse(String(requests[0].init.body)).temperature).toBe(0.9);
	});

	it("fails when the response has no body or no finish reason", async () => {
		const noBody = await stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: async () => new Response(null, { status: 200 }),
		}).result();
		expect(noBody.errorMessage).toContain("Missing response body");

		const pending = await stream(mistralModel(), context(), {
			apiKey: "test",
			fetch: async () =>
				sseResponse('{"choices":[{"delta":{"content":"x"}}]}'),
		}).result();
		expect(pending.errorMessage).toBe("No finish reason");
	});

	it("marks aborted streams and requires an API key", async () => {
		const controller = new AbortController();
		controller.abort();
		const aborted = await stream(mistralModel(), context(), {
			apiKey: "test",
			signal: controller.signal,
			fetch: async () =>
				sseResponse('{"choices":[{"delta":{},"finish_reason":"stop"}]}'),
		}).result();
		expect(aborted.stopReason).toBe("aborted");

		const missing = await stream(mistralModel(), context(), {
			fetch: async () =>
				sseResponse('{"choices":[{"delta":{},"finish_reason":"stop"}]}'),
		}).result();
		expect(missing.errorMessage).toContain("No API key");
	});
});

describe("mistral streamSimple", () => {
	it("maps reasoning through the model thinking level map", async () => {
		let payload: Record<string, unknown> | undefined;
		const model = mistralModel({ thinkingLevelMap: { high: "max" } });
		await streamSimple(model, context(), {
			apiKey: "test",
			reasoning: "high",
			onPayload: (request) => {
				payload = request as Record<string, unknown>;
				throw new Error("payload captured");
			},
			fetch: async () =>
				sseResponse('{"choices":[{"delta":{},"finish_reason":"stop"}]}'),
		}).result();

		expect(payload?.reasoningEffort).toBe("max");
		expect(payload?.promptMode).toBeUndefined();
	});

	it("uses prompt mode when a reasoning model has no level map", async () => {
		let payload: Record<string, unknown> | undefined;
		await streamSimple(mistralModel(), context(), {
			apiKey: "test",
			reasoning: "high",
			onPayload: (request) => {
				payload = request as Record<string, unknown>;
				throw new Error("payload captured");
			},
			fetch: async () =>
				sseResponse('{"choices":[{"delta":{},"finish_reason":"stop"}]}'),
		}).result();

		expect(payload?.promptMode).toBe("reasoning");
	});

	it("requires an API key synchronously", () => {
		expect(() => streamSimple(mistralModel(), context(), {})).toThrow(
			"No API key",
		);
	});
});
