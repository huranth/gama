// CONVERSATION SUMMARY --------------------------------------------------------

import { describe, expect, it } from "vitest";
import {
	buildConversationSummaryPrompt,
	conversationSummaryFromReply,
	isUsableConversationSummary,
	summaryIdleMs,
	summaryIsDue,
	summaryTargetTokens,
	summaryThresholds,
} from "../src/core/comp/conversation-summary.ts";

describe("conversation summary policy", () => {
	it("prepares the first summary at 20% and the next after 15%", () => {
		expect(summaryThresholds(200_000)).toEqual({
			first: 40_000,
			growth: 30_000,
		});
		expect(
			summaryIsDue({
				contextTokens: 40_000,
				contextBudget: 200_000,
				latestContextTokens: undefined,
			}),
		).toBe(true);
		expect(
			summaryIsDue({
				contextTokens: 69_999,
				contextBudget: 200_000,
				latestContextTokens: 40_000,
			}),
		).toBe(false);
		expect(
			summaryIsDue({
				contextTokens: 70_000,
				contextBudget: 200_000,
				latestContextTokens: 40_000,
			}),
		).toBe(true);
	});

	it("derives summary size from the model window", () => {
		expect(summaryThresholds(100_000)).toEqual({
			first: 20_000,
			growth: 15_000,
		});
		expect(summaryTargetTokens(100_000)).toBe(10_000);
		expect(summaryTargetTokens(1_000_000)).toBe(16_384);
	});

	it("waits five minutes", () => {
		expect(summaryIdleMs()).toBe(5 * 60 * 1000);
	});

	it("sends the structured summary format", () => {
		const prompt = buildConversationSummaryPrompt(2_000);
		expect(prompt).toContain("## Objective");
		expect(prompt).toContain("## Requirements");
		expect(prompt).toContain("## Work State");
		expect(prompt).toContain("## Latest Exchange");
		expect(prompt).toContain("under about 2000 tokens");
	});

	it("extracts the summary after a preamble", () => {
		expect(
			conversationSummaryFromReply("Preamble\n\n## Objective\n- done"),
		).toBe("## Objective\n- done");
	});

	it("rejects an unrecognized or short summary", () => {
		expect(conversationSummaryFromReply("I cannot do that.")).toBe("");
		expect(isUsableConversationSummary("")).toBe(false);
		expect(isUsableConversationSummary("## Objective\n- done")).toBe(false);
		expect(
			isUsableConversationSummary(`## Objective\n- ${"done ".repeat(50)}`),
		).toBe(true);
	});
});
