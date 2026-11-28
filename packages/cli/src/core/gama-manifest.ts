// GAMA MANIFEST ---------------------------------------------------------------

import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { MANIFEST_KEY } from "../config.ts";
import { isRecord } from "../utils/json.ts";
import { isPathWithin } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";

// gama manifest

export interface GamaManifest {
	extensions?: string[];
	skills?: string[];
	prompts?: string[];
	themes?: string[];
}

const RESOURCE_FIELDS = ["extensions", "skills", "prompts", "themes"] as const;

const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;

const ENTRY_FILES = ["index.ts", "index.js"];

// manifest entry

function isSafeManifestEntry(entry: string): boolean {
	const candidate = entry.replace(/^[!+-]/, "").replace(/\\/g, "/");
	if (!candidate || candidate.includes("\0")) return false;
	if (candidate.startsWith("/") || /^[a-zA-Z]:/.test(candidate)) return false;
	return !candidate.split("/").some((segment) => segment === "..");
}

// gama manifest

export function readGamaManifest(packageJsonPath: string): GamaManifest | null {
	try {
		if (statSync(packageJsonPath).size > MAX_MANIFEST_BYTES) return null;
		const pkg: unknown = JSON.parse(
			stripBom(readFileSync(packageJsonPath, "utf-8")),
		);
		const manifestSource = isRecord(pkg) ? pkg[MANIFEST_KEY] : undefined;
		if (!isRecord(manifestSource)) {
			return null;
		}

		const manifest: GamaManifest = {};
		for (const field of RESOURCE_FIELDS) {
			const entries = manifestSource[field];
			if (
				Array.isArray(entries) &&
				entries.every((entry) => typeof entry === "string")
			) {
				const safeEntries = entries.filter(isSafeManifestEntry);
				if (safeEntries.length > 0) manifest[field] = safeEntries;
			}
		}
		return manifest;
	} catch {
		return null;
	}
}

// extension entries

export function resolveExtensionEntries(dir: string): string[] | null {
	const packageJsonPath = join(dir, "package.json");
	if (existsSync(packageJsonPath)) {
		const manifest = readGamaManifest(packageJsonPath);
		if (manifest?.extensions?.length) {
			const entries: string[] = [];
			for (const extPath of manifest.extensions) {
				const resolvedExtPath = resolve(dir, extPath);
				if (
					isPathWithin(resolvedExtPath, dir, { realpath: true }) &&
					existsSync(resolvedExtPath)
				) {
					entries.push(resolvedExtPath);
				}
			}
			if (entries.length > 0) return entries;
		}
	}

	for (const name of ENTRY_FILES) {
		const entryPath = join(dir, name);
		if (
			isPathWithin(entryPath, dir, { realpath: true }) &&
			existsSync(entryPath)
		) {
			return [entryPath];
		}
	}

	return null;
}
