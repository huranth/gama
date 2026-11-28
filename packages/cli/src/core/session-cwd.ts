// SESSION CWD -----------------------------------------------------------------

import { statSync } from "node:fs";

// ISSUE -----------------------------------------------------------------------

export interface SessionCwdIssue {
	sessionFile?: string;
	sessionCwd: string;
	fallbackCwd: string;
}

// cwd source

interface SessionCwdSource {
	getCwd(): string;
	getSessionFile(): string | undefined;
}

// cwd prompt

export function formatMissingSessionCwdPrompt(issue: SessionCwdIssue): string {
	return (
		`cwd from session file does not exist\n${issue.sessionCwd}\n\n` +
		`continue in current cwd\n${issue.fallbackCwd}`
	);
}

// cwd error

export function formatMissingSessionCwdError(issue: SessionCwdIssue): string {
	const sessionFile = issue.sessionFile
		? `\nSession file: ${issue.sessionFile}`
		: "";

	return (
		`Stored session working directory does not exist: ` +
		`${issue.sessionCwd}${sessionFile}\n` +
		`Current working directory: ${issue.fallbackCwd}`
	);
}

// cwd issue

export function getMissingSessionCwdIssue(
	sessionManager: SessionCwdSource,
	fallbackCwd: string,
): SessionCwdIssue | undefined {
	const sessionFile = sessionManager.getSessionFile();
	if (!sessionFile) {
		return undefined;
	}

	const sessionCwd = sessionManager.getCwd();
	if (!sessionCwd || isDirectory(sessionCwd)) {
		return undefined;
	}

	return {
		sessionFile,
		sessionCwd,
		fallbackCwd,
	};
}

// cwd exists

export function assertSessionCwdExists(
	sessionManager: SessionCwdSource,
	fallbackCwd: string,
): void {
	const issue = getMissingSessionCwdIssue(sessionManager, fallbackCwd);
	if (!issue) return;

	throw new MissingSessionCwdError(issue);
}

// cwd error

export class MissingSessionCwdError extends Error {
	readonly issue: SessionCwdIssue;

	constructor(issue: SessionCwdIssue) {
		super(formatMissingSessionCwdError(issue));
		this.name = "MissingSessionCwdError";
		this.issue = issue;
	}
}

const MISSING_PATH_CODES = new Set(["ENOENT", "ENOTDIR"]);

// is directory

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (MISSING_PATH_CODES.has(code ?? "")) return false;

		throw new Error(`Session dir unavailable: ${path}`, { cause: error });
	}
}
