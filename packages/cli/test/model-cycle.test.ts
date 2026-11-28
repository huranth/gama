// MODEL CYCLE -----------------------------------------------------------------

import type { Model } from "@huranth/gama-ai/compat";
import { describe, expect, it } from "vitest";
import { type ModelCandidate, pickNextModel } from "../src/core/model-cycle.ts";

// model

function model(id: string, provider = "test"): Model<"openai-completions"> {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider,
		baseUrl: "http://127.0.0.1:9",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 4_096,
	};
}

// candidates

function candidates(): ModelCandidate[] {
	return [
		{ model: model("one"), thinkingLevel: "low" },
		{ model: model("two"), thinkingLevel: "medium" },
		{ model: model("three") },
	];
}

describe("pickNextModel", () => {
	it("does nothing for empty or single-candidate lists", () => {
		expect(pickNextModel([], undefined, "forward")).toBeUndefined();
		expect(
			pickNextModel([{ model: model("one") }], model("one"), "backward"),
		).toBeUndefined();
	});

	it("cycles forward and backward through the list", () => {
		const list = candidates();
		expect(pickNextModel(list, list[0]!.model, "forward")).toBe(list[1]);
		expect(pickNextModel(list, list[1]!.model, "forward")).toBe(list[2]);
		expect(pickNextModel(list, list[2]!.model, "backward")).toBe(list[1]);
	});

	it("wraps at both ends", () => {
		const list = candidates();
		expect(pickNextModel(list, list[2]!.model, "forward")).toBe(list[0]);
		expect(pickNextModel(list, list[0]!.model, "backward")).toBe(list[2]);
	});

	it("selects an end when the current model is absent", () => {
		const list = candidates();
		expect(pickNextModel(list, model("missing"), "forward")).toBe(list[0]);
		expect(pickNextModel(list, model("missing"), "backward")).toBe(list[2]);
		expect(pickNextModel(list, undefined, "forward")).toBe(list[0]);
	});

	it("matches the current model by identity fields rather than object reference", () => {
		const list = candidates();
		expect(pickNextModel(list, model("two"), "forward")).toBe(list[2]);
		expect(
			pickNextModel(list, model("two", "other-provider"), "forward"),
		).toBe(list[0]);
	});
});
