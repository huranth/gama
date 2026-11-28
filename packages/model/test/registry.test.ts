// REGISTRY --------------------------------------------------------------------

import { describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore } from "../src/auth/credential-store.ts";
import type { ApiKeyAuth, CredentialStore } from "../src/auth/types.ts";
import {
	type CreateProviderOptions,
	calculateCost,
	clampThinkingLevel,
	createModels,
	createProvider,
	getSupportedThinkingLevels,
	hasApi,
	modelsAreEqual,
	type Provider,
	resolveReasoningEffort,
} from "../src/registry.ts";
import { InMemoryModelsStore } from "../src/registry-store.ts";
import type {
	Api,
	AssistantMessage,
	ClassifierModel,
	ImageModel,
	Model,
	ProviderStreams,
	TranscriptContext,
	Usage,
} from "../src/types.ts";
import { ReplyStream } from "../src/utils/event-stream.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

// MODELS ----------------------------------------------------------------------

function chatModel(
	id = "chat",
	provider = "test",
	overrides: Partial<Model<"openai-completions">> = {},
): Model<"openai-completions"> {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider,
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
		...overrides,
	};
}

function modelWithApi(api: Api, id = "chat"): Model<Api> {
	return { ...chatModel(id), api } as Model<Api>;
}

function imageModel(
	id = "image",
	provider = "test",
): ImageModel<"openai-images"> {
	return {
		id,
		name: id,
		api: "openai-images",
		provider,
		type: "image",
	} as ImageModel<"openai-images">;
}

function classifierModel(
	id = "classifier",
	provider = "test",
): ClassifierModel<"llama-cpp-classify"> {
	return {
		id,
		name: id,
		api: "llama-cpp-classify",
		provider,
		type: "classifier",
	} as ClassifierModel<"llama-cpp-classify">;
}

// USAGE -----------------------------------------------------------------------

function usage(overrides: Partial<Usage> = {}): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		...overrides,
	};
}

// MESSAGE ---------------------------------------------------------------------

function message(text = "ok"): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "test",
		model: "chat",
		usage: usage(),
		stopReason: "stop",
		timestamp: 0,
	};
}

// reply

function reply(text = "ok"): ReplyStream {
	const stream = new ReplyStream();
	const result = message(text);
	stream.push({ type: "start", partial: result });
	stream.push({ type: "done", reason: "stop", message: result });
	stream.end(result);
	return stream;
}

// streams

function streams(text = "ok"): ProviderStreams {
	return {
		stream: vi.fn(() => reply(text)),
		streamSimple: vi.fn(() => reply(text)),
	};
}

// auth

function apiKeyAuth(overrides: Partial<ApiKeyAuth> = {}): ApiKeyAuth {
	return {
		name: "Key",
		resolve: async () => ({
			auth: { apiKey: "resolved-key" },
			source: "test",
		}),
		...overrides,
	};
}

// context

function context(): TranscriptContext {
	return normalizeContext({
		messages: [{ role: "user", content: "hello", timestamp: 0 }],
	});
}

// provider helper

function baseProvider(overrides: Partial<Provider> & { id: string }): Provider {
	return {
		name: overrides.id,
		auth: {},
		getModels: () => [],
		stream: () => reply(),
		streamSimple: () => reply(),
		...overrides,
	} as unknown as Provider;
}

describe("registry helpers", () => {
	it("recognizes chat APIs only", () => {
		expect(hasApi(chatModel(), "openai-completions")).toBe(true);
		expect(hasApi(chatModel(), "anthropic-messages")).toBe(false);
		expect(hasApi(imageModel() as never, "openai-completions")).toBe(false);
	});

	it("compares model identity by type, provider, and id", () => {
		expect(modelsAreEqual(chatModel(), chatModel())).toBe(true);
		expect(modelsAreEqual(chatModel(), chatModel("other"))).toBe(false);
		expect(modelsAreEqual(chatModel(), chatModel("chat", "other"))).toBe(
			false,
		);
		expect(modelsAreEqual(imageModel() as never, chatModel())).toBe(false);
		expect(modelsAreEqual(null, chatModel())).toBe(false);
		expect(modelsAreEqual(undefined, undefined)).toBe(false);
	});
});

