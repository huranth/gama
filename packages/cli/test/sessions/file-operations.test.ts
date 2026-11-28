// FILE OPERATIONS -------------------------------------------------------------

import { constants as bufferConstants } from "buffer";
import {
	appendFileSync,
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	appendSessionLine,
	writeSessionFileAtomically,
} from "../../src/core/session/files.ts";
import {
	findMostRecentSession,
	loadEntriesFromFile,
	SessionStore,
} from "../../src/core/sessions.ts";
import {
	assistantMsg,
	readSessionFileRoles,
	userMsg,
} from "../test-helpers.ts";

// CONSTANTS -------------------------------------------------------------------

const HEADER_SCAN_LIMIT_BYTES = 1024 * 1024;

describe("loadEntriesFromFile", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `session-test-${Date.now()}`);
		mkdirSync(tempDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	function writeSessionHeader(
		file: string,
		cwd: string,
		id: string,
		prefix = "",
	): void {
		writeFileSync(
			file,
			`${prefix}${JSON.stringify({
				type: "session",
				version: 3,
				id,
				timestamp: "2025-01-01T00:00:00Z",
				cwd,
			})}\n`,
		);
	}

	it("returns empty array for non-existent file", () => {
		const entries = loadEntriesFromFile(join(tempDir, "nonexistent.jsonl"));
		expect(entries).toEqual([]);
	});

	it("returns empty array for empty file", () => {
		const file = join(tempDir, "empty.jsonl");
		writeFileSync(file, "");
		expect(loadEntriesFromFile(file)).toEqual([]);
	});

	it("returns empty array for file without valid session header", () => {
		const file = join(tempDir, "no-header.jsonl");
		writeFileSync(file, '{"type":"message","id":"1"}\n');
		expect(loadEntriesFromFile(file)).toEqual([]);
	});

	it("returns empty array for malformed JSON", () => {
		const file = join(tempDir, "malformed.jsonl");
		writeFileSync(file, "not json\n");
		expect(loadEntriesFromFile(file)).toEqual([]);
	});

	it("loads valid session file", () => {
		const file = join(tempDir, "valid.jsonl");
		writeFileSync(
			file,
			'{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n' +
				'{"type":"message","id":"1","parentId":null,"timestamp":"2025-01-01T00:00:01Z","message":{"ro' +
				'le":"user","content":"hi","timestamp":1}}\n',
		);
		const entries = loadEntriesFromFile(file);
		expect(entries).toHaveLength(2);
		expect(entries[0].type).toBe("session");
		expect(entries[1].type).toBe("message");
	});

	it("skips malformed lines but keeps valid ones", () => {
		const file = join(tempDir, "mixed.jsonl");
		writeFileSync(
			file,
			'{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n' +
				"not valid json\n" +
				'{"type":"message","id":"1","parentId":null,"timestamp":"2025-01-01T00:00:01Z","message":{"ro' +
				'le":"user","content":"hi","timestamp":1}}\n',
		);
		const entries = loadEntriesFromFile(file);
		expect(entries).toHaveLength(2);
	});

	it("reads an unterminated valid record without writing", () => {
		const file = join(tempDir, "unterminated.jsonl");
		const content =
			'{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n' +
			'{"type":"message","id":"1","parentId":null,"timestamp":"2025-01-01T00:00:01Z","message":{"rol' +
			'e":"user","content":"hi","timestamp":1}}';
		writeFileSync(file, content);

		expect(loadEntriesFromFile(file)).toHaveLength(2);
		expect(readFileSync(file, "utf8")).toBe(content);
	});

	it("reads an unterminated malformed final fragment without writing", () => {
		const file = join(tempDir, "malformed-tail.jsonl");
		const content =
			'{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n' +
			'{"type":"message"';
		writeFileSync(file, content);

		expect(loadEntriesFromFile(file)).toHaveLength(1);
		expect(readFileSync(file, "utf8")).toBe(content);
	});

	it("repairs a missing trailing newline on append", () => {
		const file = join(tempDir, "repair.jsonl");
		const header =
			'{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z"}';
		const record = '{"type":"message","id":"1"}';
		writeFileSync(file, `${header}\n${record}`);

		appendSessionLine(file, '{"type":"message","id":"2"}\n');

		const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
		expect(lines).toEqual([header, record, '{"type":"message","id":"2"}']);
	});

	it("appends after another writer without hiding its data", () => {
		const file = join(tempDir, "stale.jsonl");
		const header =
			'{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z"}';
		writeFileSync(file, `${header}\n`);
		const expected = statSync(file).size;

		appendFileSync(file, '{"type":"message","id":"external"}\n');
		const appended = appendSessionLine(
			file,
			'{"type":"message","id":"1"}\n',
			expected,
		);

		expect(appended.changed).toBe(true);
		expect(appended.size).toBe(statSync(file).size);
		const content = readFileSync(file, "utf8");
		expect(content).toContain('"id":"external"');
		expect(content).toContain('"id":"1"');
	});

	it("does not modify an unterminated non-session file", () => {
		const file = join(tempDir, "invalid.jsonl");
		const content = '{"type":"message","id":"1"}';
		writeFileSync(file, content);

		expect(loadEntriesFromFile(file)).toEqual([]);
		expect(readFileSync(file, "utf8")).toBe(content);
	});

	it.each([
		["leading blank lines", "\n  \n", "leading-blank"],
		[
			"leading malformed lines",
			"not json\n{broken json\n",
			"leading-malformed",
		],
		["a multi-buffer header", "", "a".repeat(8192)],
	])("reads cwd from a session with %s", (_description, prefix, sessionId) => {
		const file = join(tempDir, "header.jsonl");
		const storedCwd = join(tempDir, "stored-project");
		writeSessionHeader(file, storedCwd, sessionId, prefix);

		const sessionManager = SessionStore.open(file, tempDir);
		expect(sessionManager.getSessionId()).toBe(sessionId);
		expect(sessionManager.getCwd()).toBe(storedCwd);
	});

	it("opens compatible sessions beyond the discovery scan limit", () => {
		const storedCwd = join(tempDir, "stored-project");
		const overrideCwd = join(tempDir, "override-project");
		const cases = [
			{
				name: "large-header",
				id: "a".repeat(HEADER_SCAN_LIMIT_BYTES + 1),
				prefix: "",
			},
			{
				name: "large-prefix",
				id: "large-prefix",
				prefix: `${"x".repeat(HEADER_SCAN_LIMIT_BYTES + 1)}\n`,
			},
		];

		for (const { name, id, prefix } of cases) {
			const file = join(tempDir, `${name}.jsonl`);
			writeSessionHeader(file, storedCwd, id, prefix);
			for (const cwdOverride of [undefined, overrideCwd]) {
				const sessionManager = SessionStore.open(
					file,
					tempDir,
					cwdOverride,
				);
				expect(sessionManager.getSessionId()).toBe(id);
				expect(sessionManager.getCwd()).toBe(cwdOverride ?? storedCwd);
			}
		}
	});

	it("opens session files larger than Node's max string length", () => {
		const file = join(tempDir, "large.jsonl");
		writeFileSync(
			file,
			'{"type":"session","version":3,"id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n',
		);

		const fd = openSync(file, "r+");
		try {
			const newline = Buffer.from("\n");
			const stride = 16 * 1024 * 1024;
			for (
				let offset = stride;
				offset <= bufferConstants.MAX_STRING_LENGTH + stride;
				offset += stride
			) {
				writeSync(fd, newline, 0, newline.length, offset);
			}
		} finally {
			closeSync(fd);
		}

		appendFileSync(
			file,
			'{"type":"message","id":"1","parentId":null,"timestamp":"2025-01-01T00:00:01Z","message":{"rol' +
				'e":"user","content":"hi","timestamp":1}}\n',
		);

		const sessionManager = SessionStore.open(file, tempDir);
		expect(sessionManager.getSessionId()).toBe("abc");
		expect(sessionManager.getEntries()).toHaveLength(1);
		expect(sessionManager.buildSessionContext().messages).toEqual([
			{ role: "user", content: "hi", timestamp: 1 },
		]);
	}, 180_000);
});

