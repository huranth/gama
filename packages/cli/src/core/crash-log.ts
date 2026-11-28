// CRASH LOG -------------------------------------------------------------------

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, VERSION } from "../config.ts";
import { writeFileAtomicSync } from "../utils/atomic-write.ts";
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from "../utils/mode.ts";
import type { Extension } from "./ext/types.ts";
import { isSyntheticPath } from "./origin.ts";

// CONSTANTS -------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

const MAX_CRASH_RECORDS = 5;

const MAX_AGE_MS = 7 * DAY_MS;

const CRASH_DIR_MODE = PRIVATE_DIR_MODE;

const CRASH_FILE_MODE = PRIVATE_FILE_MODE;

// LOG -------------------------------------------------------------------------

export interface CrashRecord {
	timestamp: string;
	version: string;
	kind: "uncaught_exception" | "fatal_error";
	message: string;
	stack: string | null;
	sessionFile: string | null;
	cwd: string;
	notified?: boolean;
}

// stack metadata

type ExtensionStackMetadata = Pick<
	Extension,
	"path" | "resolvedPath" | "sourceInfo"
>;

// log path

function crashLogPath(agentDir = getAgentDir()): string {
	return join(agentDir, "crashes.json");
}

// crash log

function writeCrashLog(records: readonly CrashRecord[], path: string): void {
	mkdirSync(dirname(path), { recursive: true, mode: CRASH_DIR_MODE });
	writeFileAtomicSync(
		path,
		`${JSON.stringify(records, null, 2)}\n`,
		CRASH_FILE_MODE,
	);
}

// stack path

function normalizeStackPath(value: string): string {
	return value.replace(/\\/g, "/").replace(/\/+$/u, "");
}

// crash record

function isCrashRecord(record: unknown): record is CrashRecord {
	if (typeof record !== "object" || record === null) return false;

	const candidate = record as CrashRecord;
	return (
		typeof candidate.timestamp === "string" &&
		typeof candidate.message === "string"
	);
}

// crash log

export function clearCrashLog(path = crashLogPath()): void {
	try {
		rmSync(path, { force: true });
	} catch {
		// cleanup
	}
}

// crash log

export function readCrashLog(path = crashLogPath()): CrashRecord[] {
	try {
		const records: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (!Array.isArray(records)) return [];

		return records.filter(isCrashRecord);
	} catch {
		// no log
		return [];
	}
}

// HELPERS ---------------------------------------------------------------------

export function recordCrash(
	crash: {
		kind: CrashRecord["kind"];
		error: unknown;
		sessionFile?: string;
		cwd: string;
	},
	path = crashLogPath(),
): CrashRecord | undefined {
	try {
		const { error } = crash;
		const record: CrashRecord = {
			timestamp: new Date().toISOString(),
			version: VERSION,
			kind: crash.kind,
			message:
				error instanceof Error
					? error.message || error.name
					: String(error),
			stack: error instanceof Error && error.stack ? error.stack : null,
			sessionFile: crash.sessionFile ?? null,
			cwd: crash.cwd,
		};
		writeCrashLog(
			[...readCrashLog(path), record].slice(-MAX_CRASH_RECORDS),
			path,
		);
		return record;
	} catch {
		// best effort
		return undefined;
	}
}

// NOTIFICATION ----------------------------------------------------------------

export function takeUnnotifiedCrash(
	path = crashLogPath(),
	now = Date.now(),
): CrashRecord | undefined {
	const records = readCrashLog(path);
	const crash = [...records]
		.reverse()
		.find(
			(record) =>
				!record.notified &&
				now - Date.parse(record.timestamp) <= MAX_AGE_MS,
		);
	if (!crash) return undefined;

	try {
		const marked = records.map((record) =>
			record === crash ? { ...record, notified: true } : record,
		);
		writeCrashLog(marked, path);
	} catch {
		// best effort
	}

	return crash;
}

// contains path

function stackContainsPath(
	stack: string,
	targetPath: string,
	includeDescendants: boolean,
): boolean {
	const target = normalizeStackPath(targetPath);
	if (!target || isSyntheticPath(target)) return false;
	const caseInsensitive = /^[a-z]:\//iu.test(target);
	const haystack = caseInsensitive ? stack.toLowerCase() : stack;
	const needle = caseInsensitive ? target.toLowerCase() : target;
	if (includeDescendants) return haystack.includes(`${needle}/`);

	let index = haystack.indexOf(needle);
	while (index !== -1) {
		const next = haystack[index + needle.length];
		if (
			next === undefined ||
			next === ":" ||
			next === ")" ||
			/\s/u.test(next)
		)
			return true;
		index = haystack.indexOf(needle, index + needle.length);
	}
	return false;
}

// MATH ------------------------------------------------------------------------

function normalizeStack(stack: string): string {
	return stack
		.split("\n")
		.slice(1)
		.filter((line) => /^\s+at\s/u.test(line))
		.map((line) => {
			try {
				return decodeURI(line);
			} catch {
				// bad uri
				return line;
			}
		})
		.join("\n")
		.replace(/\\/g, "/");
}

// file package

function isSingleFilePackage(extension: ExtensionStackMetadata): boolean {
	if (extension.sourceInfo.origin !== "package") return false;
	if (/^(?:npm:|git:|https?:\/\/|ssh:\/\/)/u.test(extension.sourceInfo.source))
		return false;

	return /\.[cm]?[jt]s$/u.test(extension.sourceInfo.source);
}

// package root

function getPackageRoot(extension: ExtensionStackMetadata): string | undefined {
	if (extension.sourceInfo.origin !== "package") return undefined;
	if (isSingleFilePackage(extension)) return undefined;

	return extension.sourceInfo.baseDir;
}

// matches extension

function matchesExtension(
	stack: string,
	extension: ExtensionStackMetadata,
): boolean {
	const resolvedPath = normalizeStackPath(extension.resolvedPath);
	const packageRoot = getPackageRoot(extension);
	if (packageRoot) return stackContainsPath(stack, packageRoot, true);

	const slashIndex = resolvedPath.lastIndexOf("/");
	const isDirectoryEntry = /\/index\.[cm]?[jt]s$/u.test(resolvedPath);
	if (isDirectoryEntry && slashIndex !== -1) {
		return stackContainsPath(stack, resolvedPath.slice(0, slashIndex), true);
	}

	return stackContainsPath(stack, resolvedPath, false);
}

// extension label

function extensionLabel(extension: ExtensionStackMetadata): string {
	if (extension.sourceInfo.origin !== "package") return extension.path;

	return extension.sourceInfo.source || extension.path;
}

// stack matches

export function findExtensionStackMatches(
	stack: string | undefined,
	extensions: readonly ExtensionStackMetadata[],
): string[] {
	if (!stack) return [];

	const normalizedStack = normalizeStack(stack);
	const matches: string[] = [];
	const seen = new Set<string>();

	for (const extension of extensions) {
		if (!matchesExtension(normalizedStack, extension)) continue;

		const label = extensionLabel(extension);
		if (seen.has(label)) continue;

		seen.add(label);
		matches.push(label);
	}

	return matches;
}
