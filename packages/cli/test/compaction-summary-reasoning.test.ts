// COMPACTION SUMMARY ----------------------------------------------------------

import type { AgentMessage } from "@huranth/gama-agent-core";
import {
	type AssistantMessage,
	type Model,
	normalizeContext,
	type TranscriptContext,
} from "@huranth/gama-ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type CompactionPreparation,
	compact,
	completeSummarization,
	generateSummary,
	generateSummaryWithUsage,
} from "../src/core/comp/index.ts";

const { completeSimpleMock } = vi.hoisted(() => ({
	completeSimpleMock: vi.fn(),
}));

vi.mock("@huranth/gama-ai/compat", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@huranth/gama-ai/compat")>();
	return {
		...actual,
		completeSimple: completeSimpleMock,
	};
});

// create model

function createModel(
	reasoning: boolean,
	maxTokens = 8192,
	compat?: Model<"anthropic-messages">["compat"],
): Model<"anthropic-messages"> {
	return {
		id: reasoning ? "reasoning-model" : "non-reasoning-model",
		name: reasoning ? "Reasoning Model" : "Non-reasoning Model",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl: "https://api.anthropic.com",
		reasoning,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200000,
		maxTokens,
		...(compat ? { compat } : {}),
	};
}

// CONSTANTS -------------------------------------------------------------------