describe("findMostRecentSession", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `session-test-${Date.now()}`);
		mkdirSync(tempDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("returns null for empty directory", () => {
		expect(findMostRecentSession(tempDir)).toBeNull();
	});

	it("returns null for non-existent directory", () => {
		expect(findMostRecentSession(join(tempDir, "nonexistent"))).toBeNull();
	});

	it("ignores non-jsonl files", () => {
		writeFileSync(join(tempDir, "file.txt"), "hello");
		writeFileSync(join(tempDir, "file.json"), "{}");
		expect(findMostRecentSession(tempDir)).toBeNull();
	});

	it("ignores jsonl files without valid session header", () => {
		writeFileSync(join(tempDir, "invalid.jsonl"), '{"type":"message"}\n');
		expect(findMostRecentSession(tempDir)).toBeNull();
	});

	it("returns single valid session file", () => {
		const file = join(tempDir, "session.jsonl");
		writeFileSync(
			file,
			'{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n',
		);
		expect(findMostRecentSession(tempDir)).toBe(file);
	});

	it("returns most recently modified session", async () => {
		const file1 = join(tempDir, "older.jsonl");
		const file2 = join(tempDir, "newer.jsonl");

		writeFileSync(
			file1,
			'{"type":"session","id":"old","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n',
		);
		await new Promise((r) => setTimeout(r, 10));
		writeFileSync(
			file2,
			'{"type":"session","id":"new","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n',
		);

		expect(findMostRecentSession(tempDir)).toBe(file2);
	});

	it("skips invalid files and returns valid one", async () => {
		const invalid = join(tempDir, "invalid.jsonl");
		const valid = join(tempDir, "valid.jsonl");

		writeFileSync(invalid, '{"type":"not-session"}\n');
		await new Promise((r) => setTimeout(r, 10));
		writeFileSync(
			valid,
			'{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n',
		);

		expect(findMostRecentSession(tempDir)).toBe(valid);
	});

	it("skips oversized corrupt files and returns a valid session", () => {
		const invalid = join(tempDir, "oversized.jsonl");
		const valid = join(tempDir, "valid.jsonl");
		writeFileSync(invalid, "x".repeat(HEADER_SCAN_LIMIT_BYTES + 1));
		writeFileSync(
			valid,
			'{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n',
		);

		expect(findMostRecentSession(tempDir)).toBe(valid);
	});

	it("filters most recent session by cwd", async () => {
		const projectA = join(tempDir, "project-a");
		const projectB = join(tempDir, "project-b");
		const fileA = join(tempDir, "a.jsonl");
		const fileB = join(tempDir, "b.jsonl");

		writeFileSync(
			fileA,
			`${JSON.stringify({
				type: "session",
				id: "a",
				timestamp: "2025-01-01T00:00:00Z",
				cwd: projectA,
			})}\n`,
		);
		await new Promise((r) => setTimeout(r, 10));
		writeFileSync(
			fileB,
			`${JSON.stringify({
				type: "session",
				id: "b",
				timestamp: "2025-01-01T00:00:00Z",
				cwd: projectB,
			})}\n`,
		);

		expect(findMostRecentSession(tempDir, projectA)).toBe(fileA);
		expect(findMostRecentSession(tempDir, projectB)).toBe(fileB);
	});
});

