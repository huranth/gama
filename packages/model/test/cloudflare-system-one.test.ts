// CLOUDFLARE SYSTEM ONE -------------------------------------------------------

import { describe, expect, it, vi } from "vitest";
import type { ClassifierContext, ClassifierModel } from "../src/types.ts";
import { classify } from "../src/wire/cloudflare-workers-ai-system-one.ts";

// model

const model: ClassifierModel<"cloudflare-workers-ai-system-one"> = {
	type: "classifier",
	id: "@cf/meta/system-one",
	name: "System One",
	api: "cloudflare-workers-ai-system-one",
	provider: "cloudflare",
	baseUrl: "https://api.cloudflare.com/client/v4/accounts/acct/ai/v1/",
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8_192,
};

// context

const context: ClassifierContext = {
	state: { text: "The deployment succeeded." },
	questions: {
		category: {
			type: "choice",
			instructions: "Classify",
			criteria: { success: "Success", failure: "Failure" },
		},
		approved: {
			type: "bool",
			instructions: "Approved?",
			criteria: { true: "Yes", false: "No" },
		},
	},
};

// answers

const answers = {
	category: {
		type: "choice",
		choice: "success",
		probabilities: { success: 0.9, failure: 0.1 },
		confidence: 0.8,
	},
	approved: { type: "noul", noul: 0.95 },
};

describe("Cloudflare Workers AI System One", () => {
	it("posts the model and wire questions to the run endpoint", async () => {
		const fetch = vi.fn(
			async (input: string | URL | Request, init?: RequestInit) => {
				expect(String(input)).toBe(
					"https://api.cloudflare.com/client/v4/accounts/acct/ai/v1/run",
				);
				const payload = JSON.parse(String(init?.body)) as {
					model: string;
					input: { questions: Record<string, { type: string }> };
				};
				expect(payload.model).toBe(model.id);
				expect(payload.input.questions.category?.type).toBe("choice");
				expect(payload.input.questions.approved?.type).toBe("noul");
				return Response.json({ success: true, result: { answers } });
			},
		);

		const result = await classify(model, context, {
			apiKey: "secret",
			fetch,
		});

		expect(fetch).toHaveBeenCalledOnce();
		expect(result.stopReason).toBe("stop");
		expect(result.answers.category).toMatchObject({
			type: "choice",
			choice: "success",
		});
		expect(result.answers.approved).toEqual({
			type: "bool",
			probability: 0.95,
		});
	});

	it("accepts a completed nested result", async () => {
		const result = await classify(model, context, {
			apiKey: "secret",
			fetch: async () =>
				Response.json({
					success: true,
					result: { state: "Completed", result: { answers } },
				}),
		});

		expect(result.stopReason).toBe("stop");
		expect(result.answers.category).toMatchObject({ choice: "success" });
	});

	it("reports API error details", async () => {
		const result = await classify(model, context, {
			apiKey: "secret",
			fetch: async () =>
				Response.json({
					success: false,
					errors: [
						{ message: "quota exceeded" },
						{ message: "try later" },
					],
				}),
		});

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("quota exceeded");
		expect(result.errorMessage).toContain("try later");
	});

	it("rejects incomplete and malformed responses", async () => {
		const incomplete = await classify(model, context, {
			apiKey: "secret",
			fetch: async () =>
				Response.json({ success: true, result: { state: "Running" } }),
		});
		expect(incomplete.stopReason).toBe("error");
		expect(incomplete.errorMessage).toContain("Run incomplete: Running");

		const malformed = await classify(model, context, {
			apiKey: "secret",
			fetch: async () => Response.json({ success: true, result: null }),
		});
		expect(malformed.stopReason).toBe("error");
		expect(malformed.errorMessage).toContain(
			"Unexpected response: Cloudflare Workers AI",
		);
	});

	it("reports missing keys and HTTP failures", async () => {
		const fetch = vi.fn();
		const noKey = await classify(model, context, { fetch });
		expect(noKey.stopReason).toBe("error");
		expect(noKey.errorMessage).toContain("No API key: cloudflare");
		expect(fetch).not.toHaveBeenCalled();

		const http = await classify(model, context, {
			apiKey: "secret",
			maxRetries: 0,
			fetch: async () => new Response("upstream down", { status: 503 }),
		});
		expect(http.stopReason).toBe("error");
		expect(http.errorMessage).toContain("503");
	});
});
