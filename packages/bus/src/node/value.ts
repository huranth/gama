// VALUE -----------------------------------------------------------------------

import { isAbsolute, relative, sep } from "node:path";

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// outside path

export function isOutside(
	parent: string,
	child: string,
	allowEqual = false,
): boolean {
	const path = relative(parent, child);
	if (path === "") return !allowEqual;
	return path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
}

// missing path

export function isMissingPath(error: unknown): boolean {
	return isRecord(error) && error.code === "ENOENT";
}
