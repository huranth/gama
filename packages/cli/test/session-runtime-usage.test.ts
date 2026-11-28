// SESSION RUNTIME USAGE -------------------------------------------------------

import type { AgentMessage } from "@huranth/gama-agent-core";
import type { AssistantMessage, Usage } from "@huranth/gama-ai/compat";
import { describe, expect, it, vi } from "vitest";
import { assessCacheHealth } from "../src/core/cache/index.ts";
import {
	buildCacheHealth,
	collectAssistantMessages,
	estimateMessagesTokens,
	FREE_COST,
	getLastAssistantText,
	recordPromptSummaryUsage,
} from "../src/core/session-runtime/usage.ts";
import type { SessionEntry } from "../src/core/sessions.ts";

// usage

function usage(input: number, output = 1): Usage {
	return {
		input,
		output,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: input + output,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

// assistant

function assistant(
	text: string,
	options: {
		provider?: string;
		model?: string;
		responseModel?: string;
		stopReason?: AssistantMessage["stopReason"];
		usage?: Usage;
		content?: AssistantMessage["content"];
	} = {},
): AssistantMessage {
	return {
		role: "assistant",
		api: "openai-completions",
		provider: options.provider ?? "provider",
		model: options.model ?? "model",
		responseModel: options.responseModel,
		content: options.content ?? [{ type: "text", text }],
		usage: options.usage ?? usage(10),
		stopReason: options.stopReason ?? "stop",
		timestamp: 0,
	} as unknown as AssistantMessage;
}

// entry

function entry(message: AssistantMessage): SessionEntry {
	return { type: "message", message } as unknown as SessionEntry;
}

describe("estimateMessagesTokens", () => {
	it("sums message estimates and handles empty lists", () => {
		const messages = [
			{ role: "user", content: "abcd", timestamp: 0 },
			{ role: "user", content: "abcdefgh", timestamp: 0 },
		] as unknown as AgentMessage[];

		expect(estimateMessagesTokens([])).toBe(0);
		expect(estimateMessagesTokens(messages)).toBe(3);
	});
});

describe("assistant text selection", () => {
	it("returns the last non-empty assistant text", () => {
		expect(
			getLastAssistantText([
				{ role: "user", content: "hello", timestamp: 0 } as AgentMessage,
				assistant("  first  "),
				assistant("  final answer  "),
			]),
		).toBe("final answer");
	});

	it("skips empty and aborted-empty assistants", () => {
		expect(
			getLastAssistantText([
				assistant("usable", { stopReason: "error" }),
				assistant("", { stopReason: "aborted", content: [] }),
				assistant("   "),
			]),
		).toBe("usable");
	});

	it("returns undefined without usable assistant text", () => {
		expect(getLastAssistantText([])).toBeUndefined();
		expect(
			getLastAssistantText([assistant("", { content: [] })]),
		).toBeUndefined();
	});

	it("collects only assistant message entries", () => {
		const first = assistant("one");
		const second = assistant("two");
		const entries = [
			entry(first),
			{ type: "usage" } as unknown as SessionEntry,
			entry(second),
		];

		expect(collectAssistantMessages(entries)).toEqual([first, second]);
	});
});

describe("buildCacheHealth", () => {
	it("uses the latest model and filters usages to that provider and model", () => {
		const latest = assistant("latest", {
			provider: "provider",
			model: "model",
			responseModel: "response-model",
			usage: usage(100),
		});
		const same = assistant("same", {
			provider: "provider",
			model: "model",
			responseModel: "response-model",
			usage: usage(200),
		});
		const other = assistant("other", {
			provider: "other",
			usage: usage(300),
		});
		const model = {
			id: "response-model",
			provider: "provider",
			cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
		};
		const resolveModel = vi.fn(() => model as never);

		const health = buildCacheHealth(
			[entry(latest), entry(other), entry(same)],
			{
				cost: FREE_COST,
				retention: "short",
				resolveModel,
			},
		);

		expect(resolveModel).toHaveBeenCalledWith("provider", "response-model");
		expect(health).toEqual(
			assessCacheHealth({
				usages: [latest.usage, same.usage],
				cost: model.cost,
				retention: "short",
			}),
		);
	});

	it("uses the fallback cost when no model resolves", () => {
		const message = assistant("only", { usage: usage(100) });

		expect(
			buildCacheHealth([entry(message)], {
				cost: undefined,
				retention: undefined,
				resolveModel: () => undefined,
			}),
		).toEqual(
			assessCacheHealth({
				usages: [message.usage],
				cost: FREE_COST,
				retention: undefined,
			}),
		);
	});

	it("handles empty sessions", () => {
		expect(
			buildCacheHealth([], {
				cost: FREE_COST,
				retention: undefined,
				resolveModel: () => undefined,
			}),
		).toEqual(
			assessCacheHealth({
				usages: [],
				cost: FREE_COST,
				retention: undefined,
			}),
		);
	});
});

describe("recordPromptSummaryUsage", () => {
	it("records immediately when idle", () => {
		const appendUsage = vi.fn();
		const response = assistant("summary");

		recordPromptSummaryUsage(
			{
				isStreaming: false,
				isCompacting: false,
				waitForIdle: vi.fn(async () => {}),
				appendUsage,
			},
			response,
		);

		expect(appendUsage).toHaveBeenCalledWith(response);
	});

	it("swallows append failures", () => {
		expect(() =>
			recordPromptSummaryUsage(
				{
					isStreaming: false,
					isCompacting: false,
					waitForIdle: vi.fn(async () => {}),
					appendUsage: () => {
						throw new Error("append failed");
					},
				},
				assistant("summary"),
			),
		).not.toThrow();
	});

	it("defers while streaming until idle", async () => {
		let release: (() => void) | undefined;
		const waitForIdle = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		const appendUsage = vi.fn();
		const response = assistant("summary");

		recordPromptSummaryUsage(
			{ isStreaming: true, isCompacting: false, waitForIdle, appendUsage },
			response,
		);
		expect(appendUsage).not.toHaveBeenCalled();

		release?.();
		await vi.waitFor(() =>
			expect(appendUsage).toHaveBeenCalledWith(response),
		);
	});

	it("does not record when waiting for idle fails", async () => {
		const appendUsage = vi.fn();

		recordPromptSummaryUsage(
			{
				isStreaming: true,
				isCompacting: true,
				waitForIdle: async () => {
					throw new Error("idle failed");
				},
				appendUsage,
			},
			assistant("summary"),
		);

		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(appendUsage).not.toHaveBeenCalled();
	});
});
