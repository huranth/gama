// FILE READ -------------------------------------------------------------------

import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";

// file tracker

export interface FileReadTracker {
	markRead(path: string, options?: { complete?: boolean }): void;
	markWritten(path: string): void;
	hasRead(path: string): boolean;
	assertRead(
		path: string,
		options?: { complete?: boolean; message?: string },
	): void;
	assertUnchanged(path: string): void;
}

// MESSAGES --------------------------------------------------------------------

export const READ_BEFORE_CHANGE_MESSAGE =
	"Read before writing. Read this file first, then retry";

export const READ_BEFORE_EDIT_MESSAGE =
	"Read before editing. Read this file first, then retry";

export const FILE_CHANGED_SINCE_READ_MESSAGE =
	"This file changed on disk since you last read it, read it again and retry";

// file version

type FileVersion = { size: number; mtimeMs: number };

// canonical key

function canonicalKey(filePath: string): string {
	let canonical = filePath;

	try {
		canonical = realpathSync.native(filePath);
	} catch {
		// best effort
	}

	const resolved = resolve(canonical);

	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

// current version

function currentVersion(filePath: string): FileVersion | undefined {
	try {
		const stats = statSync(filePath);

		return { size: stats.size, mtimeMs: stats.mtimeMs };
	} catch {
		// no file
		return undefined;
	}
}

// same version

function isSameVersion(left: FileVersion, right: FileVersion): boolean {
	return left.size === right.size && left.mtimeMs === right.mtimeMs;
}

// file tracker

export function createFileReadTracker(): FileReadTracker {
	const known = new Set<string>();
	const complete = new Set<string>();
	const observedVersions = new Map<string, FileVersion>();

	function markKnown(filePath: string, isComplete: boolean): void {
		const key = canonicalKey(filePath);

		known.add(key);
		if (isComplete) complete.add(key);
		else complete.delete(key);

		const version = currentVersion(key);
		if (version === undefined) return;

		observedVersions.set(key, version);
	}

	return {
		markRead(filePath, options) {
			markKnown(filePath, options?.complete !== false);
		},

		markWritten(filePath) {
			markKnown(filePath, true);
		},

		hasRead(filePath) {
			return known.has(canonicalKey(filePath));
		},

		assertRead(filePath, options) {
			const key = canonicalKey(filePath);
			if (options?.complete === false ? known.has(key) : complete.has(key))
				return;

			throw new Error(options?.message ?? READ_BEFORE_CHANGE_MESSAGE);
		},

		assertUnchanged(filePath) {
			const key = canonicalKey(filePath);
			const observed = observedVersions.get(key);
			if (observed === undefined) return;

			const version = currentVersion(key);

			if (version === undefined) {
				throw new Error(
					`Could not find ${key}, it was deleted since you read it`,
				);
			}

			if (isSameVersion(version, observed)) return;

			throw new Error(`${FILE_CHANGED_SINCE_READ_MESSAGE} in ${key}`);
		},
	};
}
