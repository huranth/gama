// BACKGROUND SUMMARY ----------------------------------------------------------

import type { AgentMessage, AgentTool } from "@huranth/gama-agent-core";
import {
	type AssistantMessage,
	createReplyStream,
	fauxAssistantMessage,
	fauxToolCall,
	type Model,
	type TranscriptContext,
} from "@huranth/gama-ai";
import type { FauxResponseFactory } from "@huranth/gama-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompactionEntry } from "../../src/core/sessions.ts";
import { createUsage } from "../test-helpers.ts";
import { createHarness, type Harness } from "./harness.ts";

// TYPES -----------------------------------------------------------------------

type SessionWithSummaryInternals = {
	_startBackgroundSummary: () => void;
	_contextTokens: (model: Model<any>) => number;
	_summaryIsDue: (model: Model<any>, contextTokens: number) => boolean;
	_setSummaryBaseline: (
		compactionId: string,
		tokens: number | undefined,
	) => void;
	_applyPendingSummary: (
		pending: CompactionEntry,
		contextTokens: number | undefined,
		reason: "manual" | "threshold" | "overflow",
	) => Promise<unknown>;
};

// CONSTANTS -------------------------------------------------------------------

const SUMMARY_LABEL = "background summary applied";
const SUMMARY_PROMPT = "Write a structured summary";

// summary reply

function summaryReply(label: string): string {
	return `## Objective\n- ${label}\n${"- detail\n".repeat(40)}`;
}

// summary request

function isSummaryRequest(context: TranscriptContext): boolean {
	return JSON.stringify(context.messages).includes(SUMMARY_PROMPT);
}

// create assistant

function createAssistant(
	harness: Harness,
	text: string,
	timestamp: number,
): AssistantMessage {
	const model = harness.getModel();
	return {
		...fauxAssistantMessage(text),
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: createUsage(0),
		timestamp,
	};
}

// seed history

function seedHistory(harness: Harness, chars: number): void {
	const now = Date.now();
	harness.sessionManager.appendMessage({
		role: "user",
		content: [{ type: "text", text: `seed:${"x".repeat(chars)}` }],
		timestamp: now - 2000,
	});
	harness.sessionManager.appendMessage(
		createAssistant(harness, "seeded response", now - 1000),
	);
	harness.session.agent.state.messages =
		harness.sessionManager.buildSessionContext().messages;
}

// aware responses

function setSummaryAwareResponses(
	harness: Harness,
	options: {
		assistant: (context: TranscriptContext, call: number) => AssistantMessage;
		onSummary?: () => void;
	},
): () => number {
	let summaryCalls = 0;
	let assistantCalls = 0;
	const factory: FauxResponseFactory = (context) => {
		if (isSummaryRequest(context)) {
			summaryCalls++;
			options.onSummary?.();
			return fauxAssistantMessage(summaryReply(SUMMARY_LABEL));
		}
		assistantCalls++;
		return options.assistant(context, assistantCalls);
	};
	harness.setResponses(Array.from({ length: 10 }, () => factory));
	return () => summaryCalls;
}

// compaction exists

function pendingCompactionExists(harness: Harness): boolean {
	return harness.sessionManager
		.getEntries()
		.some((entry) => entry.type === "compaction" && entry.pending === true);
}

// compaction exists

function appliedCompactionExists(harness: Harness): boolean {
	return harness.sessionManager
		.getEntries()
		.some((entry) => entry.type === "compaction" && entry.pending !== true);
}

