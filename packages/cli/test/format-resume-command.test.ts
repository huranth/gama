// FORMAT RESUME ---------------------------------------------------------------

import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { APP_NAME } from "../src/config.ts";
import type { SessionStore } from "../src/core/sessions.ts";
import { formatResumeCommand } from "../src/term/app.ts";
import { quoteCommandArgument } from "../src/term/shutdown.ts";
import { createTempFile, setStdoutIsTTY } from "./test-helpers.ts";

// CONSTANTS -------------------------------------------------------------------

const tempDirs: string[] = [];
const originalStdoutIsTTY = Object.getOwnPropertyDescriptor(
	process.stdout,
	"isTTY",
);

afterEach(() => {
	if (originalStdoutIsTTY) {
		Object.defineProperty(process.stdout, "isTTY", originalStdoutIsTTY);
	} else {
		Reflect.deleteProperty(process.stdout, "isTTY");
	}

	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

// stdout tty

// temp file

function createSessionFile(): string {
	const { file, dir } = createTempFile("gama-format-resume-command-");
	tempDirs.push(dir);
	return file;
}

// session manager

function createSessionManager(options: {
	persisted?: boolean;
	sessionFile?: string;
	sessionId?: string;
	sessionDir?: string;
	usesDefaultSessionDir?: boolean;
}): SessionStore {
	return {
		isPersisted: () => options.persisted ?? true,
		getSessionFile: () => options.sessionFile,
		getSessionId: () =>
			options.sessionId ?? "0197f6e4-4cf9-7f44-a2d8-f8f7f49ee9d3",
		getSessionDir: () => options.sessionDir ?? "/tmp/gama-sessions",
		usesDefaultSessionDir: () => options.usesDefaultSessionDir ?? true,
	} as unknown as SessionStore;
}

describe("formatResumeCommand", () => {
	it("returns a session resume command for default session dirs", () => {
		setStdoutIsTTY(true);
		const sessionFile = createSessionFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
		});

		expect(formatResumeCommand(sessionManager, "posix")).toBe(
			`${APP_NAME} --session test-session`,
		);
	});

	it(
		"includes unquoted safe session " + "dirs for non-default session dirs",
		() => {
			setStdoutIsTTY(true);
			const sessionFile = createSessionFile();
			const sessionManager = createSessionManager({
				sessionFile,
				sessionId: "test-session",
				sessionDir: "/tmp/custom-gama-sessions",
				usesDefaultSessionDir: false,
			});

			expect(formatResumeCommand(sessionManager, "posix")).toBe(
				`${APP_NAME} --session-dir /tmp/custom-gama-sessions --session ` +
					`test-session`,
			);
		},
	);

	it("quotes session dirs containing spaces", () => {
		setStdoutIsTTY(true);
		const sessionFile = createSessionFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
			sessionDir: "/tmp/custom gama sessions",
			usesDefaultSessionDir: false,
		});

		expect(formatResumeCommand(sessionManager, "posix")).toBe(
			`${APP_NAME} --session-dir '/tmp/custom gama sessions' --session ` +
				`test-session`,
		);
	});

	it("quotes session dirs containing single quotes", () => {
		setStdoutIsTTY(true);
		const sessionFile = createSessionFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
			sessionDir: "/tmp/custom gama's sessions",
			usesDefaultSessionDir: false,
		});

		expect(formatResumeCommand(sessionManager, "posix")).toBe(
			`${APP_NAME} --session-dir '/tmp/custom gama'\\''s sessions' ` +
				`--session test-session`,
		);
	});

	it("quotes session dirs for cmd.exe", () => {
		setStdoutIsTTY(true);
		const sessionFile = createSessionFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
			sessionDir: 'C:\\custom "gama" sessions',
			usesDefaultSessionDir: false,
		});

		expect(formatResumeCommand(sessionManager, "cmd")).toBe(
			`${APP_NAME} --session-dir "C:\\custom ""gama"" sessions" --session ` +
				`test-session`,
		);
	});

	it("quotes session dirs for PowerShell", () => {
		setStdoutIsTTY(true);
		const sessionFile = createSessionFile();
		const sessionManager = createSessionManager({
			sessionFile,
			sessionId: "test-session",
			sessionDir: "C:\\custom 'gama' sessions",
			usesDefaultSessionDir: false,
		});

		expect(formatResumeCommand(sessionManager, "powershell")).toBe(
			`${APP_NAME} --session-dir 'C:\\custom ''gama'' sessions' --session ` +
				`test-session`,
		);
	});

	it("returns undefined when stdout is not a TTY", () => {
		setStdoutIsTTY(false);
		const sessionFile = createSessionFile();
		const sessionManager = createSessionManager({ sessionFile });

		expect(formatResumeCommand(sessionManager)).toBeUndefined();
	});

	it("returns undefined for in-memory sessions", () => {
		setStdoutIsTTY(true);
		const sessionFile = createSessionFile();
		const sessionManager = createSessionManager({
			persisted: false,
			sessionFile,
		});

		expect(formatResumeCommand(sessionManager)).toBeUndefined();
	});

	it("returns undefined when the session file is missing", () => {
		setStdoutIsTTY(true);
		const sessionManager = createSessionManager({
			sessionFile: "/tmp/gama-missing-session.jsonl",
		});

		expect(formatResumeCommand(sessionManager)).toBeUndefined();
	});

	it("returns undefined when the session file is not set", () => {
		setStdoutIsTTY(true);
		const sessionManager = createSessionManager({ sessionFile: undefined });

		expect(formatResumeCommand(sessionManager)).toBeUndefined();
	});
});

describe("quoteCommandArgument", () => {
	it("leaves safe values unquoted", () => {
		expect(quoteCommandArgument("plain/path-1", "posix")).toBe(
			"plain/path-1",
		);
	});

	it("uses POSIX single quotes", () => {
		expect(quoteCommandArgument("/tmp/gama's files", "posix")).toBe(
			`'/tmp/gama'\\''s files'`,
		);
	});

	it("uses cmd double quotes", () => {
		expect(quoteCommandArgument('C:\\gama "files"', "cmd")).toBe(
			`"C:\\gama ""files"""`,
		);
	});

	it("uses PowerShell single quotes", () => {
		expect(quoteCommandArgument("C:\\gama 'files'", "powershell")).toBe(
			`'C:\\gama ''files'''`,
		);
	});
});
