// CUSTOM PROVIDER -------------------------------------------------------------

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	deriveProviderId,
	fetchEndpointModels,
	normalizeBaseUrl,
	parseModelsPayload,
	resolveModels,
	saveCustomProviderModels,
	uniqueProviderId,
} from "../src/core/custom-provider.ts";
import { jsonResponse } from "./test-helpers.ts";

// json response

// CONSTANTS -------------------------------------------------------------------

const cleanupDirs: string[] = [];

afterEach(() => {
	for (const dir of cleanupDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("custom provider connection", () => {
	it("normalizes base URLs", () => {
		expect(normalizeBaseUrl(" tokenharbor.ai/v1 ")).toBe(
			"https://tokenharbor.ai/v1",
		);
		expect(normalizeBaseUrl("https://api.example.com/v1/")).toBe(
			"https://api.example.com/v1",
		);
		expect(normalizeBaseUrl("https://api.example.com/v1/models")).toBe(
			"https://api.example.com/v1",
		);
		expect(normalizeBaseUrl('"http://localhost:8080"')).toBe(
			"http://localhost:8080",
		);
		expect(normalizeBaseUrl("")).toBe("");
	});

	it("derives a short provider id from the host", () => {
		expect(deriveProviderId("https://tokenharbor.ai/v1")).toBe("tokenharbor");
		expect(deriveProviderId("https://api.together.xyz/v1")).toBe("together");
		expect(deriveProviderId("http://localhost:8080/v1")).toBe("localhost");
		expect(deriveProviderId("https://x.dev")).toBe("x");
	});

	it("de-duplicates provider ids", () => {
		expect(uniqueProviderId("tokenharbor", [])).toBe("tokenharbor");
		expect(uniqueProviderId("tokenharbor", ["tokenharbor"])).toBe(
			"tokenharbor-2",
		);
		expect(
			uniqueProviderId("tokenharbor", ["tokenharbor", "tokenharbor-2"]),
		).toBe("tokenharbor-3");
	});

	it("parses OpenAI-, gateway- and Ollama-shaped payloads", () => {
		expect(
			parseModelsPayload({ data: [{ id: "gpt-x" }] }).map((m) => m.id),
		).toEqual(["gpt-x"]);
		expect(
			parseModelsPayload({ models: [{ name: "llama3:8b" }] }).map(
				(m) => m.id,
			),
		).toEqual(["llama3:8b"]);
		expect(parseModelsPayload(["a", "b"]).map((m) => m.id)).toEqual([
			"a",
			"b",
		]);
		expect(
			parseModelsPayload({
				data: [{ id: "a" }, { id: "a" }, { id: "b" }],
			}).map((m) => m.id),
		).toEqual(["a", "b"]);
		expect(parseModelsPayload({ data: {} })).toEqual([]);
	});

	it("reads endpoint metadata when present", () => {
		const [model] = parseModelsPayload({
			data: [
				{
					id: "deepseek-v4",
					name: "DeepSeek V4",
					context_length: 200000,
					max_output_tokens: 8192,
					reasoning: true,
					input_modalities: ["text", "image"],
				},
			],
		});
		expect(model).toMatchObject({
			id: "deepseek-v4",
			name: "DeepSeek V4",
			contextWindow: 200000,
			maxTokens: 8192,
			reasoning: true,
			input: ["text", "image"],
		});
	});

	it("maps provider reasoning efforts", () => {
		const [model] = parseModelsPayload({
			data: [
				{
					id: "reasoning-model",
					reasoning: {
						efforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
						default_effort: "high",
						can_disable: false,
					},
				},
			],
		});
		expect(model).toMatchObject({
			reasoning: true,
			thinkingLevelMap: {
				off: null,
				minimal: "minimal",
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
		});

		const [resolved] = resolveModels([model]);
		expect(resolved.thinkingLevelMap).toEqual(model.thinkingLevelMap);
	});

	it("maps provider reasoning off support", () => {
		const [model] = parseModelsPayload({
			data: [
				{
					id: "reasoning-model",
					reasoning: { efforts: ["low"], can_disable: true },
				},
			],
		});
		expect(model.thinkingLevelMap).toEqual({
			off: "none",
			minimal: null,
			low: "low",
			medium: null,
			high: null,
			xhigh: null,
			max: null,
		});
	});

	it("keeps reasoning shared by duplicate catalog entries", () => {
		const [model] = resolveModels(
			[{ id: "vendor/reasoner", name: "Reasoner", input: ["text"] }],
			[],
			{
				one: { models: { "vendor/reasoner": { reasoning: true } } },
				two: { models: { reasoner: { reasoning: true } } },
			},
			"localhost",
		);

		expect(model.reasoning).toBe(true);
	});

	it("reads nested limit metadata", () => {
		const [model] = parseModelsPayload({
			data: [{ id: "nested", limits: { context: 64000, output: 2048 } }],
		});
		expect(model).toMatchObject({ contextWindow: 64000, maxTokens: 2048 });
	});

	it("resolves metadata layer by layer", () => {
		const builtin = [
			{
				id: "known",
				contextWindow: 100000,
				maxTokens: 4096,
				reasoning: true,
			},
		];
		const modelsDev = {
			openai: {
				models: { "dev-only": { limit: { context: 64000, output: 2048 } } },
			},
		};

		const resolved = resolveModels(
			[
				{
					id: "from-endpoint",
					name: "From Endpoint",
					contextWindow: 32000,
					input: ["text"],
				},
				{ id: "known", name: "Known", input: ["text"] },
				{ id: "dev-only", name: "Dev Only", input: ["text"] },
				{ id: "unknown-model", name: "Unknown", input: ["text"] },
			],
			builtin as never,
			modelsDev,
		);

		expect(resolved[0]).toMatchObject({
			contextWindow: 32000,
			maxTokens: 16384,
		});
		expect(resolved[1]).toMatchObject({
			contextWindow: 100000,
			maxTokens: 4096,
			reasoning: true,
		});
		expect(resolved[2]).toMatchObject({
			contextWindow: 64000,
			maxTokens: 2048,
		});
		expect(resolved[3]).toMatchObject({
			contextWindow: 128000,
			maxTokens: 16384,
			reasoning: false,
		});
	});

	it(
		"lets the catalog fill limits that " + "a defaulted builtin cannot know",
		() => {
			const builtin = [
				{
					id: "same",
					contextWindow: 128000,
					maxTokens: 16384,
					reasoning: false,
				},
			];
			const modelsDev = {
				openai: {
					models: {
						same: {
							limit: { context: 200000, output: 32000 },
							reasoning: true,
						},
					},
				},
			};

			const [resolved] = resolveModels(
				[{ id: "same", name: "Same", input: ["text"] }],
				builtin as never,
				modelsDev,
			);

			expect(resolved).toMatchObject({
				contextWindow: 200000,
				maxTokens: 32000,
				reasoning: true,
			});
		},
	);

	it(
		"fetches models and falls back " + "to /v1/models for a bare origin",
		async () => {
			const seen: string[] = [];
			const fetchImpl = vi.fn(async (url: string) => {
				seen.push(url);
				return url.endsWith("/v1/models")
					? jsonResponse({ data: [{ id: "m1" }] })
					: new Response("nope", { status: 404 });
			}) as unknown as typeof fetch;

			const models = await fetchEndpointModels("https://example.com", "k", {
				fetchImpl,
			});
			expect(models.map((m) => m.id)).toEqual(["m1"]);
			expect(seen).toEqual([
				"https://example.com/models",
				"https://example.com/v1/models",
			]);
		},
	);

	it("sends configured headers and keeps bearer auth", async () => {
		let headers: Record<string, string> | undefined;
		const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
			headers = init?.headers as Record<string, string>;
			return jsonResponse({ data: [{ id: "m1" }] });
		}) as unknown as typeof fetch;

		await fetchEndpointModels("https://example.com/v1", "k", {
			fetchImpl,
			headers: { "X-API-Key": "secret" },
		});

		expect(headers).toMatchObject({
			"X-API-Key": "secret",
			Authorization: "Bearer k",
		});
	});

	it("does not replace a configured authorization header", async () => {
		let headers: Record<string, string> | undefined;
		const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
			headers = init?.headers as Record<string, string>;
			return jsonResponse({ data: [{ id: "m1" }] });
		}) as unknown as typeof fetch;

		await fetchEndpointModels("https://example.com/v1", "k", {
			fetchImpl,
			headers: { authorization: "Custom secret" },
		});

		expect(headers?.authorization).toBe("Custom secret");
		expect(headers?.Authorization).toBeUndefined();
	});

	it("rejects oversized endpoint responses", async () => {
		const fetchImpl = vi.fn(async () =>
			jsonResponse({ data: [{ id: "m1" }] }),
		) as unknown as typeof fetch;

		await expect(
			fetchEndpointModels("https://example.com/v1", "k", {
				fetchImpl,
				maxBytes: 8,
			}),
		).rejects.toThrow(/too large/);
	});

	it(
		"stops reading a chunked response " + "once it exceeds the limit",
		async () => {
			const encoder = new TextEncoder();
			let pulls = 0;
			const stream = new ReadableStream<Uint8Array>({
				pull(controller) {
					pulls++;
					controller.enqueue(encoder.encode("x".repeat(64)));
					if (pulls >= 50) controller.close();
				},
			});
			const fetchImpl = vi.fn(
				async () =>
					new Response(stream, {
						headers: { "content-type": "application/json" },
					}),
			) as unknown as typeof fetch;

			await expect(
				fetchEndpointModels("https://example.com/v1", "k", {
					fetchImpl,
					maxBytes: 128,
				}),
			).rejects.toThrow(/too large/i);
			expect(pulls).toBeLessThan(25);
		},
	);

	it("reports the endpoint's HTTP status on failure", async () => {
		const fetchImpl = vi.fn(
			async () => new Response("forbidden", { status: 403 }),
		) as unknown as typeof fetch;
		await expect(
			fetchEndpointModels("https://example.com/v1", "k", { fetchImpl }),
		).rejects.toThrow(/403/);
	});

	it(
		"merges a provider into models.json " +
			"without dropping existing providers",
		async () => {
			const dir = mkdtempSync(join(tmpdir(), "gama-custom-provider-"));
			cleanupDirs.push(dir);
			const modelsPath = join(dir, "models.json");
			writeFileSync(
				modelsPath,
				JSON.stringify({
					providers: { existing: { baseUrl: "https://existing/v1" } },
				}),
			);

			await saveCustomProviderModels(modelsPath, "tokenharbor", {
				name: "tokenharbor",
				baseUrl: "https://tokenharbor.ai/v1",
				api: "openai-completions",
				models: [{ id: "m1" }],
			});

			const written = JSON.parse(readFileSync(modelsPath, "utf-8"));
			expect(Object.keys(written.providers).sort()).toEqual([
				"existing",
				"tokenharbor",
			]);
			expect(written.providers.tokenharbor.models).toEqual([{ id: "m1" }]);
		},
	);
});
