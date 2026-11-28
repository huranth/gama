// ENTRYPOINT ------------------------------------------------------------------

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	chownSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	ENV_ARTIFACT_GID,
	ENV_ARTIFACT_UID,
	ENV_CONTAINER,
	ENV_SANDBOX_GID,
	ENV_SANDBOX_UID,
	ENV_VARIANT,
} from "../src/env.ts";

// CONSTANTS -------------------------------------------------------------------

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const variant = process.env[ENV_VARIANT];

// parse id

function parseId(name: string): number {
	const value = Number(process.env[name]);
	if (!Number.isSafeInteger(value) || value < 1) {
		throw new Error(`${name} must be a positive integer.`);
	}
	return value;
}

const sandboxUid = parseId(ENV_SANDBOX_UID);
const sandboxGid = parseId(ENV_SANDBOX_GID);

// directory entries

function assertDirectoryEntries(
	path: string,
	expectedEntries: readonly string[],
): void {
	const actual = readdirSync(path).sort();
	const expected = [...expectedEntries].sort();
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		throw new Error(
			`Unexpected eval image contents in ${path}: ${actual.join(", ")}`,
		);
	}
}

// assert workspace

function assertWorkspace(): void {
	assertDirectoryEntries("/repo", [
		"node_modules",
		"package.json",
		"packages",
		"vitest.base.ts",
	]);
	assertDirectoryEntries("/repo/packages", ["bench"]);
	assertDirectoryEntries("/repo/packages/bench", [
		"container",
		"evals",
		"package.json",
		"src",
		"vitest.evals.config.ts",
	]);
	const codingAgentDir = "/repo/node_modules/@huranth/gama-harness";
	for (const name of ["package.json", "dist/index.js"]) {
		if (!existsSync(join(codingAgentDir, name))) {
			throw new Error(`Gama CLI is missing ${name}.`);
		}
	}
	const internalScope = "/repo/node_modules/@huranth";
	for (const packageName of readdirSync(internalScope)) {
		if (packageName === "gama-harness") continue;
		const packageDirectory = join(internalScope, packageName);
		for (const entry of readdirSync(packageDirectory, {
			withFileTypes: true,
		})) {
			if (
				(entry.isDirectory() &&
					["docs", "examples", "src", "test", "tests"].includes(
						entry.name,
					)) ||
				(entry.isFile() &&
					/^(?:readme|changelog)(?:\..+)?$/i.test(entry.name))
			) {
				throw new Error(
					`Internal dependency documentation is model-visible: ` +
						`${packageName}/${entry.name}`,
				);
			}
		}
	}
	if (variant === "without_docs") {
		for (const name of ["README.md", "CHANGELOG.md", "docs", "examples"]) {
			if (existsSync(join(codingAgentDir, name))) {
				throw new Error(`Gama CLI package contains ${name}.`);
			}
		}
		return;
	}
	if (variant !== "with_docs")
		throw new Error("Eval image has no valid GAMA_EVAL_VARIANT.");
	for (const path of [
		join(codingAgentDir, "README.md"),
		join(codingAgentDir, "CHANGELOG.md"),
	]) {
		if (!existsSync(path) || readFileSync(path).length === 0) {
			throw new Error(`Missing documentation: ${path}`);
		}
	}
	for (const name of ["docs", "examples"]) {
		assertNonEmptyDirectory(join(codingAgentDir, name));
	}
}

// empty check

function assertNonEmptyDirectory(path: string): void {
	const stats = statSync(path);
	if (!stats.isDirectory() || readdirSync(path).length === 0) {
		throw new Error(`Missing documentation directory: ${path}`);
	}
}

// chown tree

function chownTree(path: string, uid: number, gid: number): void {
	const stats = lstatSync(path);
	if (stats.isDirectory() && !stats.isSymbolicLink()) {
		for (const entry of readdirSync(path))
			chownTree(join(path, entry), uid, gid);
	}
	chownSync(path, uid, gid);
}

// root only

