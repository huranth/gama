#!/usr/bin/env node

// RELEASE NOTES ---------------------------------------------------------------

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { commandForPlatform } from "./platform.mjs";

// REPO ------------------------------------------------------------------------

function repositorySlug() {
	const manifest = JSON.parse(
		readFileSync(
			new URL("../packages/cli/package.json", import.meta.url),
			"utf8",
		),
	);
	const repository = manifest.repository;
	const url = typeof repository === "string" ? repository : repository?.url;
	const match =
		typeof url === "string"
			? /github\.com[/:]([^/]+\/[^/.]+?)(?:\.git)?$/.exec(url)
			: null;
	if (!match) throw new Error("Repository is not configured");
	return match[1];
}

// CONSTANTS -------------------------------------------------------------------

const DEFAULT_REPO = process.env.GITHUB_REPOSITORY || repositorySlug();

const DEFAULT_BASE_PATH = "packages/cli";

const DEFAULT_CHANGELOG = "packages/cli/CHANGELOG.md";

const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

const INLINE_MARKDOWN_LINK_RE = /(!?\[[^\]\n]+\]\()([^\s)]+)((?:\s+[^)]*)?\))/g;

const OPTION_NAMES = new Set([
	"--base-path",
	"--changelog",
	"--out",
	"--repo",
	"--since-tag",
	"--tag",
	"--version",
]);

// CLI -------------------------------------------------------------------------

function printUsage() {
	console.log(`Usage: node scripts/release-notes.mjs <command> [options]

Commands:
  extract              Extract release notes from the coding-agent changelog
  fix-github-releases  Rewrite existing GitHub release note links in place

extract options:
  --version <x.y.z>    Version to extract
  --tag <vX.Y.Z>       Release tag used for repository links (default: v<version>)
  --changelog <path>   Changelog path (default: ${DEFAULT_CHANGELOG})
  --out <path>         Output file (default: stdout)
  --repo <owner/repo>  GitHub repository for generated links (default: ${DEFAULT_REPO})
  --base-path <path>   Base path for relative changelog links (default: ${DEFAULT_BASE_PATH})

fix-github-releases options:
  --repo <owner/repo>     GitHub repository to patch (default: ${DEFAULT_REPO})
  --tag <vX.Y.Z>          Patch only one release tag
  --since-tag <vX.Y.Z>    Oldest release tag to patch (default: oldest local tag)
  --base-path <path>      Base path for relative changelog links (default: ${DEFAULT_BASE_PATH})
  --dry-run               Print releases that would change without updating GitHub
`);
}

// for platform
// run
function run(command, args, options = {}) {
	const result = spawnSync(commandForPlatform(command), args, {
		cwd: options.cwd,
		encoding: "utf8",
		maxBuffer: options.maxBuffer ?? 20 * 1024 * 1024,
		shell: process.platform === "win32",
		stdio: options.capture ? ["inherit", "pipe", "pipe"] : "inherit",
	});

	if (result.status !== 0) {
		const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
		const head = `Command failed: ${command} ${args.join(" ")}`;
		throw new Error(output ? `${head}\n${output}` : head);
	}

	return result.stdout ?? "";
}

// PARSE -----------------------------------------------------------------------

function parseOptions(args) {
	const options = {
		basePath: DEFAULT_BASE_PATH,
		changelog: DEFAULT_CHANGELOG,
		dryRun: false,
		out: undefined,
		repo: DEFAULT_REPO,
		sinceTag: undefined,
		tag: undefined,
		version: undefined,
	};

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--help") {
			printUsage();
			process.exit(0);
		}
		if (arg === "--dry-run") {
			options.dryRun = true;
			continue;
		}

		if (!OPTION_NAMES.has(arg)) {
			throw new Error(`Unknown option: ${arg}`);
		}

		const value = args[++i];
		if (!value) {
			throw new Error(`${arg} requires a value`);
		}

		if (arg === "--base-path") options.basePath = value;
		if (arg === "--changelog") options.changelog = value;
		if (arg === "--out") options.out = value;
		if (arg === "--repo") options.repo = value;
		if (arg === "--since-tag") options.sinceTag = value;
		if (arg === "--tag") options.tag = value;
		if (arg === "--version") options.version = value;
	}

	return options;
}

// normalize tag
function normalizeTag(tagOrVersion) {
	if (!tagOrVersion) {
		return undefined;
	}
	return tagOrVersion.startsWith("v") ? tagOrVersion : `v${tagOrVersion}`;
}

// version tag
function versionFromTag(tag) {
	return tag.startsWith("v") ? tag.slice(1) : tag;
}

// parse version
function parseVersion(value) {
	const text = versionFromTag(value).split("+")[0];
	const dash = text.indexOf("-");
	const core = (dash === -1 ? text : text.slice(0, dash))
		.split(".")
		.map(Number);
	const pre = dash === -1 ? [] : text.slice(dash + 1).split(".");

	return { core, pre };
}