describe("SessionStore custom flat session directory", () => {
	let tempDir: string;
	let projectA: string;
	let projectB: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `session-test-${Date.now()}`);
		projectA = join(tempDir, "project-a");
		projectB = join(tempDir, "project-b");
		mkdirSync(projectA, { recursive: true });
		mkdirSync(projectB, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	function createPersistedSession(cwd: string, label: string): string {
		const session = SessionStore.create(cwd, tempDir);
		session.appendMessage({
			role: "user",
			content: label,
			timestamp: Date.now(),
		});
		session.appendMessage({
			role: "assistant",
			content: [{ type: "text", text: `reply to ${label}` }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "test",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					total: 0,
				},
			},
			stopReason: "stop",
			timestamp: Date.now(),
		});
		const sessionFile = session.getSessionFile();
		if (!sessionFile) {
			throw new Error("Expected persisted session file");
		}
		return sessionFile;
	}

	it(
		"scopes current-folder APIs by cwd " + "while listing all flat sessions",
		async () => {
			const sessionA = createPersistedSession(projectA, "from A");
			await new Promise((r) => setTimeout(r, 10));
			const sessionB = createPersistedSession(projectB, "from B");

			const currentA = await SessionStore.list(projectA, tempDir);
			expect(currentA.map((session) => session.path)).toEqual([sessionA]);

			const all = await SessionStore.listAll(tempDir);
			expect(new Set(all.map((session) => session.path))).toEqual(
				new Set([sessionA, sessionB]),
			);

			const continuedA = SessionStore.continueRecent(projectA, tempDir);
			expect(continuedA.getSessionFile()).toBe(sessionA);
		},
	);

	it("rejects a cancelled session listing", async () => {
		createPersistedSession(projectA, "from A");
		createPersistedSession(projectB, "from B");
		const controller = new AbortController();
		const listing = SessionStore.listAll(
			tempDir,
			(_loaded, _total, partialSessions) => {
				if (partialSessions) controller.abort();
			},
			controller.signal,
		);

		await expect(listing).rejects.toMatchObject({ name: "AbortError" });
		await expect(
			SessionStore.listAll(undefined, controller.signal),
		).rejects.toMatchObject({
			name: "AbortError",
		});
	});
});

