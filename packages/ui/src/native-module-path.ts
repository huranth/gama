// NATIVE MODULE ---------------------------------------------------------------

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// candidate options

export interface NativeModuleCandidateOptions {
	moduleUrl?: string;
	execPath?: string;
	resolvePackage?: (specifier: string) => string;
}

const moduleRequire = createRequire(import.meta.url);

const TUI_PACKAGE_NAME = "@huranth/gama-tui";

// module candidates

export function getNativeModuleCandidates(
	nativePath: string,
	options: NativeModuleCandidateOptions = {},
): string[] {
	const moduleDir = dirname(
		fileURLToPath(options.moduleUrl ?? import.meta.url),
	);
	const candidates: string[] = [];

	try {
		const packageEntry = (options.resolvePackage ?? moduleRequire.resolve)(
			TUI_PACKAGE_NAME,
		);
		candidates.push(join(dirname(packageEntry), "..", nativePath));
	} catch {
		// best effort
	}

	candidates.push(
		join(moduleDir, "..", nativePath),
		join(moduleDir, nativePath),
		join(dirname(options.execPath ?? process.execPath), nativePath),
	);
	return Array.from(new Set(candidates));
}
