// PROMPT FRAME TEST -----------------------------------------------------------

import type { Tool } from "@huranth/gama-ai";
import { describe, expect, test } from "vitest";
import {
	buildPromptFrame,
	contextUpdateOf,
	isToolPrefix,
	PROMPT_FRAME_TYPE,
	type PromptFrameFacts,
	promptFactsOf,
	readPromptFrame,
	readToldFacts,
	toolFingerprint,
} from "../src/core/cache/prompt-frame.ts";
import type { SessionEntry } from "../src/core/sessions.ts";

// HELPERS ---------------------------------------------------------------------

function tool(name: string, description = ""): Tool {
	return {
		name,
		description,
		parameters: { type: "object", properties: {} },
	};
}

function sections(
	overrides: Record<string, string> = {},
): Record<string, string> {
	return {
		preamble: "You are gama.",
		tools: "<tools>\nread\n</tools>",
		rules: "<rules>\nBe short.\n</rules>",
		cwd: "<cwd>\n/repo\n</cwd>",
		...overrides,
	};
}

function frame() {
	return buildPromptFrame({
		system: "system",
		sections: sections(),
		tools: [tool("read")],
		authored: "authored",
		model: "openai/gpt-5",
	});
}

// TESTS -----------------------------------------------------------------------

describe("prompt frame", () => {
	test("fingerprints tools and authored text, not dynamic sections", () => {
		const base = frame();
		const changedFacts = buildPromptFrame({
			system: "system",
			sections: sections({ cwd: "<cwd>\n/other\n</cwd>" }),
			tools: [tool("read")],
			authored: "authored",
			model: "openai/gpt-5",
		});

		expect(changedFacts.fingerprint).toBe(base.fingerprint);
		expect(changedFacts.facts.sections.cwd ?? "").toContain("/other");
		expect(
			toolFingerprint([tool("read"), tool("write")], "authored"),
		).not.toBe(base.fingerprint);
	});

	test("separates facts from tool sections", () => {
		const facts = promptFactsOf(sections());
		expect(facts).toEqual({
			preamble: "You are gama.",
			cwd: "<cwd>\n/repo\n</cwd>",
		});
	});
});

describe("prompt frame tools", () => {
	test("accepts an appended declaration", () => {
		expect(isToolPrefix([tool("read")], [tool("read"), tool("write")])).toBe(
			true,
		);
	});

	test("rejects a removal or reorder", () => {
		expect(isToolPrefix([tool("read"), tool("write")], [tool("read")])).toBe(
			false,
		);
		expect(
			isToolPrefix(
				[tool("read"), tool("write")],
				[tool("write"), tool("read")],
			),
		).toBe(false);
	});
});

describe("context updates", () => {
	test("tells changed facts and the model", () => {
		const told: PromptFrameFacts = {
			sections: promptFactsOf(sections()),
			model: "openai/gpt-5",
		};
		const now: PromptFrameFacts = {
			sections: promptFactsOf(
				sections({ cwd: "<cwd>\n/other\n</cwd>", plan_mode: "Plan only." }),
			),
			model: "anthropic/claude-sonnet-4-5",
		};

		const update = contextUpdateOf(told, now);
		expect(update).toContain(
			"The active model is now anthropic/claude-sonnet-4-5.",
		);
		expect(update).toContain("Updated `cwd`:");
		expect(update).toContain("Updated `plan_mode`:");
		expect(update).not.toContain("Updated `tools`:");
	});

	test("reports a removed fact", () => {
		const told: PromptFrameFacts = {
			sections: promptFactsOf(sections({ plan_mode: "Plan only." })),
			model: "openai/gpt-5",
		};
		const now: PromptFrameFacts = {
			sections: promptFactsOf(sections()),
			model: "openai/gpt-5",
		};

		expect(contextUpdateOf(told, now)).toContain(
			"`plan_mode` no longer applies.",
		);
	});
});

describe("prompt frame session state", () => {
	test("replays system patches and context updates after the frame", () => {
		const stored = frame();
		const entries: SessionEntry[] = [
			{
				type: "custom",
				customType: PROMPT_FRAME_TYPE,
				data: stored,
				id: "frame",
				parentId: null,
				timestamp: "2026-01-01T00:00:00.000Z",
			},
			{
				type: "message",
				id: "system",
				parentId: "frame",
				timestamp: "2026-01-01T00:00:01.000Z",
				message: {
					role: "system",
					content: "",
					sections: { plan_mode: "Plan only." },
					timestamp: 0,
				},
			},
			{
				type: "custom_message",
				id: "update",
				parentId: "system",
				timestamp: "2026-01-01T00:00:02.000Z",
				customType: "context_update",
				display: false,
				content: "update",
				details: {
					facts: {
						sections: promptFactsOf(
							sections({
								cwd: "<cwd>\n/other\n</cwd>",
								plan_mode: "Plan only.",
							}),
						),
						model: "openai/gpt-5",
					},
				},
			},
		];

		expect(readPromptFrame(entries)).toEqual(stored);
		expect(readToldFacts(entries, stored)).toEqual({
			sections: promptFactsOf(
				sections({ cwd: "<cwd>\n/other\n</cwd>", plan_mode: "Plan only." }),
			),
			model: "openai/gpt-5",
		});
	});

	test("ignores an invalid stored frame", () => {
		const entries: SessionEntry[] = [
			{
				type: "custom",
				customType: PROMPT_FRAME_TYPE,
				data: { version: 2 },
				id: "frame",
				parentId: null,
				timestamp: "2026-01-01T00:00:00.000Z",
			},
		];
		expect(readPromptFrame(entries)).toBeUndefined();
	});
});
