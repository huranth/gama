// BROWSER ABORT CLEANUP -------------------------------------------------------

import { readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { browserFetch } from "../src/core/tools/web/browser.ts";

// STATE -----------------------------------------------------------------------

const originalChromePath = process.env.CHROME_PATH;

// CLEANUP ---------------------------------------------------------------------

afterEach(() => {
	if (originalChromePath === undefined) delete process.env.CHROME_PATH;
	else process.env.CHROME_PATH = originalChromePath;
});

// profiles

function profiles(): Set<string> {
	return new Set(
		readdirSync(tmpdir())
			.filter((name) => name.startsWith("gama-chrome-"))
			.map((name) => join(tmpdir(), name)),
	);
}

it("does not leave a profile when already aborted", async () => {
	process.env.CHROME_PATH = process.execPath;
	const before = profiles();
	const controller = new AbortController();
	controller.abort();

	try {
		await expect(
			browserFetch("https://example.com", { signal: controller.signal }),
		).rejects.toThrow("Cancelled");
		const leaked = [...profiles()].filter((path) => !before.has(path));
		expect(leaked).toEqual([]);
	} finally {
		for (const path of profiles()) {
			if (!before.has(path)) rmSync(path, { recursive: true, force: true });
		}
	}
});
