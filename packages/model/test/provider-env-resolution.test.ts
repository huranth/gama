// PROVIDER ENV RESOLUTION -----------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import type { ProviderEnv } from "../src/types.ts";
import { getProviderEnvValue } from "../src/utils/provider-env.ts";

const NAME = "GAMA_TEST_PROVIDER_ENV_RESOLUTION";

afterEach(() => {
	delete process.env[NAME];
});

describe("getProviderEnvValue precedence", () => {
	it("returns an explicit value before the process environment", () => {
		process.env[NAME] = "process";

		expect(getProviderEnvValue(NAME, { [NAME]: "explicit" })).toBe(
			"explicit",
		);
		expect(getProviderEnvValue(NAME, { [NAME]: "" })).toBe("");
	});

	it("lets an explicit undefined shadow the process environment", () => {
		process.env[NAME] = "process";

		const explicit = { [NAME]: undefined } as unknown as ProviderEnv;

		expect(getProviderEnvValue(NAME, explicit)).toBeUndefined();
	});

	it("only consults own environment properties", () => {
		process.env[NAME] = "process";
		const inherited = Object.create({ [NAME]: "inherited" }) as ProviderEnv;

		expect(getProviderEnvValue(NAME, inherited)).toBe("process");
		expect(getProviderEnvValue(NAME, {})).toBe("process");
	});

	it("returns empty process values and undefined when absent", () => {
		process.env[NAME] = "";
		expect(getProviderEnvValue(NAME)).toBe("");

		delete process.env[NAME];
		expect(getProviderEnvValue(NAME)).toBeUndefined();
	});
});