describe("calculateCost", () => {
	it("applies base rates per million tokens", () => {
		const model = chatModel("chat", "test", {
			cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		});
		const result = calculateCost(
			model,
			usage({
				input: 1_000_000,
				output: 100_000,
				cacheRead: 500_000,
				cacheWrite: 200_000,
			}),
		);

		expect(result.input).toBeCloseTo(3);
		expect(result.output).toBeCloseTo(1.5);
		expect(result.cacheRead).toBeCloseTo(0.15);
		expect(result.cacheWrite).toBeCloseTo(0.75);
		expect(result.total).toBeCloseTo(5.4);
	});

	it("selects the newest matching cost tier", () => {
		const model = chatModel("chat", "test", {
			cost: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				tiers: [
					{
						inputTokensAbove: 100,
						input: 2,
						output: 3,
						cacheRead: 0.2,
						cacheWrite: 0,
					},
					{
						inputTokensAbove: 500,
						input: 4,
						output: 6,
						cacheRead: 0.4,
						cacheWrite: 0,
					},
				],
			},
		});

		const low = calculateCost(model, usage({ input: 50 }));
		expect(low.input).toBeCloseTo(0.00005);

		const mid = calculateCost(model, usage({ input: 200 }));
		expect(mid.input).toBeCloseTo(0.0004);

		const high = calculateCost(model, usage({ input: 200, cacheRead: 400 }));
		expect(high.input).toBeCloseTo(0.0024);
	});

	it("charges the long cache write at twice the input rate", () => {
		const model = chatModel("chat", "test", {
			cost: { input: 10, output: 0, cacheRead: 0, cacheWrite: 5 },
		});
		const result = calculateCost(
			model,
			usage({ cacheWrite: 1_000_000, cacheWrite1h: 400_000 }),
		);

		expect(result.cacheWrite).toBeCloseTo(11);
	});
});

describe("thinking levels", () => {
	it("only supports off for non-reasoning models", () => {
		expect(getSupportedThinkingLevels(chatModel())).toEqual(["off"]);
	});

	it("offers standard levels plus mapped extended levels", () => {
		expect(
			getSupportedThinkingLevels(
				chatModel("chat", "test", { reasoning: true }),
			),
		).toEqual(["off", "minimal", "low", "medium", "high"]);
		expect(
			getSupportedThinkingLevels(
				chatModel("chat", "test", {
					reasoning: true,
					thinkingLevelMap: { minimal: null, xhigh: "high", max: null },
				}),
			),
		).toEqual(["off", "low", "medium", "high", "xhigh"]);
	});

	it("keeps supported levels and clamps outward", () => {
		const model = chatModel("chat", "test", { reasoning: true });

		expect(clampThinkingLevel(model, "medium")).toBe("medium");
		expect(clampThinkingLevel(model, "max")).toBe("high");
		expect(clampThinkingLevel(model, "bogus" as never)).toBe("off");
		expect(clampThinkingLevel(chatModel(), "high")).toBe("off");
	});

	it("clamps upward to a mapped extended level", () => {
		const model = chatModel("chat", "test", {
			reasoning: true,
			thinkingLevelMap: { max: "max" },
		});

		expect(clampThinkingLevel(model, "xhigh")).toBe("max");
	});

	it("clamps upward past disabled levels", () => {
		const model = chatModel("chat", "test", {
			reasoning: true,
			thinkingLevelMap: { minimal: null, low: null },
		});

		expect(clampThinkingLevel(model, "minimal")).toBe("medium");
	});

	it("drops off and clamps reasoning effort", () => {
		const model = chatModel("chat", "test", { reasoning: true });

		expect(resolveReasoningEffort(model, "medium")).toBe("medium");
		expect(resolveReasoningEffort(model, "max")).toBe("high");
		expect(resolveReasoningEffort(model, "off")).toBeUndefined();
		expect(resolveReasoningEffort(model, undefined)).toBeUndefined();
	});
});

