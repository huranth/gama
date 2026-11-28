// CATALOG ALL -----------------------------------------------------------------

import { describe, expect, it } from "vitest";
import {
	builtinModels,
	builtinProviders,
	getBuiltinModel,
	getBuiltinModels,
	getBuiltinProviders,
} from "../src/catalog/all.ts";

describe("builtin catalog", () => {
	it("exposes no hard-coded builtin providers or models", () => {
		expect(builtinProviders()).toEqual([]);
		expect(getBuiltinProviders()).toEqual([]);
		expect(getBuiltinModels("openai")).toEqual([]);
		expect(getBuiltinModel("openai", "gpt-5")).toBeUndefined();
	});

	it("creates an empty mutable model registry", () => {
		const models = builtinModels();

		expect(models.getModels()).toEqual([]);
		expect(models.getModel("missing", "missing")).toBeUndefined();
	});
});
