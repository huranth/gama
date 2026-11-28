// BRANCH SUMMARIZATION --------------------------------------------------------

import type { StreamFn } from "@huranth/gama-agent-core";
import {
	type AssistantMessage,
	createReplyStream,
	fauxAssistantMessage,
	type Model,
	type SimpleStreamOptions,
} from "@huranth/gama-ai";
import { describe, expect, it } from "vitest";
import { generateBranchSummary } from "../src/core/comp/index.ts";
import type { SessionEntry } from "../src/core/sessions.ts";

// CONSTANTS -------------------------------------------------------------------

const model: Model<"anthropic-messages"> = {
	id: "test-model",
	name: "Test Model",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://api.anthropic.com",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200000,
	maxTokens: 8192,
};

const entries: SessionEntry[] = [
	{
		type: "message",
		id: "branch-user",
		parentId: null,
		timestamp: new Date(1).toISOString(),
		message: { role: "user", content: "Abandoned request", timestamp: 1 },
	},
];

// response

function response(content: AssistantMessage["content"]): AssistantMessage {
	return {
		...fauxAssistantMessage(""),
		content,
		api: model.api,
		provider: model.provider,
		model: model.id,
	};
}

describe("branch summarization", () => {
	it("does not override tool choice for branch summaries", async () => {
		let requestOptions: SimpleStreamOptions | undefined;
		const streamFn: StreamFn = (_model, _context, options) => {
			requestOptions = options;
			const stream = createReplyStream();
			queueMicrotask(() =>
				stream.push({
					type: "done",
					reason: "stop",
					message: response([{ type: "text", text: "summary" }]),
				}),
			);
			return stream;
		};

		await generateBranchSummary(entries, {
			model,
			signal: new AbortController().signal,
			streamFn,
		});

		expect(requestOptions?.maxTokens).toBe(1200);
		expect(requestOptions?.toolChoice).toBeUndefined();
	});

	it("clamps the branch summary output cap to the model limit", async () => {
		let requestOptions: SimpleStreamOptions | undefined;
		const streamFn: StreamFn = (_model, _context, options) => {
			requestOptions = options;
			const stream = createReplyStream();
			queueMicrotask(() =>
				stream.push({
					type: "done",
					reason: "stop",
					message: response([{ type: "text", text: "summary" }]),
				}),
			);
			return stream;
		};

		await generateBranchSummary(entries, {
			model: { ...model, maxTokens: 1024 },
			signal: new AbortController().signal,
			streamFn,
		});

		expect(requestOptions?.maxTokens).toBe(1024);
	});

	it("rejects tool calls from branch summaries", async () => {
		const streamFn: StreamFn = () => {
			const stream = createReplyStream();
			queueMicrotask(() =>
				stream.push({
					type: "done",
					reason: "toolUse",
					message: response([
						{
							type: "toolCall",
							id: "tool-call-1",
							name: "read",
							arguments: { path: "README.md" },
						},
					]),
				}),
			);
			return stream;
		};

		const result = await generateBranchSummary(entries, {
			model,
			signal: new AbortController().signal,
			streamFn,
		});

		expect(result.error).toBe("Tool call blocked");
	});

	it("rejects length-limited branch summaries", async () => {
		const streamFn: StreamFn = () => {
			const stream = createReplyStream();
			queueMicrotask(() =>
				stream.push({
					type: "done",
					reason: "length",
					message: {
						...response([{ type: "text", text: "partial" }]),
						stopReason: "length",
					},
				}),
			);
			return stream;
		};

		const result = await generateBranchSummary(entries, {
			model,
			signal: new AbortController().signal,
			streamFn,
		});

		expect(result.error).toBe(
			"Branch summarization failed: generation hit the token cap and the " +
				"summary is incomplete",
		);
	});

	it("rejects an empty summary", async () => {
		const streamFn: StreamFn = () => {
			const stream = createReplyStream();
			queueMicrotask(() =>
				stream.push({
					type: "done",
					reason: "stop",
					message: response([{ type: "text", text: "   " }]),
				}),
			);
			return stream;
		};

		await expect(
			generateBranchSummary(entries, {
				model,
				signal: new AbortController().signal,
				streamFn,
			}),
		).rejects.toThrow("Empty summary");
	});
});
