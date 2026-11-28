// STORE HELPERS ---------------------------------------------------------------

import { mkdtempSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// temp dir

const TEMP_PREFIX = "gama-durable";

export function makeTempDir(label: string): string {
	return mkdtempSync(join(tmpdir(), `${TEMP_PREFIX}-${label}-`));
}

// temp dirs

export function createTempDirs() {
	const directories = new Set<string>();

	async function sqlitePath(label: string): Promise<string> {
		const prefix = `gama-durable-${label}-`;
		const directory = await mkdtemp(join(tmpdir(), prefix));
		directories.add(directory);
		return join(directory, "session.sqlite");
	}

	async function cleanup(): Promise<void> {
		for (const directory of directories) {
			await rm(directory, { recursive: true, force: true });
		}
		directories.clear();
	}

	return { sqlitePath, cleanup };
}
