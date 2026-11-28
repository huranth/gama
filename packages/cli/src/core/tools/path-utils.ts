// PATH UTILS ------------------------------------------------------------------

import { accessSync, constants, statSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import { normalizePath, resolvePath } from "../../utils/paths.ts";

const narrowSpace = "\u202F";

const curlyQuote = "\u2019";

// PATHS -----------------------------------------------------------------------

export function expandPath(filePath: string): string {
	return normalizePath(filePath, {
		normalizeUnicodeSpaces: true,
		stripAtPrefix: true,
	});
}

// cwd

export function resolveToCwd(filePath: string, cwd: string): string {
	return resolvePath(filePath, cwd, {
		normalizeUnicodeSpaces: true,
		stripAtPrefix: true,
	});
}

// path exists

export async function pathExists(filePath: string): Promise<boolean> {
	try {
		await access(filePath, constants.F_OK);
		return true;
	} catch {
		// no path
		return false;
	}
}

// file exists

function fileExists(filePath: string): boolean {
	try {
		accessSync(filePath, constants.F_OK);
		return statSync(filePath).isFile();
	} catch {
		// no file
		return false;
	}
}

// path file

async function pathIsFile(filePath: string): Promise<boolean> {
	try {
		await access(filePath, constants.F_OK);
		return (await stat(filePath)).isFile();
	} catch {
		// no file
		return false;
	}
}

// screenshot variant

function tryScreenshotVariant(filePath: string): string {
	return filePath.replace(/ (AM|PM)\./gi, `${narrowSpace}$1.`);
}

// nfd variant

function tryNfdVariant(filePath: string): string {
	return filePath.normalize("NFD");
}

// curly variant

function tryCurlyVariant(filePath: string): string {
	return filePath.replace(/'/g, curlyQuote);
}

// path variants

function pathVariants(base: string): string[] {
	const nfd = tryNfdVariant(base);
	const variants = [
		base,
		tryScreenshotVariant(base),
		nfd,
		tryCurlyVariant(base),
		tryCurlyVariant(nfd),
	];

	return [...new Set(variants)];
}

// path

export function resolveReadPath(filePath: string, cwd: string): string {
	const resolved = resolveToCwd(filePath, cwd);

	return pathVariants(resolved).find(fileExists) ?? resolved;
}

// path async

export async function resolveReadPathAsync(
	filePath: string,
	cwd: string,
): Promise<string> {
	const resolved = resolveToCwd(filePath, cwd);

	for (const variant of pathVariants(resolved)) {
		if (await pathIsFile(variant)) return variant;
	}

	return resolved;
}
