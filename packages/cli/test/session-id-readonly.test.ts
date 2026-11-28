// SESSION ID ------------------------------------------------------------------

import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { assertValidSessionId, SessionStore } from "../src/core/sessions.ts";
import { SettingsStore } from "../src/core/settings.ts";
import { createSessionManager } from "../src/main.ts";
import type { Args } from "../src/start/args.ts";

// CONSTANTS -------------------------------------------------------------------

const cliPath = resolve(__dirname, "../src/cli.ts");
const sourceResolverUrl = pathToFileURL(
	resolve(__dirname, "../src/dev/source-resolver.ts"),
).href;
const tempDirs: string[] = [];

afterEach(() => {
	vi.restoreAllMocks();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

// temp dir

function createTempDir(): string {
	const dir = realpathSync(
		mkdtempSync(join(tmpdir(), "gama-session-id-readonly-")),
	);
	tempDirs.push(dir);
	return dir;
}

// session id

function hasSessionWithId(root: string, sessionId: string): boolean {
	if (!existsSync(root)) return false;
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const path = join(root, entry.name);
		if (entry.isDirectory() && hasSessionWithId(path, sessionId)) return true;
		if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;

		try {
			const firstLine = readFileSync(path, "utf8").split("\n", 1)[0];
			const header = JSON.parse(firstLine) as { type?: string; id?: string };
			if (header.type === "session" && header.id === sessionId) return true;
		} catch {
			// probe
		}
	}
	return false;
}

// run cli

async function runCli(
	args: string[],
): Promise<{ code: number | null; agentDir: string }> {
	const tempRoot = createTempDir();
	const agentDir = join(tempRoot, "agent");
	const projectDir = join(tempRoot, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(projectDir, { recursive: true });

	const code = await new Promise<number | null>((resolvePromise, reject) => {
		const child = spawn(
			process.execPath,
			["--import", sourceResolverUrl, cliPath, ...args],
			{
				cwd: projectDir,
				env: {
					...process.env,
					[ENV_AGENT_DIR]: agentDir,
					GAMA_OFFLINE: "1",
				},
				stdio: ["ignore", "ignore", "ignore"],
			},
		);
		child.on("error", reject);
		child.on("close", resolvePromise);
	});

	return { code, agentDir };
}

// args

function args(overrides: Partial<Args>): Args {
	return {
		messages: [],
		fileArgs: [],
		unknownFlags: new Map(),
		unknownFlagValueArgs: [],
		diagnostics: [],
		...overrides,
	};
}

// persist session

function persistSession(session: SessionStore, content: string): void {
	session.appendMessage({ role: "user", content, timestamp: Date.now() });
	session.appendMessage({
		role: "assistant",
		content: [{ type: "text", text: "persisted" }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "test",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	});
}

describe("--session-id", () => {
	it("rejects Windows reserved device names for new session ids", () => {
		const tempRoot = createTempDir();
		const projectDir = join(tempRoot, "project");
		const sessionDir = join(tempRoot, "sessions");
		mkdirSync(projectDir, { recursive: true });

		for (const id of ["CON", "NUL", "COM1"]) {
			expect(() =>
				SessionStore.create(projectDir, sessionDir, { id }),
			).toThrow(/Reserved session id/);
		}
	});

	it("rejects session ids longer than 200 characters", () => {
		const tempRoot = createTempDir();
		const projectDir = join(tempRoot, "project");
		const sessionDir = join(tempRoot, "sessions");
		mkdirSync(projectDir, { recursive: true });

		expect(() =>
			SessionStore.create(projectDir, sessionDir, { id: "a".repeat(201) }),
		).toThrow(/Long session id: 200/);
		expect(() => assertValidSessionId("a".repeat(200))).not.toThrow();
	});

	it("does not persist a custom ID for metadata commands", async () => {
		const result = await runCli(["--session-id", "read-only-help", "--help"]);

		expect(result.code).toBe(0);
		expect(
			hasSessionWithId(join(result.agentDir, "sessions"), "read-only-help"),
		).toBe(false);
	});

	it("creates missing IDs and reopens existing IDs in process", async () => {
		const tempRoot = createTempDir();
		const projectDir = join(tempRoot, "project");
		const sessionDir = join(tempRoot, "sessions");
		mkdirSync(projectDir, { recursive: true });
		const settingsManager = SettingsStore.inMemory();
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});

		const readOnly = await createSessionManager(
			args({ sessionId: "read-only", help: true }),
			projectDir,
			sessionDir,
			settingsManager,
		);
		expect(readOnly.getSessionId()).toBe("read-only");
		expect(readOnly.getSessionFile()).toBeUndefined();

		const created = await createSessionManager(
			args({ sessionId: "persisted-id" }),
			projectDir,
			sessionDir,
			settingsManager,
		);
		persistSession(created, "persist me");
		expect(consoleError).toHaveBeenCalledWith(
			expect.stringContaining("Session missing"),
		);

		consoleError.mockClear();
		const reopened = await createSessionManager(
			args({ sessionId: "persisted-id" }),
			projectDir,
			sessionDir,
			settingsManager,
		);
		expect(reopened.getSessionFile()).toBe(created.getSessionFile());
		expect(consoleError).not.toHaveBeenCalled();
	});

	it("looks up exact IDs without building full session listings", async () => {
		const tempRoot = createTempDir();
		const projectDir = join(tempRoot, "project");
		const sessionDir = join(tempRoot, "sessions");
		mkdirSync(projectDir, { recursive: true });
		const unrelated = SessionStore.create(projectDir, sessionDir, {
			id: "unrelated-id",
		});
		persistSession(unrelated, "large transcript contents must not be loaded");
		const list = vi
			.spyOn(SessionStore, "list")
			.mockRejectedValue(new Error("unexpected full listing"));
		vi.spyOn(console, "error").mockImplementation(() => {});

		const created = await createSessionManager(
			args({ sessionId: "fresh-id" }),
			projectDir,
			sessionDir,
			SettingsStore.inMemory(),
		);

		expect(created.getSessionId()).toBe("fresh-id");
		expect(list).not.toHaveBeenCalled();
	});

	it("reopens an exact ID from a renamed session file", async () => {
		const tempRoot = createTempDir();
		const projectDir = join(tempRoot, "project");
		const sessionDir = join(tempRoot, "sessions");
		mkdirSync(projectDir, { recursive: true });
		const original = SessionStore.create(projectDir, sessionDir, {
			id: "renamed-id",
		});
		persistSession(original, "persist me");
		const renamedPath = join(sessionDir, "imported-session.jsonl");
		renameSync(original.getSessionFile()!, renamedPath);

		const reopened = await createSessionManager(
			args({ sessionId: "renamed-id" }),
			projectDir,
			sessionDir,
			SettingsStore.inMemory(),
		);

		expect(reopened.getSessionFile()).toBe(renamedPath);
	});

	it("filters exact IDs by cwd in a custom session directory", () => {
		const tempRoot = createTempDir();
		const projectA = join(tempRoot, "project-a");
		const projectB = join(tempRoot, "project-b");
		const sessionDir = join(tempRoot, "sessions");
		mkdirSync(projectA, { recursive: true });
		mkdirSync(projectB, { recursive: true });
		const foreign = SessionStore.create(projectB, sessionDir, {
			id: "foreign-id",
		});
		persistSession(foreign, "foreign session");

		expect(
			SessionStore.findById(projectA, "foreign-id", sessionDir),
		).toBeUndefined();
		expect(SessionStore.findById(projectB, "foreign-id", sessionDir)).toBe(
			foreign.getSessionFile(),
		);
	});

	it("rejects an existing fork target in process", async () => {
		const tempRoot = createTempDir();
		const projectDir = join(tempRoot, "project");
		const sessionDir = join(tempRoot, "sessions");
		mkdirSync(projectDir, { recursive: true });
		const source = SessionStore.create(projectDir, sessionDir, {
			id: "source-id",
		});
		persistSession(source, "source");
		const target = SessionStore.create(projectDir, sessionDir, {
			id: "existing-id",
		});
		persistSession(target, "target");
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new Error(`exit:${code}`);
		});

		await expect(
			createSessionManager(
				args({ fork: "source-id", sessionId: "existing-id" }),
				projectDir,
				sessionDir,
				SettingsStore.inMemory(),
			),
		).rejects.toThrow("exit:1");
	});
});
