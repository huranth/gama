#!/usr/bin/env node

// CHECK HARDCODES -------------------------------------------------------------

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";

// CONSTANTS -------------------------------------------------------------------

const skipDirectories = new Set([
	".agents",
	".coverage",
	".git",
	".freebuff",
	"coverage",
	"dist",
	"install-lock",
	"node_modules",
	"vendor",
]);

const textExtensions = new Set([
	".bat",
	".c",
	".cmd",
	".cjs",
	".css",
	".grit",
	".h",
	".html",
	".js",
	".json",
	".jsonl",
	".md",
	".mjs",
	".mts",
	".cts",
	".ps1",
	".sh",
	".toml",
	".ts",
	".tsx",
	".txt",
	".yaml",
	".yml",
]);

const textFilenames = new Set([
	".dockerignore",
	".gitattributes",
	".gitignore",
	".npmrc",
	"Dockerfile",
]);

// GUARDS ----------------------------------------------------------------------

function isTextFile(path) {
	return (
		textExtensions.has(extname(path)) || textFilenames.has(basename(path))
	);
}

const root = process.cwd();

const placeholderHome =
	/(?:\/home\/user\d*|\/Users\/(?:reporter|example)|\/mnt\/c\/Users\/example|[A-Za-z]:[\\/]Users[\\/]example)(?:[\\/"'`)\s]|$)/;

const pathGuard = /(?:startsWith|toContain)\(["']\/(?:Users|home)\/["']\)/;

// test path
function isTestPath(path) {
	return (
		/(?:^|\/)(?:test|tests|fixtures|examples)(?:\/|$)/.test(path) ||
		/\.test\.[cm]?[jt]sx?$/.test(path)
	);
}

// runtime source
// SCOPES ----------------------------------------------------------------------

function isRuntimeSource(path) {
	if (isTestPath(path)) return false;

	return (
		(path.startsWith("packages/") && path.includes("/src/")) ||
		path.startsWith("scripts/") ||
		path.startsWith("update/api/")
	);
}

// PATTERNS --------------------------------------------------------------------

const checks = [
	{
		name: "local home",
		pattern:
			/(?:^|[^A-Za-z0-9])(?:\/Users\/|\/home\/|\/root\/|[A-Za-z]:[\\/]Users[\\/])/,
		applies: () => true,
		allow: (line) =>
			placeholderHome.test(line) ||
			pathGuard.test(line) ||
			/\/root\/\.npm\b/.test(line),
	},
	{
		name: "brand repo",
		pattern: /huranth[\\/]gama(?![-.\w])/,
		applies: isRuntimeSource,
	},
	{
		name: "research bot",
		pattern: /GamaResearchBot/,
		applies: () => true,
	},
	{
		name: "npm registry",
		pattern: /registry\.npmjs\.org/,
		applies: isRuntimeSource,
		allow: (line) => /process\.env|DEFAULT_REGISTRY_URL/.test(line),
	},
	{
		name: "credential",
		pattern:
			/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}/,
		applies: () => true,
	},
];

const failures = [];

// CHECKS ----------------------------------------------------------------------

function checkFile(path) {
	const relativePath = relative(root, path).split("\\").join("/");
	if (relativePath === "scripts/check-hardcodes.mjs") return;

	const lines = readFileSync(path, "utf8").split(/\r?\n/);
	for (const check of checks) {
		if (!check.applies(relativePath)) continue;
		lines.forEach((line, index) => {
			if (check.allow?.(line)) return;
			if (check.pattern.test(line)) {
				failures.push(
					`${relativePath}:${index + 1}: ${check.name}: ${line.trim()}`,
				);
			}
		});
	}
}

// walk
function walk(directory) {
	for (const name of readdirSync(directory)) {
		if (skipDirectories.has(name)) continue;

		const path = join(directory, name);
		const stats = statSync(path);
		if (stats.isDirectory()) {
			walk(path);
			continue;
		}
		if (isTextFile(path)) checkFile(path);
	}
}

// MAIN ------------------------------------------------------------------------

for (const directory of ["packages", "scripts", "update"])
	walk(join(root, directory));
for (const name of readdirSync(root)) {
	const path = join(root, name);
	if (statSync(path).isFile() && isTextFile(path)) checkFile(path);
}

if (failures.length === 0) {
	console.log("Hardcode audit passed");
	process.exit(0);
}

console.error(`Hardcode audit failed (${failures.length}):`);
for (const failure of failures) console.error(`  ${failure}`);
process.exit(1);
