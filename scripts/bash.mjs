// BASH ------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { join } from "node:path";

// resolve bash
export function resolveBash() {
	if (process.platform !== "win32") return process.env.BASH || "bash";

	const candidates = [
		process.env.BASH,
		process.env.ProgramFiles &&
			join(process.env.ProgramFiles, "Git", "bin", "bash.exe"),
		process.env["ProgramFiles(x86)"] &&
			join(process.env["ProgramFiles(x86)"], "Git", "bin", "bash.exe"),
		process.env.SystemDrive &&
			join(process.env.SystemDrive, "msys64", "usr", "bin", "bash.exe"),
	];

	return (
		candidates.find((candidate) => candidate && existsSync(candidate)) ??
		"bash"
	);
}

// bash path
export function toBashPath(path) {
	return process.platform === "win32" ? path.replaceAll("\\", "/") : path;
}