describe("SessionStore.setSessionFile with corrupted files", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `session-test-${Date.now()}`);
		mkdirSync(tempDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("truncates and rewrites empty file with valid header", () => {
		const emptyFile = join(tempDir, "empty.jsonl");
		writeFileSync(emptyFile, "");

		const sm = SessionStore.open(emptyFile, tempDir);

		expect(sm.getSessionId()).toBeTruthy();
		expect(sm.getHeader()).toBeTruthy();
		expect(sm.getHeader()?.type).toBe("session");

		const content = readFileSync(emptyFile, "utf-8");
		const lines = content.trim().split("\n").filter(Boolean);
		expect(lines.length).toBe(1);
		const header = JSON.parse(lines[0]);
		expect(header.type).toBe("session");
		expect(header.id).toBe(sm.getSessionId());
	});

	it("throws and preserves non-empty file without valid header", () => {
		const noHeaderFile = join(tempDir, "no-header.jsonl");
		const originalContent =
			'{"type":"message","id":"abc","parentId":"orphaned","timestamp":"2025-01-01T00:00:00Z","messag' +
			'e":{"role":"assistant","content":"test"}}\n';
		writeFileSync(noHeaderFile, originalContent);

		expect(() => SessionStore.open(noHeaderFile, tempDir)).toThrow(
			`Invalid session file: ${noHeaderFile}`,
		);
		expect(readFileSync(noHeaderFile, "utf-8")).toBe(originalContent);
	});

	it("throws and preserves non-session JSONL files", () => {
		const nonSessionFile = join(tempDir, "not-a-session.log");
		const originalContent = '{"type":"event","data":"not a session"}\n';
		writeFileSync(nonSessionFile, originalContent);

		expect(() => SessionStore.open(nonSessionFile, tempDir)).toThrow(
			`Invalid session file: ${nonSessionFile}`,
		);
		expect(readFileSync(nonSessionFile, "utf-8")).toBe(originalContent);
	});

	it(
		"preserves explicit session file path when recovering from corrupted " +
			"file",
		() => {
			const explicitPath = join(tempDir, "my-session.jsonl");
			writeFileSync(explicitPath, "");

			const sm = SessionStore.open(explicitPath, tempDir);

			expect(sm.getSessionFile()).toBe(explicitPath);
		},
	);

	it("subsequent loads of initialized empty file work correctly", () => {
		const emptyFile = join(tempDir, "empty.jsonl");
		writeFileSync(emptyFile, "");

		const sm1 = SessionStore.open(emptyFile, tempDir);
		const sessionId = sm1.getSessionId();

		const sm2 = SessionStore.open(emptyFile, tempDir);
		expect(sm2.getSessionId()).toBe(sessionId);
		expect(sm2.getHeader()?.type).toBe("session");
	});
});

