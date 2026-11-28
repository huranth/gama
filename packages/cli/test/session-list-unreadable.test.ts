// SESSION LIST UNREADABLE -----------------------------------------------------

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const { Readable } = await import("node:stream");

	return {
		...actual,
		createReadStream: ((path: string, options?: unknown) => {
			if (String(path).includes("broken")) {
				return new Readable({
					read() {
						this.destroy(new Error("permission denied"));
					},
				});
			}
			return actual.createReadStream(path, options as never);
		}) as typeof actual.createReadStream,
	};
});

// store

const { SessionStore } = await import("../src/core/sessions.ts");

const AGENT_DIR_ENV = "GAMA_CODING_AGENT_DIR";

describe("SessionStore unreadable sessions", () => {
	let tempDir: string;
	let previousAgentDir: string | undefined;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "gama-session-unreadable-"));
		previousAgentDir = process.env[AGENT_DIR_ENV];
		process.env[AGENT_DIR_ENV] = join(tempDir, "agent");
	});

	afterEach(() => {
		if (previousAgentDir === undefined) delete process.env[AGENT_DIR_ENV];
		else process.env[AGENT_DIR_ENV] = previousAgentDir;
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("lists a session whose file cannot be read", async () => {
		const sessionsDir = join(tempDir, "agent", "sessions");
		mkdirSync(sessionsDir, { recursive: true });
		const broken = join(sessionsDir, "broken.jsonl");
		writeFileSync(
			broken,
			'{"type":"session","id":"broken","timestamp":"2025-01-01T00:00:00Z"}\n',
		);

		const all = await SessionStore.listAll();
		const info = all.find((entry) => entry.path === broken);

		expect(info?.readError).toContain("permission denied");
		expect(info?.firstMessage).toContain("unreadable");
	});
});
