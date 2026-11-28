// OPEN BROWSER ----------------------------------------------------------------

import { spawn } from "node:child_process";

const linuxCommand: [string, string[]] = ["xdg-open", []];

const openCommands: Record<string, [string, string[]]> = {
	darwin: ["open", []],
	win32: ["rundll32", ["url.dll,FileProtocolHandler"]],
	linux: linuxCommand,
};

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

// safe target

function isSafeTarget(target: string): boolean {
	try {
		return SAFE_PROTOCOLS.has(new URL(target).protocol);
	} catch {
		return false;
	}
}

// open browser

export function openBrowser(target: string): void {
	if (!isSafeTarget(target)) return;

	const [command, baseArgs] = openCommands[process.platform] ?? linuxCommand;

	spawn(command, [...baseArgs, target], { stdio: "ignore", detached: true })
		.on("error", () => {
			// ignore
		})
		.unref();
}