// compare prerelease
function comparePrerelease(a, b) {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const left = a[i];
		const right = b[i];
		if (left === undefined) return -1;
		if (right === undefined) return 1;

		const leftNumber = /^\d+$/.test(left);
		const rightNumber = /^\d+$/.test(right);
		if (leftNumber && rightNumber) {
			const diff = Number(left) - Number(right);
			if (diff !== 0) return diff;
			continue;
		}
		if (leftNumber) return -1;
		if (rightNumber) return 1;

		const diff = left.localeCompare(right);
		if (diff !== 0) return diff;
	}

	return 0;
}

// compare versions
function compareVersions(a, b) {
	const left = parseVersion(a);
	const right = parseVersion(b);

	for (let i = 0; i < 3; i++) {
		const diff = (left.core[i] || 0) - (right.core[i] || 0);
		if (diff !== 0) return diff;
	}

	if (left.pre.length === 0 && right.pre.length === 0) return 0;
	if (left.pre.length === 0) return 1;
	if (right.pre.length === 0) return -1;

	return comparePrerelease(left.pre, right.pre);
}

// EXTRACT ---------------------------------------------------------------------

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// changelog section
// EXTRACT ---------------------------------------------------------------------

function extractChangelogSection(changelog, version) {
	const escaped = escapeRegExp(version);
	const headingPattern =
		`^##\\s+(?:\\[${escaped}\\]|${escaped})(?:\\s+-\\s+\\d{4}-\\d{2}-\\d{2})?` +
		`\\s*$`;
	const headingRe = new RegExp(headingPattern, "m");
	const heading = headingRe.exec(changelog);

	if (!heading) {
		return "";
	}

	const sectionStart = heading.index + heading[0].length;
	const rest = changelog.slice(sectionStart);
	const nextHeading = rest.search(/^##\s+/m);
	const section = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
	return section.trim();
}

// -----------------------------------------------------------------------------
// LINKS
// -----------------------------------------------------------------------------

function splitLocalTarget(target) {
	const hashIndex = target.indexOf("#");
	const beforeHash = hashIndex === -1 ? target : target.slice(0, hashIndex);
	const fragment = hashIndex === -1 ? "" : target.slice(hashIndex);
	const queryIndex = beforeHash.indexOf("?");

	if (queryIndex === -1) {
		return { fragment, pathPart: beforeHash, query: "" };
	}

	return {
		fragment,
		pathPart: beforeHash.slice(0, queryIndex),
		query: beforeHash.slice(queryIndex),
	};
}

// PATHS -----------------------------------------------------------------------

function normalizePathPart(value) {
	return value.replaceAll("\\", "/");
}

// base path
function normalizeBasePath(basePath) {
	const normalized = path.posix
		.normalize(normalizePathPart(basePath))
		.replace(/\/+$/, "");
	return normalized === "." ? "" : normalized;
}

// repository path
function resolveRepositoryPath(targetPath, basePath) {
	const normalizedTarget = normalizePathPart(targetPath);
	const joined = normalizedTarget.startsWith("/")
		? path.posix.normalize(normalizedTarget.replace(/^\/+/, ""))
		: path.posix.normalize(
				path.posix.join(normalizeBasePath(basePath), normalizedTarget),
			);

	if (joined === "." || joined.startsWith("../") || joined === "..") {
		return undefined;
	}

	return joined;
}

// directory target
function isDirectoryTarget(originalPath) {
	return originalPath.endsWith("/");
}

// LINKS -----------------------------------------------------------------------

function normalizeLinkTarget(target, options) {
	let canonicalTarget = target;
	const repoUrl = `https://github.com/${options.repo}`;

	for (const route of ["blob", "tree"]) {
		for (const branch of ["main", "master"]) {
			const floatingRefPrefix = `${repoUrl}/${route}/${branch}/`;
			if (canonicalTarget.startsWith(floatingRefPrefix)) {
				const rest = canonicalTarget.slice(floatingRefPrefix.length);
				canonicalTarget = `${repoUrl}/${route}/${options.tag}/${rest}`;
			}
		}
	}

	const isAnchor =
		canonicalTarget.startsWith("#") || canonicalTarget.startsWith("//");
	if (isAnchor || URL_SCHEME_RE.test(canonicalTarget)) {
		return canonicalTarget;
	}

	const { fragment, pathPart, query } = splitLocalTarget(canonicalTarget);
	if (!pathPart) {
		return canonicalTarget;
	}

	const repositoryPath = resolveRepositoryPath(pathPart, options.basePath);
	if (!repositoryPath) {
		return canonicalTarget;
	}

	const route = isDirectoryTarget(pathPart) ? "tree" : "blob";
	const encodedPath = encodeURI(repositoryPath).replace(
		/%25([0-9A-Fa-f]{2})/g,
		"%$1",
	);
	const base = `https://github.com/${options.repo}/${route}`;
	return `${base}/${options.tag}/${encodedPath}${query}${fragment}`;
}

// note links
function normalizeReleaseNoteLinks(markdown, options) {
	const changes = [];
	const normalized = markdown.replace(
		INLINE_MARKDOWN_LINK_RE,
		(match, prefix, target, suffix) => {
			const normalizedTarget = normalizeLinkTarget(target, options);
			if (normalizedTarget !== target) {
				changes.push({ from: target, to: normalizedTarget });
			}
			return `${prefix}${normalizedTarget}${suffix}`;
		},
	);

	return { changes, markdown: normalized };
}

// OUTPUT ----------------------------------------------------------------------

function writeOutput(content, outPath) {
	if (outPath) {
		writeFileSync(outPath, content);
		return;
	}

	process.stdout.write(content);
}

// release notes
function extractReleaseNotes(options) {
	const version =
		options.version ??
		(options.tag ? versionFromTag(options.tag) : undefined);
	if (!version) {
		throw new Error("extract requires --version or --tag");
	}

	if (!existsSync(options.changelog)) {
		throw new Error(`Changelog does not exist: ${options.changelog}`);
	}

	const tag = normalizeTag(options.tag ?? version);
	const changelog = readFileSync(options.changelog, "utf8");
	const section = extractChangelogSection(changelog, version);
	const rawNotes = section ? `${section}\n` : `Release ${version}\n`;
	const links = { basePath: options.basePath, repo: options.repo, tag };
	const { markdown } = normalizeReleaseNoteLinks(rawNotes, links);
	writeOutput(markdown, options.out);
}

// -----------------------------------------------------------------------------
// GITHUB
// GITHUB ----------------------------------------------------------------------

function listGithubReleases(repo) {
	const jq = ".[] | {id, tag_name, body} | @json";
	const args = ["api", `repos/${repo}/releases`, "--paginate", "--jq", jq];
	const output = run("gh", args, { capture: true });
	return output
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

// CHANGES ---------------------------------------------------------------------

function uniqueChanges(changes) {
	const seen = new Set();
	const unique = [];
	for (const change of changes) {
		const key = `${change.from}\n${change.to}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		unique.push(change);
	}
	return unique;
}

// github release
function updateGithubRelease(repo, tag, body) {
	const tempDir = mkdtempSync(path.join(tmpdir(), "gama-release-notes-"));
	try {
		const notesPath = path.join(tempDir, "notes.md");
		writeFileSync(notesPath, body);
		run(
			"gh",
			["release", "edit", tag, "--repo", repo, "--notes-file", notesPath],
			{ capture: true },
		);
	} finally {
		rmSync(tempDir, { force: true, recursive: true });
	}
}

// oldest tag
function oldestTag() {
	const result = spawnSync("git", ["tag", "--sort=version:refname"], {
		encoding: "utf8",
	});
	const tags = (result.stdout ?? "").split("\n").map((tag) => tag.trim());
	return tags.find((tag) => /^v\d+\.\d+\.\d+$/.test(tag)) ?? "v0.0.0";
}

// FIX -------------------------------------------------------------------------

function fixGithubReleases(options) {
	const tagFilter = normalizeTag(options.tag);
	const sinceTag = normalizeTag(options.sinceTag ?? oldestTag());
	const allReleases = listGithubReleases(options.repo);
	const matchingReleases = allReleases.filter(
		(release) => !tagFilter || release.tag_name === tagFilter,
	);

	if (tagFilter && matchingReleases.length === 0) {
		throw new Error(`Release not found: ${tagFilter}`);
	}

	const releases = matchingReleases.filter((release) => {
		return compareVersions(release.tag_name, sinceTag) >= 0;
	});
	if (tagFilter && releases.length === 0) {
		console.log(`Skipping ${tagFilter}: older than ${sinceTag}`);
		console.log(`${options.dryRun ? "Would update" : "Updated"} 0 releases`);
		return;
	}

	let changedCount = 0;
	for (const release of releases) {
		const tag = release.tag_name;
		const body = release.body ?? "";
		const links = { basePath: options.basePath, repo: options.repo, tag };
		const result = normalizeReleaseNoteLinks(body, links);
		if (result.markdown === body) {
			continue;
		}

		changedCount++;
		const unique = uniqueChanges(result.changes);
		const action = options.dryRun ? "Would update" : "Updating";
		const plural = unique.length === 1 ? "" : "s";
		console.log(`${action} ${tag} (${unique.length} link${plural})`);
		for (const change of unique) {
			console.log(`  ${change.from}`);
			console.log(`  -> ${change.to}`);
		}

		if (!options.dryRun) {
			updateGithubRelease(options.repo, tag, result.markdown);
		}
	}

	const prefix = options.dryRun ? "Would update" : "Updated";
	console.log(
		`${prefix} ${changedCount} release${changedCount === 1 ? "" : "s"}`,
	);
}

try {
	// main -----------------------------------------------------------------------

	const [command, ...args] = process.argv.slice(2);
	if (!command || command === "--help") {
		printUsage();
		process.exit(command ? 0 : 1);
	}

	const options = parseOptions(args);
	if (command === "extract") {
		extractReleaseNotes(options);
	} else if (command === "fix-github-releases") {
		fixGithubReleases(options);
	} else {
		throw new Error(`Unknown command: ${command}`);
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
}
