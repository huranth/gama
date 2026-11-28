// CONFIGURED RUNTIME ----------------------------------------------------------

import { join } from "node:path";
import {
	type Api,
	type Context,
	contentText,
	type Model,
	type ModelsSimpleStreamOptions,
} from "@huranth/gama-ai";
import { ModelHub } from "@huranth/gama-harness";

// TYPES -----------------------------------------------------------------------

type ModelFields = {
	id: string;
	name: string;
	provider: string;
	reasoning: boolean;
	input: Array<"text" | "image">;
	cost: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
	};
	contextWindow: number;
	maxTokens: number;
};

// runtime output

export type ProviderRuntimeOutput = {
	result:
		| {
				validRequestReceived: boolean;
				model: ModelFields;
				response: {
					text: string;
					stopReason: string;
					inputTokens: number;
					outputTokens: number;
				};
		  }
		| { error: string };
};

// model output

export type AddedModelOutput = {
	result:
		| { model: ModelFields; existingModelsPreserved: boolean }
		| { error: string };
};

// provider scenario

type ProviderScenario = {
	providerId: string;
	modelId: string;
	createContext(): Context;
	options?: ModelsSimpleStreamOptions;
	validRequestReceived(): boolean;
};

// model fields

function modelFields(model: Model<Api>): ModelFields {
	return {
		id: model.id,
		name: model.name,
		provider: model.provider,
		reasoning: model.reasoning,
		input: [...model.input],
		cost: {
			input: model.cost.input,
			output: model.cost.output,
			cacheRead: model.cost.cacheRead,
			cacheWrite: model.cost.cacheWrite,
		},
		contextWindow: model.contextWindow,
		maxTokens: model.maxTokens,
	};
}

// model runtime

export function loadConfiguredModelRuntime(
	agentDir: string,
): Promise<ModelHub> {
	return ModelHub.create({
		modelsPath: join(agentDir, "models.json"),
		authPath: join(agentDir, "auth.json"),
		modelsStorePath: join(agentDir, "models-store.json"),
		allowModelNetwork: false,
	});
}

// inspect provider

export async function inspectProvider(
	runtime: ModelHub,
	scenario: ProviderScenario,
): Promise<ProviderRuntimeOutput> {
	await runtime.refresh({ allowNetwork: false });
	const configurationError = runtime.getError();
	if (configurationError) return { result: { error: configurationError } };
	const model = runtime.getModel(scenario.providerId, scenario.modelId);
	if (!model) {
		const error =
			`Model ${scenario.providerId}/${scenario.modelId} is ` +
			`unavailable after reload.`;
		return { result: { error } };
	}
	try {
		const response = await runtime.completeSimple(
			model,
			scenario.createContext(),
			scenario.options,
		);
		return {
			result: {
				validRequestReceived: scenario.validRequestReceived(),
				model: modelFields(model),
				response: {
					text: contentText(response.content),
					stopReason: response.stopReason,
					inputTokens: response.usage.input,
					outputTokens: response.usage.output,
				},
			},
		};
	} catch (error) {
		return {
			result: {
				error: error instanceof Error ? error.message : String(error),
			},
		};
	}
}

// added model

export async function inspectAddedModel(
	runtime: ModelHub,
	providerId: string,
	modelId: string,
): Promise<AddedModelOutput> {
	const existingModelIds = runtime.getModels(providerId).map(({ id }) => id);
	await runtime.refresh({ allowNetwork: false });
	const configurationError = runtime.getError();
	if (configurationError) return { result: { error: configurationError } };
	const model = runtime.getModel(providerId, modelId);
	if (!model) {
		return {
			result: {
				error:
					`Model ${providerId}/${modelId} is unavailable after ` +
					`reload.`,
			},
		};
	}
	return {
		result: {
			model: modelFields(model),
			existingModelsPreserved: existingModelIds.every(
				(id) => runtime.getModel(providerId, id) !== undefined,
			),
		},
	};
}