describe("background conversation summary", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		for (const harness of harnesses.splice(0)) harness.cleanup();
	});

	async function createDueHarness(tools?: AgentTool[]): Promise<{
		harness: Harness;
		internals: SessionWithSummaryInternals;
	}> {
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 400_000, maxTokens: 8192 }],
			settings: {
				compaction: {
					enabled: true,
					limitTokens: 32_000,
					reserveTokens: 0,
					keepRecentTokens: 1000,
				},
			},
			...(tools ? { tools } : {}),
		});
		harnesses.push(harness);
		seedHistory(harness, 120_000);
		const internals =
			harness.session as unknown as SessionWithSummaryInternals;
		return { harness, internals };
	}

	it("starts at the configured trigger instead of a share of the model window", async () => {
		const { harness, internals } = await createDueHarness();
		const model = harness.getModel();
		const contextTokens = internals._contextTokens(model);
		expect(contextTokens).toBeGreaterThanOrEqual(25_600);
		expect(contextTokens).toBeLessThan(80_000);

		const summaryCalls = setSummaryAwareResponses(harness, {
			assistant: () => fauxAssistantMessage("unused"),
		});
		internals._startBackgroundSummary();

		await vi.waitFor(() => {
			expect(pendingCompactionExists(harness)).toBe(true);
		});
		expect(summaryCalls()).toBe(1);
	});

	it("applies the finished summary silently on the next prompt and does not re-summarize", async () => {
		const { harness, internals } = await createDueHarness();
		let request: AgentMessage[] = [];
		const summaryCalls = setSummaryAwareResponses(harness, {
			assistant: (context) => {
				request = context.messages;
				return fauxAssistantMessage("answered after summary");
			},
		});
		internals._startBackgroundSummary();
		await vi.waitFor(() => {
			expect(pendingCompactionExists(harness)).toBe(true);
		});

		await expect(
			harness.session.prompt("next question"),
		).resolves.toBeUndefined();

		expect(JSON.stringify(request)).toContain(SUMMARY_LABEL);
		expect(appliedCompactionExists(harness)).toBe(true);
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
		expect(harness.eventsOfType("compaction_end")).toHaveLength(0);
		expect(harness.session.isCompacting).toBe(false);
		expect(summaryCalls()).toBe(1);
	});

	it("waits for growth after a summary that leaves context above the trigger", async () => {
		const { harness, internals } = await createDueHarness();
		const branch = harness.sessionManager.getBranch();
		const anchor = branch.findLast((entry) => entry.type === "message");
		expect(anchor).toBeDefined();
		const compactionId = harness.sessionManager.appendCompaction(
			summaryReply(SUMMARY_LABEL),
			null,
			30_000,
			undefined,
			false,
			undefined,
			{ anchorEntryId: anchor!.id, contextTokens: 30_000 },
		);
		internals._setSummaryBaseline(compactionId, 30_000);
		const model = harness.getModel();

		expect(internals._summaryIsDue(model, 30_000)).toBe(false);
		expect(internals._summaryIsDue(model, 34_800)).toBe(true);
	});

	it("does not reject a prompt while a background summary is still running", async () => {
		const { harness, internals } = await createDueHarness();
		let markStarted = () => {};
		const started = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		let release = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const originalStream = harness.session.agent.streamFunction;
		harness.session.agent.streamFunction = (model, context, options) => {
			if (!isSummaryRequest(context))
				return originalStream(model, context, options);
			markStarted();
			const stream = createReplyStream();
			void released.then(() => {
				const message: AssistantMessage = {
					...fauxAssistantMessage(summaryReply(SUMMARY_LABEL)),
					api: model.api,
					provider: model.provider,
					model: model.id,
					usage: createUsage(10),
				};
				stream.push({ type: "done", reason: "stop", message });
			});
			return stream;
		};

		internals._startBackgroundSummary();
		await started;
		expect(harness.session.isCompacting).toBe(false);

		let request: AgentMessage[] = [];
		harness.setResponses([
			(context) => {
				request = context.messages;
				return fauxAssistantMessage("answered after waiting");
			},
		]);

		const prompt = harness.session.prompt("next question");
		await Promise.resolve();
		expect(harness.session.isCompacting).toBe(false);

		release();
		await expect(prompt).resolves.toBeUndefined();
		expect(JSON.stringify(request)).toContain(SUMMARY_LABEL);
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
		expect(harness.eventsOfType("compaction_end")).toHaveLength(0);
	});

	it("starts the summary during a run and uses it for the next step", async () => {
		let markStarted = () => {};
		const summaryStarted = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		const waitForSummary: AgentTool = {
			name: "wait_for_summary",
			label: "Wait for summary",
			description: "Waits until the background summary starts",
			parameters: Type.Object({}),
			execute: async () => {
				await summaryStarted;
				expect(harness.session.isCompacting).toBe(false);
				return {
					content: [{ type: "text", text: "tool finished" }],
					details: {},
				};
			},
		};
		const { harness } = await createDueHarness([waitForSummary]);
		let request: AgentMessage[] = [];
		const summaryCalls = setSummaryAwareResponses(harness, {
			onSummary: markStarted,
			assistant: (context, call) => {
				if (call === 1) {
					return fauxAssistantMessage(
						fauxToolCall("wait_for_summary", {}),
						{
							stopReason: "toolUse",
						},
					);
				}
				request = context.messages;
				return fauxAssistantMessage("finished after summary");
			},
		});

		await expect(
			harness.session.prompt("run the tool"),
		).resolves.toBeUndefined();

		expect(summaryCalls()).toBe(1);
		expect(JSON.stringify(request)).toContain(SUMMARY_LABEL);
		expect(JSON.stringify(request)).toContain("tool finished");
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
		expect(harness.eventsOfType("compaction_end")).toHaveLength(0);
	});

	it("keeps messages appended after a pending summary", async () => {
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 400_000, maxTokens: 8192 }],
			settings: {
				compaction: {
					enabled: true,
					limitTokens: 32_000,
					reserveTokens: 0,
					keepRecentTokens: 1000,
				},
			},
		});
		harnesses.push(harness);
		const internals =
			harness.session as unknown as SessionWithSummaryInternals;
		const anchorId = harness.sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "anchor" }],
			timestamp: Date.now() - 2000,
		});
		const pendingId = harness.sessionManager.appendCompaction(
			summaryReply(SUMMARY_LABEL),
			null,
			1000,
			undefined,
			false,
			undefined,
			{ pending: true, anchorEntryId: anchorId, contextTokens: 1000 },
		);
		const afterId = harness.sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "after pending" }],
			timestamp: Date.now(),
		});
		const pending = harness.sessionManager.getEntry(
			pendingId,
		) as CompactionEntry;

		await internals._applyPendingSummary(pending, 1000, "threshold");

		const projection = harness.sessionManager.buildSessionProjection();
		expect(JSON.stringify(projection.messages)).toContain("after pending");
		const applied = harness.sessionManager
			.getEntries()
			.find(
				(entry) => entry.type === "compaction" && entry.pending !== true,
			);
		expect(
			applied?.type === "compaction" ? applied.firstKeptEntryId : undefined,
		).toBe(afterId);
	});
});