const mockSummaryResponse: AssistantMessage = {
	role: "assistant",
	content: [{ type: "text", text: "## Goal\nTest summary" }],
	api: "anthropic-messages",
	provider: "anthropic",
	model: "claude-sonnet-4-5",
	usage: {
		input: 10,
		output: 10,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 20,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "stop",
	timestamp: Date.now(),
};

const mockToolCallResponse: AssistantMessage = {
	...mockSummaryResponse,
	content: [
		{
			type: "toolCall",
			id: "tool-call-1",
			name: "read",
			arguments: { path: "README.md" },
		},
	],
	stopReason: "toolUse",
};

const messages: AgentMessage[] = [
	{ role: "user", content: "Summarize this.", timestamp: Date.now() },
];

describe("generateSummary reasoning options", () => {
	beforeEach(() => {
		completeSimpleMock.mockReset();
		completeSimpleMock.mockResolvedValue(mockSummaryResponse);
	});

	it(
		"uses the provided thinking level " + "for reasoning-capable models",
		async () => {
			const result = await generateSummaryWithUsage({
				currentMessages: messages,
				model: createModel(true),
				reserveTokens: 2000,
				apiKey: "test-key",
				thinkingLevel: "medium",
			});

			expect(result.text).toBe("## Goal\nTest summary");
			expect(result.usage).toEqual(mockSummaryResponse.usage);

			expect(completeSimpleMock).toHaveBeenCalledTimes(1);
			expect(completeSimpleMock.mock.calls[0][2]).toMatchObject({
				reasoning: "medium",
				apiKey: "test-key",
			});
		},
	);

	it("keeps the previous summary in a lineage request", async () => {
		await generateSummaryWithUsage({
			currentMessages: [],
			model: createModel(false),
			reserveTokens: 2000,
			apiKey: "test-key",
			previousSummary: "EARLIER-SUMMARY-TEXT",
			lineage: {
				messages: [
					{
						role: "system",
						content: "",
						sections: { preamble: "current prompt" },
						timestamp: Date.now(),
					},
					{ role: "user", content: "new work", timestamp: Date.now() },
				],
			},
		});

		const context = completeSimpleMock.mock.calls[0][1] as TranscriptContext;
		const last = context.messages[context.messages.length - 1];
		expect(last.role).toBe("user");
		const text = (last.content as Array<{ type: string; text?: string }>)
			.map((block) => block.text ?? "")
			.join("");
		expect(text).toContain(
			"<previous-summary>\nEARLIER-SUMMARY-TEXT\n</previous-summary>",
		);
	});

	it("keeps a usable budget when the reserve is zero", async () => {
		await generateSummaryWithUsage({
			currentMessages: messages,
			model: createModel(false),
			reserveTokens: 0,
			apiKey: "test-key",
		});

		expect(completeSimpleMock.mock.calls[0][2]).toMatchObject({
			maxTokens: 1024,
		});
	});

	it("preserves the string result from generateSummary", async () => {
		await expect(
			generateSummary({
				currentMessages: messages,
				model: createModel(false),
				reserveTokens: 2000,
				apiKey: "test-key",
			}),
		).resolves.toBe("## Goal\nTest summary");
	});

	it("uses fresh routing sessions without prompt caching", async () => {
		await generateSummary({
			currentMessages: messages,
			model: createModel(false),
			reserveTokens: 2000,
			apiKey: "test-key",
		});
		await generateSummary({
			currentMessages: messages,
			model: createModel(false),
			reserveTokens: 2000,
			apiKey: "test-key",
		});

		const requestOptions = completeSimpleMock.mock.calls.map(
			(call) => call[2],
		);
		expect(requestOptions).toHaveLength(2);
		expect(
			requestOptions.every((options) => options?.cacheRetention === "none"),
		).toBe(true);

		const sessionIds = requestOptions.map((options) => options?.sessionId);
		expect(sessionIds[0]).not.toBe(sessionIds[1]);
	});

	it(
		"honors caller-supplied routing session and tool choice " +
			"without prompt caching",
		async () => {
			await completeSummarization(
				createModel(false),
				normalizeContext({ systemPrompt: "Summarize", messages: [] }),
				{
					sessionId: "current-routing-session",
					cacheRetention: "long",
					toolChoice: "auto",
				},
			);

			expect(completeSimpleMock.mock.calls[0][2]).toMatchObject({
				sessionId: "current-routing-session",
				cacheRetention: "none",
				toolChoice: "auto",
			});
		},
	);

	it(
		"preserves the previous summary without an empty history request for " +
			"a split turn",
		async () => {
			const preparation: CompactionPreparation = {
				firstKeptEntryId: "entry-keep",
				messagesToSummarize: [],
				turnPrefixMessages: messages,
				isSplitTurn: true,
				tokensBefore: 100,
				previousSummary: "previous checkpoint",
				fileOps: { read: new Set(), written: new Set(), edited: new Set() },
				settings: {
					enabled: true,
					reserveTokens: 2000,
					keepRecentTokens: 20,
				},
			};

			const result = await compact({
				preparation,
				model: createModel(false),
				apiKey: "test-key",
			});

			expect(completeSimpleMock).toHaveBeenCalledTimes(1);
			expect(result.summary).toContain("previous checkpoint");
			expect(result.summary).toContain("## Requests");
			expect(result.summary).toContain("- Summarize this.");
			const requestContext = completeSimpleMock.mock
				.calls[0][1] as TranscriptContext;
			const prompt = JSON.stringify(requestContext.messages);
			expect(prompt).toContain("# Conversation\\n[User]: Summarize this.");
			expect(prompt).toContain(
				"# Instructions\\nThe messages above are earlier context from an " +
					"ongoing conversation.",
			);
		},
	);

	it("rejects tool calls from conversation summaries", async () => {
		completeSimpleMock.mockResolvedValueOnce(mockToolCallResponse);

		await expect(
			generateSummaryWithUsage({
				currentMessages: messages,
				model: createModel(false),
				reserveTokens: 2000,
				apiKey: "test-key",
			}),
		).rejects.toThrow("Summary used tool");
	});

	it("turns off tools for summaries", async () => {
		await generateSummaryWithUsage({
			currentMessages: messages,
			model: createModel(false),
			reserveTokens: 2000,
			apiKey: "test-key",
		});

		expect(completeSimpleMock.mock.calls[0][2]).toMatchObject({
			toolChoice: "none",
		});
	});

	it("keeps the text when the model calls a tool too", async () => {
		completeSimpleMock.mockResolvedValueOnce({
			...mockSummaryResponse,
			content: [
				{ type: "text", text: "## Goal\nUsed text" },
				{
					type: "toolCall",
					id: "tool-call-2",
					name: "read",
					arguments: {},
				},
			],
			stopReason: "toolUse",
		});

		await expect(
			generateSummaryWithUsage({
				currentMessages: messages,
				model: createModel(false),
				reserveTokens: 2000,
				apiKey: "test-key",
			}),
		).resolves.toMatchObject({ text: "## Goal\nUsed text" });
	});

	it("rejects an empty split-turn summary", async () => {
		completeSimpleMock.mockResolvedValueOnce({
			...mockSummaryResponse,
			content: [{ type: "text", text: "   " }],
		});
		const preparation: CompactionPreparation = {
			firstKeptEntryId: "entry-keep",
			messagesToSummarize: [],
			turnPrefixMessages: messages,
			isSplitTurn: true,
			tokensBefore: 100,
			fileOps: { read: new Set(), written: new Set(), edited: new Set() },
			settings: { enabled: true, reserveTokens: 2000, keepRecentTokens: 20 },
		};

		await expect(
			compact({
				preparation,
				model: createModel(false),
				apiKey: "test-key",
			}),
		).rejects.toThrow("Empty summary");
	});

	it("rejects tool calls from split-turn summaries", async () => {
		completeSimpleMock.mockResolvedValueOnce(mockToolCallResponse);
		const preparation: CompactionPreparation = {
			firstKeptEntryId: "entry-keep",
			messagesToSummarize: [],
			turnPrefixMessages: messages,
			isSplitTurn: true,
			tokensBefore: 100,
			fileOps: { read: new Set(), written: new Set(), edited: new Set() },
			settings: { enabled: true, reserveTokens: 2000, keepRecentTokens: 20 },
		};

		await expect(
			compact({
				preparation,
				model: createModel(false),
				apiKey: "test-key",
			}),
		).rejects.toThrow("Summary used tool");
	});

	it("rejects a length-limited history summary", async () => {
		completeSimpleMock.mockResolvedValueOnce({
			...mockSummaryResponse,
			stopReason: "length",
			content: [{ type: "text", text: "partial" }],
		});

		await expect(
			generateSummaryWithUsage({
				currentMessages: messages,
				model: createModel(false),
				reserveTokens: 2000,
				apiKey: "test-key",
			}),
		).rejects.toThrow("generation hit the token cap");
	});

	it("rejects a length-limited split-turn summary", async () => {
		completeSimpleMock.mockResolvedValueOnce({
			...mockSummaryResponse,
			stopReason: "length",
			content: [{ type: "text", text: "partial" }],
		});
		const preparation: CompactionPreparation = {
			firstKeptEntryId: "entry-keep",
			messagesToSummarize: [],
			turnPrefixMessages: messages,
			isSplitTurn: true,
			tokensBefore: 100,
			fileOps: { read: new Set(), written: new Set(), edited: new Set() },
			settings: { enabled: true, reserveTokens: 2000, keepRecentTokens: 20 },
		};

		await expect(
			compact({
				preparation,
				model: createModel(false),
				apiKey: "test-key",
			}),
		).rejects.toThrow("generation hit the token cap");
	});

	it("does not set reasoning when thinking is off", async () => {
		await generateSummary({
			currentMessages: messages,
			model: createModel(true),
			reserveTokens: 2000,
			apiKey: "test-key",
			thinkingLevel: "off",
		});

		expect(completeSimpleMock).toHaveBeenCalledTimes(1);
		expect(completeSimpleMock.mock.calls[0][2]).toMatchObject({
			apiKey: "test-key",
		});
		expect(completeSimpleMock.mock.calls[0][2]).not.toHaveProperty(
			"reasoning",
		);
	});

	it("does not set reasoning for non-reasoning models", async () => {
		await generateSummary({
			currentMessages: messages,
			model: createModel(false),
			reserveTokens: 2000,
			apiKey: "test-key",
			thinkingLevel: "medium",
		});

		expect(completeSimpleMock).toHaveBeenCalledTimes(1);
		expect(completeSimpleMock.mock.calls[0][2]).toMatchObject({
			apiKey: "test-key",
		});
		expect(completeSimpleMock.mock.calls[0][2]).not.toHaveProperty(
			"reasoning",
		);
	});

	it(
		"leaves Anthropic refusal fallback " +
			"handling to gama-ai model metadata",
		async () => {
			await generateSummary({
				currentMessages: messages,
				model: createModel(true, 8192, {
					allowedFallbackModels: [
						{
							provider: "anthropic",
							model: "claude-opus-4-8",
							cost: {
								input: 5,
								output: 25,
								cacheRead: 0.5,
								cacheWrite: 6.25,
							},
						},
					],
				}),
				reserveTokens: 2000,
				apiKey: "test-key",
			});

			expect(completeSimpleMock).toHaveBeenCalledTimes(1);
			expect(completeSimpleMock.mock.calls[0][2]).not.toHaveProperty(
				"refusalFallbacks",
			);
		},
	);

	it(
		"does not set Anthropic refusal fallback for models without allowed " +
			"fallback targets",
		async () => {
			await generateSummary({
				currentMessages: messages,
				model: createModel(true),
				reserveTokens: 2000,
				apiKey: "test-key",
			});

			expect(completeSimpleMock).toHaveBeenCalledTimes(1);
			expect(completeSimpleMock.mock.calls[0][2]).not.toHaveProperty(
				"refusalFallbacks",
			);
		},
	);

	it(
		"clamps compaction summary " + "maxTokens to the model output cap",
		async () => {
			const preparation: CompactionPreparation = {
				firstKeptEntryId: "entry-keep",
				messagesToSummarize: messages,
				turnPrefixMessages: messages,
				isSplitTurn: true,
				tokensBefore: 600000,
				fileOps: { read: new Set(), written: new Set(), edited: new Set() },
				settings: {
					enabled: true,
					reserveTokens: 500000,
					keepRecentTokens: 20000,
				},
			};

			const result = await compact({
				preparation,
				model: createModel(false, 128000),
				apiKey: "test-key",
			});

			expect(result.usage).toEqual({
				...mockSummaryResponse.usage,
				input: 20,
				output: 20,
				totalTokens: 40,
				cost: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					total: 0,
				},
			});
			expect(
				completeSimpleMock.mock.calls.map((call) => call[2]?.maxTokens),
			).toEqual([2000, 2000]);
		},
	);

	it("asks for the handoff checkpoint format", async () => {
		await generateSummary({
			currentMessages: messages,
			model: createModel(false),
			reserveTokens: 2000,
			apiKey: "test-key",
		});

		const context = completeSimpleMock.mock.calls[0][1] as TranscriptContext;
		const prompt = JSON.stringify(context.messages);
		for (const heading of [
			"## Goal",
			"## Now",
			"## Rules",
			"## Decisions",
			"## Open",
			"## Verified",
		]) {
			expect(prompt).toContain(heading);
		}
		expect(prompt).not.toContain("## Critical Context");
	});
});
