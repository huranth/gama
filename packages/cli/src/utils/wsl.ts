// WSL -------------------------------------------------------------------------

import { readFileSync } from "node:fs";

// CONSTANTS -------------------------------------------------------------------

const PROC_VERSION_PATH = "/proc/version";

// is wsl

export function isWSL(env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.WSL_DISTRO_NAME || env.WSLENV) {
		return true;
	}

	try {
		const release = readFileSync(PROC_VERSION_PATH, "utf-8");
		return /microsoft|wsl/i.test(release);
	} catch {
		return false;
	}
}
