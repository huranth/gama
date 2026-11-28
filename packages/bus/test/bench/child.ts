// CHILD -----------------------------------------------------------------------

import { spawnSync } from "node:child_process";

// CONSTANTS -------------------------------------------------------------------

const timeoutMs = 300_000;
const defaultMaxBuffer = 10 * 1024 * 1024;

// TYPES -----------------------------------------------------------------------

type Outcome<T> = { ok: true; result: T } | { ok: false; stderr: string };

// options

type Options = { maxBuffer?: number };

// RUN -------------------------------------------------------------------------

export function runWorker<T>(
	worker: string,
	root: string,
	nodeFlags: readonly string[],
	args: readonly string[],
	options: Options = {},
): Outcome<T> {
	const child = spawnSync(process.execPath, [...nodeFlags, worker, ...args], {
		cwd: root,
		encoding: "utf8",
		timeout: timeoutMs,
		maxBuffer: options.maxBuffer ?? defaultMaxBuffer,
	});

	if (child.status !== 0) return { ok: false, stderr: child.stderr };

	try {
		return { ok: true, result: JSON.parse(child.stdout) as T };
	} catch (error) {
		return {
			ok: false,
			stderr: `${child.stderr}\n${(error as Error).message}\n${child.stdout}`,
		};
	}
}
