// RESOURCE SCAN ---------------------------------------------------------------

import {
	chmodSync,
	existsSync,
	globSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import ignore from "ignore";
import { minimatch } from "minimatch";
import { valid, validRange } from "semver";
import { BRAND } from "../config.ts";
import { PRIVATE_DIR_MODE } from "../utils/mode.ts";
import { isPathWithin, toPosixPath } from "../utils/paths.ts";
import { resolveExtensionEntries } from "./gama-manifest.ts";
import { isTruthyEnvFlag } from "./ping.ts";
import type { PathMetadata } from "./pkg/types.ts";

export { toPosixPath };

// TYPES -----------------------------------------------------------------------

export type ResourceType = "extensions" | "skills" | "prompts" | "themes";

// ignore matcher

export type IgnoreMatcher = ReturnType<typeof ignore>;

// discovery mode

export type SkillDiscoveryMode = "gama" | "agents";

// CONSTANTS -------------------------------------------------------------------

export const NETWORK_TIMEOUT_MS = 10_000;

const TEMP_DIR_MODE = PRIVATE_DIR_MODE;

export const SKILL_FILE = "SKILL.md";

export const UPDATE_CHECK_CONCURRENCY = 4;

export const GIT_UPDATE_CONCURRENCY = 4;

export const RESOURCE_TYPES: ResourceType[] = [
	"extensions",
	"skills",
	"prompts",
	"themes",
];

export const FILE_PATTERNS: Record<ResourceType, RegExp> = {
	extensions: /\.(ts|js)$/,
	skills: /\.md$/,
	prompts: /\.md$/,
	themes: /\.json$/,
};

export const IGNORE_FILE_NAMES = [".gitignore", ".ignore", ".fdignore"];

const RANK_BUILTIN = 5;

const RANK_PACKAGE = 4;

const RANK_USER = 2;

const RANK_PROJECT = 0;

const RANK_LOCAL = 0;

const RANK_OTHER = 1;

// pattern kind

type PatternKind = "include" | "exclude" | "forceInclude" | "forceExclude";

// pattern

interface Pattern {
	kind: PatternKind;
	target: string;
}

// read pattern

function readPattern(raw: string): Pattern {
	if (raw.startsWith("!")) return { kind: "exclude", target: raw.slice(1) };
	if (raw.startsWith("+"))
		return { kind: "forceInclude", target: raw.slice(1) };
	if (raw.startsWith("-"))
		return { kind: "forceExclude", target: raw.slice(1) };

	return { kind: "include", target: raw };
}

// targets of

function targetsOf(patterns: Pattern[], kind: PatternKind): string[] {
	return patterns
		.filter((item) => item.kind === kind)
		.map((item) => item.target);
}

// compare text

function compareText(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

// temp folder

export function getExtensionTempFolder(agentDir: string): string {
	const tempFolder = join(agentDir, "tmp", "extensions");
	mkdirSync(tempFolder, { recursive: true, mode: TEMP_DIR_MODE });
	chmodSync(tempFolder, TEMP_DIR_MODE);
	return tempFolder;
}

// SCANNING --------------------------------------------------------------------

export function collectFiles(
	dir: string,
	filePattern: RegExp,
	skipNodeModules = true,
	ignoreMatcher?: IgnoreMatcher,
	rootDir?: string,
): string[] {
	return collectFilesInternal(
		dir,
		filePattern,
		skipNodeModules,
		ignoreMatcher,
		rootDir,
		new Set(),
	);
}

// skill entries

export function collectSkillEntries(
	dir: string,
	mode: SkillDiscoveryMode,
	ignoreMatcher?: IgnoreMatcher,
	rootDir?: string,
): string[] {
	return collectSkillEntriesInternal(
		dir,
		mode,
		ignoreMatcher,
		rootDir,
		new Set(),
	);
}

// skill entries

export function collectAutoSkillEntries(
	dir: string,
	mode: SkillDiscoveryMode,
): string[] {
	return collectSkillEntries(dir, mode);
}

// npm version

export function isExactNpmVersion(version: string | undefined): boolean {
	return valid(version ?? "") !== null;
}

// version range

export function getNpmVersionRange(
	version: string | undefined,
): string | undefined {
	return version ? (validRange(version) ?? undefined) : undefined;
}

// home dir

export function getHomeDir(): string {
	return getEnv().HOME || homedir();
}

// glob pattern

export function hasGlobPattern(s: string): boolean {
	return s.includes("*") || s.includes("?");
}

// inside root

function isInsideRoot(root: string, path: string): boolean {
	const rel = relative(root, path);
	if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
		return false;

	return rel
		.split(sep)
		.every((segment) => segment !== ".." && !segment.startsWith("."));
}

// package glob

export function expandPackageGlob(pattern: string, root: string): string[] {
	return globSync(pattern, { cwd: root })
		.map((match) => resolve(root, match))
		.filter((path) => isInsideRoot(root, path))
		.sort(compareText);
}

// exact pattern

export function normalizeExactPattern(pattern: string): string {
	const normalized =
		pattern.startsWith("./") || pattern.startsWith(".\\")
			? pattern.slice(2)
			: pattern;
	return toPosixPath(normalized);
}

// override pattern

export function isOverridePattern(s: string): boolean {
	return s.startsWith("!") || s.startsWith("+") || s.startsWith("-");
}

// directory visited

export function markDirectoryVisited(
	path: string,
	visited: Set<string>,
): boolean {
	let key = path;

	try {
		key = realpathSync(path);
	} catch {
		// best effort
	}

	if (visited.has(key)) return false;

	visited.add(key);

	return true;
}

// READER ----------------------------------------------------------------------

export function getOverridePatterns(entries: string[]): string[] {
	return entries.filter(isOverridePattern);
}

// mode enabled

export function isOfflineModeEnabled(): boolean {
	return isTruthyEnvFlag(process.env[BRAND.env.offline]);
}

// precedence rank

export function resourcePrecedenceRank(m: PathMetadata): number {
	if (m.source === "builtin") return RANK_BUILTIN;
	if (m.origin === "package") return RANK_PACKAGE;

	const scopeBase = m.scope === "project" ? RANK_PROJECT : RANK_USER;
	const sourceRank = m.source === "local" ? RANK_LOCAL : RANK_OTHER;

	return scopeBase + sourceRank;
}

// PATTERNS --------------------------------------------------------------------

export function isPattern(s: string): boolean {
	return (
		s.startsWith("!") ||
		s.startsWith("+") ||
		s.startsWith("-") ||
		s.includes("*") ||
		s.includes("?")
	);
}

// split patterns

export function splitPatterns(entries: string[]): {
	plain: string[];
	patterns: string[];
} {
	const plain: string[] = [];
	const patterns: string[] = [];
	for (const entry of entries) {
		if (isPattern(entry)) {
			patterns.push(entry);
		} else {
			plain.push(entry);
		}
	}
	return { plain, patterns };
}

// resource files

export function collectResourceFiles(
	dir: string,
	resourceType: ResourceType,
): string[] {
	if (resourceType === "skills") {
		return collectSkillEntries(dir, "gama");
	}
	if (resourceType === "extensions") {
		return collectAutoExtensionEntries(dir);
	}
	return collectFiles(dir, FILE_PATTERNS[resourceType]);
}

// ignore rules

export function addIgnoreRules(
	ig: IgnoreMatcher,
	dir: string,
	rootDir: string,
): void {
	const relativeDir = relative(rootDir, dir);
	const prefix = relativeDir ? `${toPosixPath(relativeDir)}/` : "";

	for (const filename of IGNORE_FILE_NAMES) {
		const ignorePath = join(dir, filename);
		if (!existsSync(ignorePath)) continue;
		try {
			const content = readFileSync(ignorePath, "utf-8");
			const patterns = content
				.split(/\r?\n/)
				.map((line) => prefixIgnorePattern(line, prefix))
				.filter((line): line is string => Boolean(line));

			if (patterns.length > 0) ig.add(patterns);
		} catch {
			// best effort
		}
	}
}

// READER ----------------------------------------------------------------------

export function findGitRepoRoot(startDir: string): string | null {
	let dir = resolve(startDir);

	while (true) {
		if (existsSync(join(dir, ".git"))) return dir;

		const parent = dirname(dir);
		if (parent === dir) return null;

		dir = parent;
	}
}

// get env

export function getEnv(): NodeJS.ProcessEnv {
	if (process.platform !== "linux" || Object.keys(process.env).length > 0) {
		return process.env;
	}

	try {
		const data = readFileSync("/proc/self/environ", "utf-8");
		const env: NodeJS.ProcessEnv = {};

		for (const entry of data.split("\0")) {
			const separator = entry.indexOf("=");
			if (separator <= 0) continue;

			const name = entry.slice(0, separator);
			env[name] = entry.slice(separator + 1);
		}

		return env;
	} catch {
		// no environ
		return process.env;
	}
}

// MATH ------------------------------------------------------------------------

export function collectAncestorAgentsSkillDirs(startDir: string): string[] {
	const skillDirs: string[] = [];
	const resolvedStartDir = resolve(startDir);
	const gitRepoRoot = findGitRepoRoot(resolvedStartDir);

	let dir = resolvedStartDir;

	while (true) {
		skillDirs.push(join(dir, ".agents", "skills"));
		if (gitRepoRoot && dir === gitRepoRoot) break;

		const parent = dirname(dir);
		if (parent === dir) break;

		dir = parent;
	}

	return skillDirs;
}

// HELPERS ---------------------------------------------------------------------

export function matchesAnyPattern(
	filePath: string,
	patterns: string[],
	baseDir: string,
): boolean {
	const rel = toPosixPath(relative(baseDir, filePath));
	const name = basename(filePath);
	const filePathPosix = toPosixPath(filePath);
	const parent = getSkillParentPaths(filePath, baseDir);

	return patterns.some((pattern) => {
		const normalizedPattern = toPosixPath(pattern);
		const directMatch =
			minimatch(rel, normalizedPattern) ||
			minimatch(name, normalizedPattern) ||
			minimatch(filePathPosix, normalizedPattern);

		if (directMatch) return true;
		if (!parent) return false;

		return (
			minimatch(parent.rel, normalizedPattern) ||
			minimatch(parent.name, normalizedPattern) ||
			minimatch(parent.posix, normalizedPattern)
		);
	});
}

// exact pattern

export function matchesAnyExactPattern(
	filePath: string,
	patterns: string[],
	baseDir: string,
): boolean {
	if (patterns.length === 0) return false;

	const rel = toPosixPath(relative(baseDir, filePath));
	const filePathPosix = toPosixPath(filePath);
	const parent = getSkillParentPaths(filePath, baseDir);

	return patterns.some((pattern) => {
		const normalized = normalizeExactPattern(pattern);
		if (normalized === rel || normalized === filePathPosix) return true;
		if (!parent) return false;

		return normalized === parent.rel || normalized === parent.posix;
	});
}

// GUARDS ----------------------------------------------------------------------

export function isEnabledByOverrides(
	filePath: string,
	patterns: string[],
	baseDir: string,
): boolean {
	const parsed = getOverridePatterns(patterns).map(readPattern);
	const excludes = targetsOf(parsed, "exclude");
	const forceIncludes = targetsOf(parsed, "forceInclude");
	const forceExcludes = targetsOf(parsed, "forceExclude");

	let enabled = true;

	if (excludes.length > 0 && matchesAnyPattern(filePath, excludes, baseDir))
		enabled = false;
	if (
		forceIncludes.length > 0 &&
		matchesAnyExactPattern(filePath, forceIncludes, baseDir)
	) {
		enabled = true;
	}
	if (
		forceExcludes.length > 0 &&
		matchesAnyExactPattern(filePath, forceExcludes, baseDir)
	) {
		enabled = false;
	}

	return enabled;
}

// disabled patterns

export function applyAutoloadDisabledPatterns(
	allPaths: string[],
	patterns: string[],
	baseDir: string,
): Map<string, boolean> {
	const result = new Map<string, boolean>();

	for (const raw of patterns) {
		const { kind, target } = readPattern(raw);
		const enabled = kind !== "exclude" && kind !== "forceExclude";
		const exact = kind === "forceInclude" || kind === "forceExclude";

		for (const filePath of allPaths) {
			const matches = exact
				? matchesAnyExactPattern(filePath, [target], baseDir)
				: matchesAnyPattern(filePath, [target], baseDir);

			if (matches) result.set(filePath, enabled);
		}
	}

	return result;
}

// ignore pattern

export function prefixIgnorePattern(
	line: string,
	prefix: string,
): string | null {
	const trimmed = line.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith("#") && !trimmed.startsWith("\\#")) return null;

	let pattern = line;
	let negated = false;

	if (pattern.startsWith("!")) {
		negated = true;
		pattern = pattern.slice(1);
	} else if (pattern.startsWith("\\!")) {
		pattern = pattern.slice(1);
	}

	if (pattern.startsWith("/")) {
		pattern = pattern.slice(1);
	}

	const prefixed = prefix ? `${prefix}${pattern}` : pattern;
	return negated ? `!${prefixed}` : prefixed;
}

// MATH ------------------------------------------------------------------------

// auto entries

function collectAutoEntries(dir: string, extension: string): string[] {
	const entries: string[] = [];
	if (!existsSync(dir)) return entries;

	const ig = ignore();
	addIgnoreRules(ig, dir, dir);

	try {
		const dirEntries = readdirSync(dir, { withFileTypes: true });

		for (const entry of dirEntries) {
			if (entry.name.startsWith(".")) continue;
			if (entry.name === "node_modules") continue;

			const fullPath = join(dir, entry.name);
			let isFile = entry.isFile();

			if (entry.isSymbolicLink()) {
				try {
					isFile = statSync(fullPath).isFile();
				} catch {
					// bad link
					continue;
				}
			}

			const relPath = toPosixPath(relative(dir, fullPath));
			if (ig.ignores(relPath)) continue;

			if (isFile && entry.name.endsWith(extension)) entries.push(fullPath);
		}
	} catch {
		// best effort
	}

	return entries;
}

// prompt entries

export function collectAutoPromptEntries(dir: string): string[] {
	return collectAutoEntries(dir, ".md");
}

// theme entries

export function collectAutoThemeEntries(dir: string): string[] {
	return collectAutoEntries(dir, ".json");
}

// apply patterns

export function applyPatterns(
	allPaths: string[],
	patterns: string[],
	baseDir: string,
): Set<string> {
	const parsed = patterns.map(readPattern);
	const includes = targetsOf(parsed, "include");
	const excludes = targetsOf(parsed, "exclude");
	const forceIncludes = targetsOf(parsed, "forceInclude");
	const forceExcludes = targetsOf(parsed, "forceExclude");

	const result =
		includes.length === 0
			? new Set(allPaths)
			: new Set(
					allPaths.filter((filePath) =>
						matchesAnyPattern(filePath, includes, baseDir),
					),
				);

	for (const filePath of allPaths) {
		if (matchesAnyPattern(filePath, excludes, baseDir))
			result.delete(filePath);
	}

	for (const filePath of allPaths) {
		if (matchesAnyExactPattern(filePath, forceIncludes, baseDir))
			result.add(filePath);
	}

	for (const filePath of allPaths) {
		if (matchesAnyExactPattern(filePath, forceExcludes, baseDir))
			result.delete(filePath);
	}

	return result;
}

// extension entries

export function collectAutoExtensionEntries(dir: string): string[] {
	const entries: string[] = [];
	if (!existsSync(dir)) return entries;

	const rootEntries = resolveExtensionEntries(dir);
	if (rootEntries) {
		return rootEntries;
	}

	const ig = ignore();
	addIgnoreRules(ig, dir, dir);

	try {
		const dirEntries = readdirSync(dir, { withFileTypes: true });
		for (const entry of dirEntries) {
			if (entry.name.startsWith(".")) continue;
			if (entry.name === "node_modules") continue;

			const fullPath = join(dir, entry.name);
			let isDir = entry.isDirectory();
			let isFile = entry.isFile();

			if (entry.isSymbolicLink()) {
				if (!isPathWithin(fullPath, dir, { realpath: true })) continue;
				try {
					const stats = statSync(fullPath);
					isDir = stats.isDirectory();
					isFile = stats.isFile();
				} catch {
					// bad link
					continue;
				}
			}

			const relPath = toPosixPath(relative(dir, fullPath));
			const ignorePath = isDir ? `${relPath}/` : relPath;
			if (ig.ignores(ignorePath)) continue;

			if (
				isFile &&
				(entry.name.endsWith(".ts") || entry.name.endsWith(".js"))
			) {
				entries.push(fullPath);
			} else if (isDir) {
				const resolvedEntries = resolveExtensionEntries(fullPath);
				if (resolvedEntries) {
					entries.push(...resolvedEntries);
				}
			}
		}
	} catch {
		// best effort
	}

	return entries;
}

// files internal

function collectFilesInternal(
	dir: string,
	filePattern: RegExp,
	skipNodeModules: boolean,
	ignoreMatcher: IgnoreMatcher | undefined,
	rootDir: string | undefined,
	visited: Set<string>,
): string[] {
	const files: string[] = [];
	if (!existsSync(dir)) return files;

	const root = rootDir ?? dir;
	const ig = ignoreMatcher ?? ignore();
	addIgnoreRules(ig, dir, root);

	try {
		const entries = readdirSync(dir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			if (skipNodeModules && entry.name === "node_modules") continue;

			const fullPath = join(dir, entry.name);
			let isDir = entry.isDirectory();
			let isFile = entry.isFile();

			if (entry.isSymbolicLink()) {
				if (!isPathWithin(fullPath, root, { realpath: true })) continue;
				try {
					const stats = statSync(fullPath);
					isDir = stats.isDirectory();
					isFile = stats.isFile();
				} catch {
					// bad link
					continue;
				}
				if (isDir && !markDirectoryVisited(fullPath, visited)) continue;
			}

			const relPath = toPosixPath(relative(root, fullPath));
			const ignorePath = isDir ? `${relPath}/` : relPath;
			if (ig.ignores(ignorePath)) continue;

			if (isDir) {
				files.push(
					...collectFilesInternal(
						fullPath,
						filePattern,
						skipNodeModules,
						ig,
						root,
						visited,
					),
				);
			} else if (isFile && filePattern.test(entry.name)) {
				files.push(fullPath);
			}
		}
	} catch {
		// best effort
	}

	return files;
}

// entries internal

function collectSkillEntriesInternal(
	dir: string,
	mode: SkillDiscoveryMode,
	ignoreMatcher: IgnoreMatcher | undefined,
	rootDir: string | undefined,
	visited: Set<string>,
): string[] {
	const entries: string[] = [];
	if (!existsSync(dir)) return entries;

	const root = rootDir ?? dir;
	const ig = ignoreMatcher ?? ignore();
	addIgnoreRules(ig, dir, root);

	try {
		const dirEntries = readdirSync(dir, { withFileTypes: true });

		for (const entry of dirEntries) {
			if (entry.name !== SKILL_FILE) {
				continue;
			}

			const fullPath = join(dir, entry.name);
			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				if (!isPathWithin(fullPath, root, { realpath: true })) continue;
				try {
					isFile = statSync(fullPath).isFile();
				} catch {
					// bad link
					continue;
				}
			}

			const relPath = toPosixPath(relative(root, fullPath));
			if (isFile && !ig.ignores(relPath)) {
				entries.push(fullPath);
				return entries;
			}
		}

		for (const entry of dirEntries) {
			if (entry.name.startsWith(".")) continue;
			if (entry.name === "node_modules") continue;

			const fullPath = join(dir, entry.name);
			let isDir = entry.isDirectory();
			let isFile = entry.isFile();

			if (entry.isSymbolicLink()) {
				if (!isPathWithin(fullPath, root, { realpath: true })) continue;
				try {
					const stats = statSync(fullPath);
					isDir = stats.isDirectory();
					isFile = stats.isFile();
				} catch {
					// bad link
					continue;
				}
				if (isDir && !markDirectoryVisited(fullPath, visited)) continue;
			}

			const relPath = toPosixPath(relative(root, fullPath));
			const shouldIncludeMarkdownFile =
				isFile &&
				entry.name.endsWith(".md") &&
				!ig.ignores(relPath) &&
				((mode === "gama" && dir === root) ||
					(mode === "agents" && dir !== root));
			if (shouldIncludeMarkdownFile) {
				entries.push(fullPath);
				continue;
			}

			if (!isDir) continue;
			if (ig.ignores(`${relPath}/`)) continue;

			entries.push(
				...collectSkillEntriesInternal(fullPath, mode, ig, root, visited),
			);
		}
	} catch {
		// best effort
	}

	return entries;
}

// parent paths

function getSkillParentPaths(
	filePath: string,
	baseDir: string,
): { rel: string; name: string; posix: string } | undefined {
	if (basename(filePath) !== SKILL_FILE) return undefined;

	const parentDir = dirname(filePath);

	return {
		rel: toPosixPath(relative(baseDir, parentDir)),
		name: basename(parentDir),
		posix: toPosixPath(parentDir),
	};
}