describe("SessionStore session file creation", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "gama-session-persist-"));
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("does not create a file for a session with only setup entries", () => {
		const session = SessionStore.create(tempDir, tempDir);
		session.appendModelChange("anthropic", "claude-sonnet-4-5");
		session.appendThinkingLevelChange("off");

		expect(existsSync(session.getSessionFile()!)).toBe(false);
	});

	it("creates the file when the first user message is appended", () => {
		const session = SessionStore.create(tempDir, tempDir);
		session.appendModelChange("anthropic", "claude-sonnet-4-5");
		session.appendMessage(userMsg("first question"));

		const file = session.getSessionFile()!;
		expect(readSessionFileRoles(file)).toEqual([
			"session",
			"model_change",
			"user",
		]);
		expect(
			SessionStore.open(file, tempDir).buildSessionContext().messages,
		).toHaveLength(1);
	});

	it("refuses a stale atomic rewrite and preserves newer data", () => {
		const file = join(tempDir, "rewrite.jsonl");
		const header = '{"type":"session","id":"abc"}\n';
		writeFileSync(file, header);
		const expected = statSync(file).size;
		appendFileSync(file, '{"type":"message","id":"newer"}\n');

		expect(() =>
			writeSessionFileAtomically(file, [header], expected),
		).toThrow("Session changed by another process");
		expect(readFileSync(file, "utf8")).toContain('"id":"newer"');
	});

	it("persists both messages when two stores append to one file", () => {
		const first = SessionStore.create(tempDir, tempDir);
		first.appendMessage(userMsg("from first"));
		const file = first.getSessionFile()!;

		const second = SessionStore.open(file, tempDir);
		second.appendMessage(userMsg("from second"));
		first.appendMessage(userMsg("from stale first"));

		const reopened = SessionStore.open(file, tempDir);
		const userTexts = reopened
			.getEntries()
			.flatMap((entry) =>
				entry.type === "message" && entry.message.role === "user"
					? [
							typeof entry.message.content === "string"
								? entry.message.content
								: "",
						]
					: [],
			);

		expect(userTexts).toEqual([
			"from first",
			"from second",
			"from stale first",
		]);
	});

	it(
		"appends later entries to the file " + "without rewriting earlier ones",
		() => {
			const session = SessionStore.create(tempDir, tempDir);
			session.appendMessage(userMsg("first question"));
			session.appendCustomEntry("preset-state", { name: "plan" });
			session.appendMessage(assistantMsg("first answer"));

			expect(readSessionFileRoles(session.getSessionFile()!)).toEqual([
				"session",
				"user",
				"custom",
				"assistant",
			]);
		},
	);
});

describe("SessionStore persistence failures", () => {
	it(
		"throws and stops claiming persistence when the header cannot be " +
			"written",
		() => {
			const tempDir = join(tmpdir(), `session-persist-${Date.now()}`);
			mkdirSync(tempDir, { recursive: true });
			const session = SessionStore.create(tempDir, tempDir);
			rmSync(tempDir, { recursive: true, force: true });

			expect(() => session.persistHeader()).toThrow();
			expect(session.isPersisted()).toBe(false);
		},
	);
});
