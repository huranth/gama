// LAZY API --------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import type {
	AssistantMessage,
	AssistantMessageEvent,
	Model,
	ProviderStreams,
} from "../src/types.ts";
import type { ReplyStream } from "../src/utils/event-stream.ts";
import { lazyApi, lazyStream } from "../src/wire/lazy.ts";

// model

const model: Model<"anthropic-messages"> = {
	id: "claude-test",
	name: "Claude Test",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://example.invalid",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 1000,
	maxTokens: 100,
};

// message

function message(
	text: string,
	stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-test",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		timestamp: 0,
	};
}

// source

function source(
	result: AssistantMessage,
): AsyncIterable<AssistantMessageEvent> & {
	result(): Promise<AssistantMessage>;
} {
	const events: AssistantMessageEvent[] = [
		{ type: "start", partial: result },
		{ type: "text_start", contentIndex: 0, partial: result },
		{ type: "text_delta", contentIndex: 0, delta: "hello", partial: result },
		{ type: "text_end", contentIndex: 0, content: "hello", partial: result },
		{ type: "done", reason: "stop", message: result },
	];

	return {
		async *[Symbol.asyncIterator]() {
			for (const event of events) yield event;
		},
		result: async () => result,
	};
}

// collect

async function collect(stream: ReplyStream) {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

describe("lazyStream", () => {
	it("forwards events and the final result", async () => {
		const reply = lazyStream(model, async () => source(message("hello")));
		const events = await collect(reply);
		const result = await reply.result();

		expect(events.map((event) => event.type)).toEqual([
			"start",
			"text_start",
			"text_delta",
			"text_end",
			"done",
		]);
		expect(result.content).toEqual([{ type: "text", text: "hello" }]);
	});

	it("turns setup failures into an error message", async () => {
		const reply = lazyStream(model, async () => {
			throw new Error("boom");
		});
		const events = await collect(reply);
		const result = await reply.result();

		expect(events.map((event) => event.type)).toEqual(["error"]);
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toBe("boom");
	});

	it("stringifies non-error setup failures", async () => {
		const reply = lazyStream(model, async () => {
			throw "plain";
		});
		const result = await reply.result();

		expect(result.errorMessage).toBe("plain");
	});
});

describe("lazyApi", () => {
	it("loads the implementation only when a stream starts", async () => {
		let loads = 0;
		const api = lazyApi(async () => {
			loads += 1;
			return {
				stream: () => source(message("stream")) as unknown as ReplyStream,
				streamSimple: () =>
					source(message("simple")) as unknown as ReplyStream,
			} as unknown as ProviderStreams;
		}) as unknown as ProviderStreams & {
			stream: (...args: unknown[]) => ReplyStream;
		};

		expect(loads).toBe(0);
		const result = await api
			.stream(model, { messages: [] } as never)
			.result();
		expect(loads).toBe(1);
		expect(result.content).toEqual([{ type: "text", text: "stream" }]);
	});

	it("only exposes deferred methods when capabilities allow them", async () => {
		const plain = lazyApi(async () => ({}) as ProviderStreams);
		expect(plain.fetchDeferred).toBeUndefined();
		expect(plain.cancelDeferred).toBeUndefined();

		const deferred = lazyApi(async () => ({}) as ProviderStreams, {
			fetchDeferred: true,
			cancelDeferred: true,
		});
		expect(deferred.fetchDeferred).toBeDefined();
		expect(deferred.cancelDeferred).toBeDefined();
	});

	it("forwards deferred fetches and cancellations", async () => {
		let fetched: unknown[] | undefined;
		let cancelled: unknown[] | undefined;
		const api = lazyApi(
			async () =>
				({
					fetchDeferred: (...args: unknown[]) => {
						fetched = args;
						return source(message("deferred"));
					},
					cancelDeferred: async (...args: unknown[]) => {
						cancelled = args;
					},
				}) as unknown as ProviderStreams,
			{ fetchDeferred: true, cancelDeferred: true },
		);
		const handle = { id: "handle" };

		const result = await api.fetchDeferred!(
			model,
			handle as never,
			{},
		).result();
		expect(fetched).toEqual([model, handle, {}]);
		expect(result.content).toEqual([{ type: "text", text: "deferred" }]);

		await api.cancelDeferred!(model, handle as never, {});
		expect(cancelled).toEqual([model, handle, {}]);
	});

	it("reports deferred operations missing from the implementation", async () => {
		const api = lazyApi(async () => ({}) as ProviderStreams, {
			fetchDeferred: true,
			cancelDeferred: true,
		});

		const fetched = await api.fetchDeferred!(model, {} as never, {}).result();
		expect(fetched.errorMessage).toBe("Deferred unsupported");

		await expect(api.cancelDeferred!(model, {} as never, {})).rejects.toThrow(
			"Cancel unsupported",
		);
	});
});
