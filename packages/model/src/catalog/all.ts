// ALL -------------------------------------------------------------------------

import type { CreateModelsOptions } from "../registry.ts";
import {
	createModels,
	type MutableModels,
	type Provider,
} from "../registry.ts";
import type { Api, Model } from "../types.ts";

// builtin provider

export type BuiltinProvider = string;

// builtin providers

export function builtinProviders(): Provider[] {
	return [];
}

// builtin models

export function builtinModels(options?: CreateModelsOptions): MutableModels {
	return createModels(options);
}

// builtin providers

export function getBuiltinProviders(): BuiltinProvider[] {
	return [];
}

// builtin models

export function getBuiltinModels(_provider: string): Model<Api>[] {
	return [];
}

// builtin model

export function getBuiltinModel(
	_provider: string,
	_modelId: string,
): Model<Api> | undefined {
	return undefined;
}
