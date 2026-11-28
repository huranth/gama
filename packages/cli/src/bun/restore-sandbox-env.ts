// RESTORE SANDBOX -------------------------------------------------------------

import { readFileSync } from "node:fs";

// CONSTANTS -------------------------------------------------------------------

const ENVIRON_PATH = "/proc/self/environ";

// sandbox env

export function restoreSandboxEnv(): void {
	if (!process.versions?.bun) return;

	if (Object.keys(process.env).length > 0) return;

	try {
		const data = readFileSync(ENVIRON_PATH, "utf-8");

		for (const entry of data.split("\0")) {
			const separator = entry.indexOf("=");
			if (separator > 0) {
				process.env[entry.slice(0, separator)] = entry.slice(separator + 1);
			}
		}
	} catch {
		// best effort
	}
}
