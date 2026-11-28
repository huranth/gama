// MODEL RUN -------------------------------------------------------------------

import type { CredentialStore, Model } from "@huranth/gama-ai";
import { ModelHub } from "../src/core/model-run.ts";
import { InMemoryCodingAgentModelsStore } from "../src/core/models-store.ts";
import { ModelRegistry } from "../src/core/roster.ts";

export const testAnthropicModel: Model<"anthropic-messages"> = {
	id: "claude-sonnet-4-5",
	name: "Claude Sonnet 4.5",
	api: "anthropic-messages",
	provider: "anthropic",
	baseUrl: "https://api.anthropic.com",
	reasoning: true,
	input: ["text"],
	cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
	contextWindow: 200_000,
	maxTokens: 8192,
};

const runtimes = new WeakMap<ModelRegistry, ModelHub>();

// anthropic provider

export function registerTestAnthropicProvider(registry: ModelRegistry): void {
	registry.registerProvider("anthropic", {
		baseUrl: "https://api.anthropic.com",
		apiKey: "test-key",
		api: "anthropic-messages",
		models: [
			{
				id: testAnthropicModel.id,
				name: testAnthropicModel.name,
				reasoning: true,
				input: ["text"],
				cost: testAnthropicModel.cost,
				contextWindow: 200_000,
				maxTokens: 8192,
			},
		],
	});
}

// wrap

function wrap(runtime: ModelHub): ModelRegistry {
	const registry = new ModelRegistry(runtime);
	runtimes.set(registry, runtime);
	return registry;
}

// model registry

export async function createModelRegistry(
	credentials: CredentialStore,
	modelsPath?: string,
): Promise<ModelRegistry> {
	return wrap(
		await ModelHub.create({
			credentials,
			modelsPath,
			modelsStore: new InMemoryCodingAgentModelsStore(),
			allowModelNetwork: false,
			includeBuiltinProviders: true,
		}),
	);
}

// model registry

export async function createInMemoryModelRegistry(
	credentials: CredentialStore,
): Promise<ModelRegistry> {
	return wrap(
		await ModelHub.create({
			credentials,
			modelsPath: null,
			allowModelNetwork: false,
			includeBuiltinProviders: true,
		}),
	);
}

// model runtime

export function getModelRuntime(modelRegistry: ModelRegistry): ModelHub {
	const runtime = runtimes.get(modelRegistry);
	if (!runtime)
		throw new Error("ModelRegistry was not created by the test helper");
	return runtime;
}