describe("createProvider", () => {
	it("requires at least one implementation and defaults the name", () => {
		expect(() =>
			createProvider({
				id: "empty",
				auth: {},
				models: [],
			} as CreateProviderOptions),
		).toThrow("Missing provider api: empty");

		const provider = createProvider({
			id: "test",
			baseUrl: "https://base.example",
			headers: { "x-base": "1" },
			auth: {},
			models: [chatModel()],
			api: streams(),
		} as CreateProviderOptions);

		expect(provider.name).toBe("test");
		expect(provider.baseUrl).toBe("https://base.example");
		expect(provider.headers).toEqual({ "x-base": "1" });
	});

	it("dispatches streaming through a single API implementation", async () => {
		const implementation = streams("single");
		const provider = createProvider({
			id: "test",
			auth: {},
			models: [chatModel()],
			api: implementation,
		} as CreateProviderOptions);

		const result = await provider.stream(chatModel(), context()).result();

		expect(result.content).toEqual([{ type: "text", text: "single" }]);
		expect(implementation.stream).toHaveBeenCalledOnce();
	});

	it("dispatches by model API and reports missing implementations", async () => {
		const openai = streams("openai");
		const provider = createProvider({
			id: "test",
			auth: {},
			models: [chatModel()],
			api: { "openai-completions": openai } as never,
		} as CreateProviderOptions);

		await provider.stream(chatModel(), context()).result();
		expect(openai.stream).toHaveBeenCalledOnce();

		const missing = await provider
			.stream(modelWithApi("anthropic-messages"), context())
			.result();
		expect(missing.stopReason).toBe("error");
		expect(missing.errorMessage).toContain(
			'Provider test has no API implementation for "anthropic-messages"',
		);
	});

	it("filters chat models but keeps every model type", () => {
		const provider = createProvider({
			id: "test",
			auth: {},
			models: [chatModel(), imageModel(), classifierModel()],
			api: streams(),
		} as CreateProviderOptions);

		expect(provider.getModels().map((model) => model.id)).toEqual(["chat"]);
		expect(provider.getAllModels?.().map((model) => model.id)).toEqual([
			"chat",
			"image",
			"classifier",
		]);
	});

	it("restores and refreshes dynamic models through publication", async () => {
		const fetched: unknown[] = [];
		const provider = createProvider({
			id: "test",
			auth: {},
			models: [chatModel()],
			api: streams(),
			fetchModels: async (refresh) => {
				fetched.push(refresh.stored);
				return [chatModel("network"), classifierModel("new-classifier")];
			},
		} as CreateProviderOptions);

		const updateStored = vi.fn();
		await provider.refreshModels?.({
			stored: {
				models: [imageModel("stored-image"), chatModel("chat", "other")],
				checkedAt: 0,
			},
			publish: async (publication) => {
				publication.update?.();
				return true;
			},
			allowNetwork: false,
			signal: new AbortController().signal,
		});
		expect(provider.getAllModels?.().map((model) => model.id)).toContain(
			"stored-image",
		);

		const persist = vi.fn();
		await provider.refreshModels?.({
			publish: async (publication) => {
				persist(publication.persist);
				publication.update?.();
				return true;
			},
			allowNetwork: true,
			signal: new AbortController().signal,
		});
		expect(provider.getAllModels?.().map((model) => model.id)).toEqual([
			"chat",
			"network",
			"new-classifier",
		]);
		expect(persist).toHaveBeenCalledWith(
			expect.objectContaining({
				models: expect.any(Array),
				checkedAt: expect.any(Number),
			}),
		);
		expect(updateStored).not.toHaveBeenCalled();
	});

	it("stops refreshing when the stored publication is rejected", async () => {
		const fetchModels = vi.fn(async () => []);
		const provider = createProvider({
			id: "test",
			auth: {},
			models: [chatModel()],
			api: streams(),
			fetchModels,
		} as CreateProviderOptions);

		await provider.refreshModels?.({
			stored: { models: [imageModel("stored")], checkedAt: 0 },
			publish: async () => false,
			allowNetwork: true,
			signal: new AbortController().signal,
		});

		expect(fetchModels).not.toHaveBeenCalled();
	});

	it("skips network refresh when disabled or aborted", async () => {
		const fetchModels = vi.fn(async () => []);
		const provider = createProvider({
			id: "test",
			auth: {},
			models: [chatModel()],
			api: streams(),
			fetchModels,
		} as CreateProviderOptions);

		await provider.refreshModels?.({
			publish: async () => true,
			allowNetwork: false,
			signal: new AbortController().signal,
		});
		const aborted = new AbortController();
		aborted.abort();
		await provider.refreshModels?.({
			publish: async () => true,
			allowNetwork: true,
			signal: aborted.signal,
		});

		expect(fetchModels).not.toHaveBeenCalled();
	});

	it("exposes deferred support only when an implementation provides it", async () => {
		const deferred = streams();
		deferred.fetchDeferred = vi.fn(() => reply("deferred"));
		deferred.cancelDeferred = vi.fn(async () => {});
		const provider = createProvider({
			id: "test",
			auth: {},
			models: [chatModel()],
			api: deferred,
		} as CreateProviderOptions);

		expect(provider.fetchDeferred).toBeDefined();
		expect(provider.cancelDeferred).toBeDefined();
		expect(
			(await provider.fetchDeferred!(chatModel(), {} as never).result())
				.content,
		).toEqual([{ type: "text", text: "deferred" }]);
		await provider.cancelDeferred?.(chatModel(), {} as never);
		expect(deferred.cancelDeferred).toHaveBeenCalledOnce();
	});

	it("reports deferred support missing for a specific API", async () => {
		const withDeferred = streams();
		withDeferred.fetchDeferred = vi.fn(() => reply("deferred"));
		const provider = createProvider({
			id: "test",
			auth: {},
			models: [chatModel()],
			api: {
				"openai-completions": withDeferred,
				"anthropic-messages": streams(),
			} as never,
		} as CreateProviderOptions);

		const missing = await provider
			.fetchDeferred?.(modelWithApi("anthropic-messages"), {} as never)
			.result();
		expect(missing?.errorMessage).toContain(
			"does not support deferred responses",
		);
	});

	it("delegates images and classifiers and reports missing APIs", async () => {
		const generateImages = vi.fn(async () => ({
			api: "openai-images" as const,
			provider: "test",
			model: "image",
			output: [],
			stopReason: "stop" as const,
			timestamp: 0,
		}));
		const classify = vi.fn(async () => ({
			api: "llama-cpp-classify" as const,
			provider: "test",
			model: "classifier",
			answers: {},
			stopReason: "stop" as const,
			timestamp: 0,
		}));
		const provider = createProvider({
			id: "test",
			auth: {},
			models: [],
			images: { "openai-images": { generateImages } as never },
			classifiers: { "llama-cpp-classify": { classify } as never },
		} as CreateProviderOptions);

		await provider.generateImages?.(imageModel(), { prompt: "cat" } as never);
		expect(generateImages).toHaveBeenCalledOnce();
		await provider.classify?.(classifierModel(), { messages: [] } as never);
		expect(classify).toHaveBeenCalledOnce();

		const missingImage = await provider.generateImages?.(
			{ ...imageModel(), api: "other-images" } as never,
			{ prompt: "cat" } as never,
		);
		expect(missingImage?.errorMessage).toContain(
			"no image generation implementation",
		);

		const missingClassifier = await provider.classify?.(
			{ ...classifierModel(), api: "other-classifier" } as never,
			{ messages: [] } as never,
		);
		expect(missingClassifier?.errorMessage).toContain(
			"no classifier implementation",
		);
	});
});

