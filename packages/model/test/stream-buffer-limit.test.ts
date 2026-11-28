// STREAM BUFFER LIMIT ---------------------------------------------------------

import { describe, expect, it } from "vitest";
import type { FetchFunction, Model } from "../src/types.ts";
import {
	assertStreamEventSize,
	MAX_STREAM_EVENT_CHARS,
} from "../src/utils/stream-buffer.ts";
import { normalizeContext } from "../src/utils/transcript.ts";
import { streamSimple as streamAnthropic } from "../src/wire/anthropic-messages.ts";

const model: Model<"anthropic-messages"> = {
	id: "test-model",
	name: "Test Model",
	api: "anthropic-messages",
	provider: "test-provider",
	baseUrl: "https://upstream.test/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 10_000,
	maxTokens: 1_000,
};

const context = normalizeContext({
	messages: [{ role: "user", content: "hello", timestamp: 1 }],
});

describe("stream event size cap", () => {
	it("accepts an event at the limit and rejects one above it", () => {
		expect(() => assertStreamEventSize(MAX_STREAM_EVENT_CHARS)).not.toThrow();
		expect(() => assertStreamEventSize(MAX_STREAM_EVENT_CHARS + 1)).toThrow(
			new RegExp(`Stream event exceeds ${MAX_STREAM_EVENT_CHARS}`),
		);
	});

	it("fails an oversized single streamed line", async () => {
		const fetch: FetchFunction = async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(
							new TextEncoder().encode(
								`data: ${"x".repeat(MAX_STREAM_EVENT_CHARS + 1)}`,
							),
						);
						controller.close();
					},
				}),
				{ status: 200, headers: { "content-type": "text/event-stream" } },
			);

		const message = await streamAnthropic(model, context, {
			apiKey: "test-key",
			fetch,
			maxRetries: 0,
		}).result();

		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toMatch(/Stream event exceeds/);
	});
});
