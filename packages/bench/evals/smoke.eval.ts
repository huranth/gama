// SMOKE EVAL ------------------------------------------------------------------

import { expect } from "vitest";
import { describeEval } from "vitest-evals";
import { ENV_MODEL, ENV_PROVIDER } from "../src/env.ts";
import { createGamaCodingAgentHarness } from "../src/runner.ts";

const harness = createGamaCodingAgentHarness({ noTools: "all" });

describeEval("Answer a basic prompt", { harness }, (it) => {
	it("returns the expected answer", async ({ run }) => {
		const result = await run(
			"What's the capital of France? Respond with only the city name.",
		);
		expect(result.output.trim()).toBe("Paris");
		expect(result.errors).toEqual([]);
		expect(result.usage).toMatchObject({
			provider: process.env[ENV_PROVIDER],
			model: process.env[ENV_MODEL],
		});
		expect(result.usage.totalTokens).toBeGreaterThan(0);
	});
});