describe("createModels", () => {
	it("manages providers", () => {
		const models = createModels();
		const one = baseProvider({ id: "one" });
		const two = baseProvider({ id: "two" });

		models.setProvider(one);
		models.setProvider(two);
		expect(models.getProvider("one")).toBe(one);
		expect(models.getProviders().map((provider) => provider.id)).toEqual([
			"one",
			"two",
		]);

		models.deleteProvider("one");
		expect(models.getProvider("one")).toBeUndefined();
		models.clearProviders();
		expect(models.getProviders()).toEqual([]);
	});

	it("selects models by type and id", () => {
		const models = createModels();
		models.setProvider(
			baseProvider({
				id: "test",
				getModels: () => [chatModel()],
				getAllModels: () => [chatModel(), imageModel(), classifierModel()],
			}),
		);

		expect(models.getModels().map((model) => model.id)).toEqual(["chat"]);
		expect(models.getModel("test", "chat")?.id).toBe("chat");
		expect(models.getModel("test", "image")).toBeUndefined();
		expect(models.getModelsOfType("image").map((model) => model.id)).toEqual([
			"image",
		]);
		expect(
			models.getModelOfType("classifier", "test", "classifier")?.id,
		).toBe("classifier");
		expect(models.getAllModels().map((model) => model.id)).toEqual([
			"chat",
			"image",
			"classifier",
		]);
	});

	it("refreshes stored models without network access", async () => {
		const store = new InMemoryModelsStore();
		await store.write("test", {
			models: [chatModel("stored"), imageModel("stored-image")],
			checkedAt: Date.now(),
		});
		const calls: unknown[] = [];
		const provider = baseProvider({
			id: "test",
			refreshModels: async (refresh) => {
				calls.push(refresh);
				await refresh.publish({
					update: () => {},
				});
			},
		});
		const models = createModels({ modelsStore: store });
		models.setProvider(provider);

		const result = await models.refresh({ allowNetwork: false });

		expect(result.aborted).toBe(false);
		expect(result.errors.size).toBe(0);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			stored: {
				models: [
					expect.objectContaining({ id: "stored" }),
					expect.objectContaining({ id: "stored-image" }),
				],
			},
			allowNetwork: false,
			force: undefined,
		});
	});

	it("ignores stored models past the max age", async () => {
		const store = new InMemoryModelsStore();
		await store.write("test", {
			models: [chatModel("stored")],
			checkedAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
		});
		const calls: unknown[] = [];
		const provider = baseProvider({
			id: "test",
			refreshModels: async (refresh) => {
				calls.push(refresh);
				await refresh.publish({ update: () => {} });
			},
		});
		const models = createModels({ modelsStore: store });
		models.setProvider(provider);

		await models.refresh({ allowNetwork: false });

		expect(calls[0]).toMatchObject({ stored: undefined });
	});

	it("ignores stored models from another credential", async () => {
		const store = new InMemoryModelsStore();
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("test", async () => ({
			type: "api_key",
			key: "key-a",
		}));
		const stored: unknown[] = [];
		const provider = baseProvider({
			id: "test",
			refreshModels: async (refresh) => {
				stored.push(refresh.stored);
				await refresh.publish({
					persist: { models: [chatModel("network")] },
					update: () => {},
				});
			},
		});
		const models = createModels({ modelsStore: store, credentials });
		models.setProvider(provider);

		await models.refresh({ allowNetwork: false });
		await models.refresh({ allowNetwork: false });
		expect(stored[1]).toBeDefined();

		await credentials.modify("test", async () => ({
			type: "api_key",
			key: "key-b",
		}));
		await models.refresh({ allowNetwork: false });
		expect(stored[2]).toBeUndefined();
	});

	it("refreshes with resolved credentials over the network", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("test", async () => ({
			type: "api_key",
			key: "stored-key",
		}));
		const resolve = vi.fn(async () => ({
			auth: { apiKey: "fresh-key" },
			env: { REGION: "eu" },
			source: "test",
		}));
		const phases: unknown[] = [];
		const provider = baseProvider({
			id: "test",
			auth: { apiKey: { name: "Key", resolve } },
			refreshModels: async (refresh) => {
				phases.push({
					allowNetwork: refresh.allowNetwork,
					credential: refresh.credential,
					force: refresh.force,
				});
				await refresh.publish({ update: () => {} });
			},
		});
		const models = createModels({ credentials });
		models.setProvider(provider);

		const result = await models.refresh({ allowNetwork: true, force: true });

		expect(result.errors.size).toBe(0);
		expect(phases).toEqual([
			{
				allowNetwork: false,
				credential: { type: "api_key", key: "stored-key" },
				force: undefined,
			},
			{
				allowNetwork: true,
				credential: {
					type: "api_key",
					key: "fresh-key",
					env: { REGION: "eu" },
				},
				force: true,
			},
		]);
		expect(resolve).toHaveBeenCalledWith(
			expect.objectContaining({
				credential: { type: "api_key", key: "stored-key" },
			}),
		);
	});

	it("collects provider refresh errors and honors filters", async () => {
		const failure = new Error("refresh failed");
		const models = createModels();
		models.setProvider(
			baseProvider({
				id: "broken",
				refreshModels: async () => {
					throw failure;
				},
			}),
		);
		models.setProvider(
			baseProvider({
				id: "healthy",
				refreshModels: vi.fn(async () => {}),
			}),
		);

		const result = await models.refresh({ providers: ["broken", "healthy"] });

		expect(result.errors.get("broken")).toBe(failure);
		expect(result.errors.has("healthy")).toBe(false);
		expect(result.aborted).toBe(false);
	});

	it("reports credential store failures", async () => {
		const failure = new Error("store down");
		const credentials: CredentialStore = {
			read: async () => {
				throw failure;
			},
			list: async () => [],
			modify: async () => undefined,
			delete: async () => {},
		};
		const models = createModels({ credentials });
		models.setProvider(
			baseProvider({ id: "test", refreshModels: async () => {} }),
		);

		const result = await models.refresh();

		expect(result.errors.get("test")?.message).toContain(
			"Credential store read failed for test",
		);
	});

	it("returns early for an aborted refresh", async () => {
		const refreshModels = vi.fn(async () => {});
		const models = createModels();
		models.setProvider(baseProvider({ id: "test", refreshModels }));
		const controller = new AbortController();
		controller.abort();

		const result = await models.refresh({ signal: controller.signal });

		expect(result).toEqual({ aborted: true, errors: new Map() });
		expect(refreshModels).not.toHaveBeenCalled();
	});

	it("checks provider auth", async () => {
		const check = vi.fn(async () => ({
			source: "custom",
			type: "api_key" as const,
		}));
		const models = createModels();
		models.setProvider(
			baseProvider({
				id: "test",
				auth: {
					apiKey: { name: "Key", resolve: apiKeyAuth().resolve, check },
				},
			}),
		);

		expect(await models.checkAuth("missing")).toBeUndefined();
		expect(await models.checkAuth("test")).toEqual({
			source: "custom",
			type: "api_key",
		});

		const noAuth = createModels();
		noAuth.setProvider(baseProvider({ id: "plain" }));
		expect(await noAuth.checkAuth("plain")).toBeUndefined();
	});

	it("wraps auth check failures", async () => {
		const models = createModels();
		models.setProvider(
			baseProvider({
				id: "test",
				auth: {
					apiKey: {
						name: "Key",
						resolve: apiKeyAuth().resolve,
						check: async () => {
							throw new Error("denied");
						},
					},
				},
			}),
		);

		await expect(models.checkAuth("test")).rejects.toMatchObject({
			code: "auth",
		});
	});

	it("returns filtered available models", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("test", async () => ({
			type: "api_key",
			key: "key",
		}));
		const models = createModels({ credentials });
		models.setProvider(
			baseProvider({
				id: "test",
				auth: { apiKey: apiKeyAuth() },
				getModels: () => [chatModel("one"), chatModel("two")],
				filterModels: (entries) => entries.slice(0, 1),
			}),
		);
		models.setProvider(
			baseProvider({
				id: "plain",
				auth: {},
				getModels: () => [chatModel("hidden", "plain")],
			}),
		);

		const available = await models.getAvailable();

		expect(available.map((model) => model.id)).toEqual(["one"]);
	});

	it("keeps non-chat models in the full available list", async () => {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("test", async () => ({
			type: "api_key",
			key: "key",
		}));
		const models = createModels({ credentials });
		models.setProvider(
			baseProvider({
				id: "test",
				auth: { apiKey: apiKeyAuth() },
				getModels: () => [chatModel("one"), chatModel("two")],
				getAllModels: () => [
					chatModel("one"),
					chatModel("two"),
					imageModel("image"),
				],
				filterModels: (entries) => entries.slice(0, 1),
			}),
		);

		const available = await models.getAllAvailable();

		expect(available.map((model) => model.id)).toEqual(["one", "image"]);
	});

	it("resolves auth and merges model headers", async () => {
		const resolve = vi.fn(async () => ({
			auth: { apiKey: "key", headers: { "X-Test": "auth" } },
			source: "test",
		}));
		const models = createModels();
		models.setProvider(
			baseProvider({
				id: "test",
				auth: { apiKey: { name: "Key", resolve } },
			}),
		);

		const fromProvider = await models.getAuth("test");
		expect(fromProvider?.auth.apiKey).toBe("key");

		const fromModel = await models.getAuth(
			chatModel("chat", "test", {
				headers: { "x-test": "model", "x-new": "yes" },
			}),
		);
		expect(fromModel?.auth.headers).toEqual({
			"x-test": "model",
			"x-new": "yes",
		});
		expect(await models.getAuth("missing")).toBeUndefined();
	});

	it("streams with merged auth, headers, base URL, and environment", async () => {
		const implementation = streams("streamed");
		const resolve = vi.fn(async () => ({
			auth: {
				apiKey: "auth-key",
				headers: { "x-auth": "auth" },
				baseUrl: "https://auth.example",
			},
			env: { A: "1" },
			source: "test",
		}));
		const models = createModels();
		models.setProvider(
			baseProvider({
				id: "test",
				auth: { apiKey: { name: "Key", resolve } },
				stream: implementation.stream,
				streamSimple: implementation.streamSimple,
			}),
		);

		const result = await models
			.stream(chatModel(), context(), {
				apiKey: "option-key",
				env: { B: "2" },
				headers: { "x-option": "yes" },
				transformHeaders: (headers) => ({
					...headers,
					"x-transformed": "yes",
				}),
			})
			.result();

		expect(result.content).toEqual([{ type: "text", text: "streamed" }]);
		const [requestModel, , requestOptions] = (
			implementation.stream as unknown as { mock: { calls: unknown[][] } }
		).mock.calls[0]!;
		expect(requestModel).toMatchObject({ baseUrl: "https://auth.example" });
		expect(requestOptions).toMatchObject({
			apiKey: "option-key",
			headers: {
				"x-auth": "auth",
				"x-option": "yes",
				"x-transformed": "yes",
			},
			env: { A: "1", B: "2" },
		});
		expect(requestOptions).not.toHaveProperty("transformHeaders");

		const simple = await models
			.streamSimple(chatModel(), context(), { apiKey: "simple-key" })
			.result();
		expect(simple.stopReason).toBe("stop");
	});

	it("rejects unknown providers, non-chat models, and missing auth", async () => {
		const models = createModels();
		const unknown = await models.stream(chatModel(), context()).result();
		expect(unknown.errorMessage).toBe("Unknown provider: test");

		models.setProvider(baseProvider({ id: "test" }));
		const unconfigured = await models.stream(chatModel(), context()).result();
		expect(unconfigured.errorMessage).toBe(
			"Provider is not configured: test",
		);

		const image = await models
			.stream(imageModel() as never, context())
			.result();
		expect(image.errorMessage).toContain("is not a chat model");
	});

	it("delegates deferred fetches and cancellations", async () => {
		const fetchDeferred = vi.fn(() => reply("deferred"));
		const cancelDeferred = vi.fn(async () => {});
		const models = createModels();
		models.setProvider(
			baseProvider({
				id: "test",
				auth: { apiKey: apiKeyAuth() },
				fetchDeferred,
				cancelDeferred,
			}),
		);

		const result = await models.fetchDeferred(chatModel(), {} as never);
		expect(result.content).toEqual([{ type: "text", text: "deferred" }]);
		await models.cancelDeferred(chatModel(), {} as never);
		expect(fetchDeferred).toHaveBeenCalledOnce();
		expect(cancelDeferred).toHaveBeenCalledOnce();
	});

	it("reports unsupported deferred operations", async () => {
		const models = createModels();
		models.setProvider(
			baseProvider({ id: "test", auth: { apiKey: apiKeyAuth() } }),
		);

		const fetched = await models.fetchDeferred(chatModel(), {} as never);
		expect(fetched.errorMessage).toContain(
			"does not support deferred responses",
		);
		await expect(
			models.cancelDeferred(chatModel(), {} as never),
		).rejects.toThrow("does not support deferred responses");
	});

	it("delegates images and classifiers and reports unsupported providers", async () => {
		const generateImages = vi.fn(async () => ({
			api: "openai-images" as const,
			provider: "test",
			model: "image",
			output: [],
			stopReason: "stop" as const,
			timestamp: 0,
		}));
		const classify = vi.fn(async () => ({
			api: "llama-cpp-classify" as const,
			provider: "test",
			model: "classifier",
			answers: {},
			stopReason: "stop" as const,
			timestamp: 0,
		}));
		const models = createModels();
		models.setProvider(
			baseProvider({
				id: "test",
				auth: { apiKey: apiKeyAuth() },
				generateImages,
				classify,
			}),
		);

		await models.generateImages(imageModel(), { prompt: "cat" } as never);
		await models.classify(classifierModel(), { messages: [] } as never);
		expect(generateImages).toHaveBeenCalledOnce();
		expect(classify).toHaveBeenCalledOnce();

		const plain = createModels();
		plain.setProvider(
			baseProvider({ id: "test", auth: { apiKey: apiKeyAuth() } }),
		);
		const image = await plain.generateImages(imageModel(), {
			prompt: "cat",
		} as never);
		expect(image.errorMessage).toContain("does not support image generation");
		const classified = await plain.classify(classifierModel(), {
			messages: [],
		} as never);
		expect(classified.errorMessage).toContain(
			"does not support classification",
		);
	});
});
