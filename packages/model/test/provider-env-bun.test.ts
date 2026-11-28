// PROVIDER ENV BUN ------------------------------------------------------------

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// CONSTANTS -------------------------------------------------------------------

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// probe

function probe(body: string): Record<string, unknown> {
	const script = `
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.defineProperty(process.versions, "bun", { value: "1.0", configurable: true });
		${body}
	`;
	const result = spawnSync(
		process.execPath,
		["--input-type=module", "--eval", script],
		{
			cwd: packageRoot,
			encoding: "utf8",
		},
	);

	if (result.status !== 0) {
		throw new Error(
			`Probe failed (exit ${result.status})\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
		);
	}

	const lines = result.stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	const lastLine = lines.at(-1);
	if (!lastLine) {
		throw new Error(`Probe produced no output\nSTDERR:\n${result.stderr}`);
	}

	return JSON.parse(lastLine) as Record<string, unknown>;
}

describe("Bun sandbox environment", () => {
	it("reads and caches /proc/self/environ when the environment is empty", () => {
		const result = probe(`
			globalThis.require = () => ({
				readFileSync: () => "A=1\\0B=two\\0NO_EQUALS\\0=empty\\0",
			});
			const { getProviderEnvValue } = await import("./src/utils/provider-env.ts");
			const a = getProviderEnvValue("A");
			const b = getProviderEnvValue("B");
			globalThis.require = () => {
				throw new Error("cache should be used");
			};
			const cached = getProviderEnvValue("B");
			console.log(JSON.stringify({
				a,
				b,
				cached,
				noEquals: getProviderEnvValue("NO_EQUALS"),
				missing: getProviderEnvValue("MISSING"),
			}));
		`);

		expect(result).toMatchObject({ a: "1", b: "two", cached: "two" });
		expect(result.noEquals).toBeUndefined();
		expect(result.missing).toBeUndefined();
	});

	it("treats an unreadable environment file as empty", () => {
		const result = probe(`
			globalThis.require = () => ({
				readFileSync: () => {
					throw new Error("no proc");
				},
			});
			const { getProviderEnvValue } = await import("./src/utils/provider-env.ts");
			console.log(JSON.stringify({ a: getProviderEnvValue("A") }));
		`);

		expect(result.a).toBeUndefined();
	});

	it("prefers a populated process environment", () => {
		const result = probe(`
			process.env.A = "process";
			globalThis.require = () => ({
				readFileSync: () => {
					throw new Error("sandbox should not be read");
				},
			});
			const { getProviderEnvValue } = await import("./src/utils/provider-env.ts");
			console.log(JSON.stringify({ a: getProviderEnvValue("A") }));
		`);

		expect(result.a).toBe("process");
	});
});