function assertRootOnly(path: string): void {
	const stats = statSync(path);
	if (stats.uid !== 0 || (stats.mode & 0o077) !== 0) {
		throw new Error(
			`Evaluator source must be readable only by root: ${path}`,
		);
	}
}

// sandbox cannot

function assertSandboxCannotRead(path: string): void {
	const method = statSync(path).isDirectory() ? "readdirSync" : "readFileSync";
	const probeCode = `require("node:fs").${method}(${JSON.stringify(path)})`;
	const probe = spawnSync(process.execPath, ["--eval", probeCode], {
		uid: sandboxUid,
		gid: sandboxGid,
		stdio: "ignore",
	});
	if (probe.status === 0) {
		throw new Error(
			`The model-facing user can read evaluator source: ${path}`,
		);
	}
}

assertWorkspace();
const evalRoot = "/repo/packages/bench/evals";
for (const path of [
	evalRoot,
	"/repo/packages/bench/src",
	"/repo/packages/bench/container",
	"/repo/packages/bench/vitest.evals.config.ts",
	"/repo/vitest.base.ts",
]) {
	assertRootOnly(path);
	assertSandboxCannotRead(path);
}

const codingAgentEntry = fileURLToPath(
	import.meta.resolve("@huranth/gama-harness"),
);
if (
	codingAgentEntry !== "/repo/node_modules/@huranth/gama-harness/dist/index.js"
) {
	throw new Error(
		`Eval does not resolve gama-harness from dist: ${codingAgentEntry}`,
	);
}

const agentDir = "/tmp/gama-eval-host-agent";
mkdirSync(agentDir, { recursive: true });
const authSource = "/run/gama-eval-secrets/auth.json";
const authTarget = join(agentDir, "auth.json");
if (existsSync(authSource)) copyFileSync(authSource, authTarget);
chmodSync(agentDir, 0o700);
if (existsSync(authTarget)) chmodSync(authTarget, 0o600);
chownTree("/artifacts", sandboxUid, sandboxGid);
process.env.HOME = "/tmp/gama-eval-bootstrap";
process.env.USERPROFILE = process.env.HOME;
process.env.GAMA_CODING_AGENT_DIR = agentDir;
process.env[ENV_CONTAINER] = "1";
process.umask(0o022);

const require = createRequire(import.meta.url);
const vitestCli = resolve(
	dirname(require.resolve("vitest/package.json")),
	"vitest.mjs",
);
const inputArgs = process.argv.slice(2);
const discover = inputArgs.includes("--discover");
const vitestArgs = inputArgs.filter((argument) => argument !== "--discover");
const evalFiles = vitestArgs.filter((argument) =>
	argument.endsWith(".eval.ts"),
);
if (evalFiles.length === 0)
	throw new Error("The container runner requires an explicit eval file.");

for (const evalFile of evalFiles) {
	assertRootOnly(evalFile);
	assertSandboxCannotRead(evalFile);
}

const commandArgs = discover
	? [
			vitestCli,
			"list",
			"--config",
			"vitest.evals.config.ts",
			...vitestArgs,
			"--json=/artifacts/discovered-tests.json",
		]
	: [
			vitestCli,
			"run",
			"--config",
			"vitest.evals.config.ts",
			...vitestArgs,
			"--reporter=vitest-evals/reporter",
			"--reporter=json",
			"--outputFile=/artifacts/vitest.json",
		];
const result = spawnSync(process.execPath, commandArgs, {
	cwd: packageRoot,
	stdio: "inherit",
	env: process.env,
});
if (result.error) throw result.error;

const artifactUid = process.env[ENV_ARTIFACT_UID];
const artifactGid = process.env[ENV_ARTIFACT_GID];
if (artifactUid !== undefined && artifactGid !== undefined) {
	chownTree(
		"/artifacts",
		parseId(ENV_ARTIFACT_UID),
		parseId(ENV_ARTIFACT_GID),
	);
}
process.exit(result.status ?? 1);
