// AUTH CONTEXT ----------------------------------------------------------------

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultProviderAuthContext } from "../src/auth/context.ts";

const ENV_NAME = "GAMA_TEST_AUTH_CONTEXT";
const tempDirs: string[] = [];

afterEach(() => {
	delete process.env[ENV_NAME];
	for (const dir of tempDirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

describe("defaultProviderAuthContext", () => {
	it("trims environment values and ignores empty values", async () => {
		const ctx = defaultProviderAuthContext();

		process.env[ENV_NAME] = "  secret  ";
		await expect(ctx.env(ENV_NAME)).resolves.toBe("secret");

		process.env[ENV_NAME] = "   ";
		await expect(ctx.env(ENV_NAME)).resolves.toBeUndefined();

		delete process.env[ENV_NAME];
		await expect(ctx.env(ENV_NAME)).resolves.toBeUndefined();
	});

	it("detects files but not directories or missing paths", async () => {
		const ctx = defaultProviderAuthContext();
		const root = mkdtempSync(join(tmpdir(), "gama-auth-context-"));
		tempDirs.push(root);
		const file = join(root, "credential.json");
		const directory = join(root, "nested");
		writeFileSync(file, "{}");
		mkdirSync(directory);

		await expect(ctx.fileExists(file)).resolves.toBe(true);
		await expect(ctx.fileExists(directory)).resolves.toBe(false);
		await expect(ctx.fileExists(join(root, "missing.json"))).resolves.toBe(
			false,
		);
	});
});
