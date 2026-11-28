// SOURCE RESOLVER -------------------------------------------------------------

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// CONSTANTS -------------------------------------------------------------------

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const resolverUrl = pathToFileURL(
	resolve(packageRoot, "src/dev/source-resolver.ts"),
).href;

// TYPES -----------------------------------------------------------------------

type ProbeResult = Record<string, unknown>;

// run probe

function probe(action: string): ProbeResult {
	const script = `
		try {
			${action}
		} catch (error) {
			console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
		}
	`;
	const result = spawnSync(
		process.execPath,
		["--import", resolverUrl, "--input-type=module", "--eval", script],
		{ cwd: packageRoot, encoding: "utf8" },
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

	return JSON.parse(lastLine) as ProbeResult;
}

// normalize

function normalizePath(value: string): string {
	return value.replace(/\\/g, "/").replace(/^file:\/\/\//, "");
}

describe("dev source resolver", () => {
	it("resolves workspace aliases to source files", () => {
		const result = probe(`
			const resolved = import.meta.resolve("@huranth/gama-tui");
			const module = await import("@huranth/gama-tui");
			console.log(JSON.stringify({
				resolved,
				setKeybindings: typeof module.setKeybindings,
			}));
		`);

		expect(normalizePath(String(result.resolved))).toContain(
			"packages/ui/src/index.ts",
		);
		expect(result.setKeybindings).toBe("function");
	});

	it("maps .js subpaths onto .ts sources", () => {
		const result = probe(`
			const resolved = import.meta.resolve("@huranth/gama-tui/keybindings.js");
			const module = await import("@huranth/gama-tui/keybindings.js");
			console.log(JSON.stringify({ resolved, keymap: typeof module.Keymap }));
		`);

		expect(normalizePath(String(result.resolved))).toContain(
			"packages/ui/src/keybindings.ts",
		);
		expect(result.keymap).toBe("function");
	});

	it("reports a matched alias with no source file", () => {
		const result = probe(`
			await import("@huranth/gama-tui/does-not-exist.js");
		`);

		expect(String(result.error)).toContain(
			"Source runtime could not resolve",
		);
		expect(String(result.error)).toContain(
			"@huranth/gama-tui/does-not-exist.js",
		);
		expect(String(result.error)).toContain("@huranth/gama-tui/*");
	});

	it("leaves unrelated specifiers untouched", () => {
		const result = probe(`
			const resolved = import.meta.resolve("node:path");
			console.log(JSON.stringify({ resolved }));
		`);

		expect(result.resolved).toBe("node:path");
	});
});
