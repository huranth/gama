// CONTEXT ---------------------------------------------------------------------

import type { AuthContext } from "./types.ts";

// fs module

interface NodeFsModule {
	stat(path: string): Promise<{ isFile(): boolean }>;
}

// os module

interface NodeOsModule {
	homedir(): string;
}

const importNodeModule = (specifier: string): Promise<unknown> =>
	import(specifier);

// is home

function isHome(path: string): boolean {
	return path === "~" || path.startsWith("~/") || path.startsWith("~\\");
}

// process env

function getProcessEnv(): Record<string, string | undefined> | undefined {
	const globalProcess = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process;

	return globalProcess?.env;
}

// resolve home

async function resolveHome(path: string): Promise<string> {
	if (!isHome(path)) return path;

	const os = (await importNodeModule("node:os")) as NodeOsModule;

	return os.homedir() + path.slice(1);
}

// auth context

export function defaultProviderAuthContext(): AuthContext {
	return {
		async env(name: string): Promise<string | undefined> {
			const value = getProcessEnv()?.[name];
			const trimmed = typeof value === "string" ? value.trim() : "";

			return trimmed.length > 0 ? trimmed : undefined;
		},

		async fileExists(path: string): Promise<boolean> {
			try {
				const fs = (await importNodeModule(
					"node:fs/promises",
				)) as NodeFsModule;
				const resolved = await resolveHome(path);

				const stats = await fs.stat(resolved);

				return stats.isFile();
			} catch {
				// missing file
				return false;
			}
		},
	};
}
