// CONTAINER -------------------------------------------------------------------

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_DIR_NAME, ENV_AGENT_DIR } from "@huranth/gama-harness";
import {
	ENV_ARTIFACT_DIR,
	ENV_ARTIFACT_GID,
	ENV_ARTIFACT_UID,
	ENV_DOCKER,
	ENV_MODEL,
	ENV_PROVIDER,
	ENV_RUNS,
	ENV_SANDBOX_GID,
	ENV_SANDBOX_UID,
} from "./env.ts";
import type { DocumentationVariant, EvalTask } from "./plan.ts";
import { DOCUMENTATION_VARIANTS } from "./plan.ts";

// CONSTANTS -------------------------------------------------------------------

const CONTAINER_REPO = "/repo";

const CONTAINER_PACKAGE = `${CONTAINER_REPO}/packages/bench`;

const CONTAINER_AUTH = "/run/gama-eval-secrets/auth.json";

const DEFAULT_SANDBOX_UID = 65532;

const DEFAULT_SANDBOX_GID = 65532;

export const CONTAINER_EVALS_PREFIX = `${CONTAINER_PACKAGE}/`;

// TYPES -----------------------------------------------------------------------

export type BuiltImages = Record<
	DocumentationVariant,
	{ name: string; id: string }
>;

// docker context

type DockerContext = {
	images: BuiltImages;
	artifactDirectory: string;
	authPath: string;
	sandboxUid?: number;
	sandboxGid?: number;
	provider: string;
	model: string;
	runsPerVariant: number;
};

// PATHS -----------------------------------------------------------------------

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const repositoryRoot = resolve(packageRoot, "../..");

// COMMANDS --------------------------------------------------------------------

function execute(
	command: string,
	args: readonly string[],
	capture = false,
): { status: number; stdout: string } {
	const result = spawnSync(command, args, {
		cwd: packageRoot,
		stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
		encoding: "utf8",
	});
	if (result.error) throw result.error;
	return { status: result.status ?? 1, stdout: capture ? result.stdout : "" };
}

// require success

function requireSuccess(command: string, args: readonly string[]): void {
	const { status } = execute(command, args);
	if (status !== 0) throw new Error(`Command failed: ${command}`);
}

// container runtime

function containerRuntime(): string {
	return process.env[ENV_DOCKER]?.trim() || "docker";
}

// BUILD -----------------------------------------------------------------------

export function buildImages(): BuiltImages {
	const hash = createHash("sha256").update(repositoryRoot).digest("hex");
	const prefix = `gama-evals-${hash.slice(0, 12)}`;
	const images = {
		without_docs: { name: `${prefix}-without-docs:local`, id: "" },
		with_docs: { name: `${prefix}-with-docs:local`, id: "" },
	} satisfies BuiltImages;
	for (const variant of DOCUMENTATION_VARIANTS) {
		requireSuccess(containerRuntime(), [
			"build",
			"--target",
			variant,
			"--tag",
			images[variant].name,
			"--file",
			join(packageRoot, "container", "Dockerfile"),
			repositoryRoot,
		]);
		const inspected = execute(
			containerRuntime(),
			["image", "inspect", "--format", "{{.Id}}", images[variant].name],
			true,
		);

		if (inspected.status !== 0 || !inspected.stdout.trim()) {
			throw new Error(`Inspect failed: ${images[variant].name}`);
		}

		images[variant].id = inspected.stdout.trim();
	}
	return images;
}

// AUTH ------------------------------------------------------------------------

function environment(name: string, value: string): string[] {
	return ["--env", `${name}=${value}`];
}

// auth file

export function requireEvalAuthFile(provider: string): string {
	const configuredAgentDir = process.env[ENV_AGENT_DIR];
	const agentDirectory = configuredAgentDir
		? resolve(configuredAgentDir)
		: join(homedir(), CONFIG_DIR_NAME, "agent");
	const path = join(agentDirectory, "auth.json");

	if (!existsSync(path) || !statSync(path).isFile()) {
		throw new Error(`Auth file missing: ${path}`);
	}

	let credentials: unknown;
	try {
		credentials = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(`Bad auth file: ${path}`, { cause: error });
	}
	if (
		typeof credentials !== "object" ||
		credentials === null ||
		Array.isArray(credentials) ||
		!Object.hasOwn(credentials, provider)
	) {
		throw new Error(`No credential: ${provider}`);
	}

	return path;
}

// sandbox id

function sandboxId(name: string, fallback: number): number {
	const value = process.env[name]?.trim();
	if (!value) return fallback;

	const id = Number(value);
	if (!Number.isSafeInteger(id) || id < 1)
		throw new Error(`Bad number: ${name}`);
	return id;
}

// DOCKER ----------------------------------------------------------------------

function dockerArgs(
	context: DockerContext,
	variant: DocumentationVariant,
	outputDirectory: string,
	entrypointArgs: readonly string[],
): string[] {
	mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
	const args = [
		"run",
		"--rm",
		"--read-only",
		"--tmpfs",
		"/tmp:rw,exec,mode=1777",
		"--tmpfs",
		`${CONTAINER_REPO}/node_modules/.vite-temp:rw,exec,mode=1777`,
		"--mount",
		`type=bind,source=${outputDirectory},target=/artifacts`,
		...environment(ENV_ARTIFACT_DIR, "/artifacts"),
		...environment(ENV_RUNS, String(context.runsPerVariant)),
		...environment(
			ENV_SANDBOX_UID,
			String(context.sandboxUid ?? DEFAULT_SANDBOX_UID),
		),
		...environment(
			ENV_SANDBOX_GID,
			String(context.sandboxGid ?? DEFAULT_SANDBOX_GID),
		),
		...environment(ENV_PROVIDER, context.provider),
		...environment(ENV_MODEL, context.model),
	];
	if (
		typeof process.getuid === "function" &&
		typeof process.getgid === "function"
	) {
		args.push(
			...environment(ENV_ARTIFACT_UID, String(process.getuid())),
			...environment(ENV_ARTIFACT_GID, String(process.getgid())),
		);
	}
	args.push(
		"--mount",
		`type=bind,source=${context.authPath},` +
			`target=${CONTAINER_AUTH},readonly`,
	);
	args.push(context.images[variant].name, ...entrypointArgs);
	return args;
}

// docker context

export function createDockerContext(
	images: BuiltImages,
	artifactDirectory: string,
	authPath: string,
	provider: string,
	model: string,
	runsPerVariant: number,
): DockerContext {
	return {
		images,
		artifactDirectory,
		authPath,
		sandboxUid: sandboxId(ENV_SANDBOX_UID, DEFAULT_SANDBOX_UID),
		sandboxGid: sandboxId(ENV_SANDBOX_GID, DEFAULT_SANDBOX_GID),
		provider,
		model,
		runsPerVariant,
	};
}

// RUN -------------------------------------------------------------------------

export function discoverCases(
	context: DockerContext,
	variant: DocumentationVariant,
	files: readonly string[],
	vitestArgs: readonly string[],
): string {
	const outputDirectory = join(
		context.artifactDirectory,
		"discovery",
		variant,
	);
	const args = dockerArgs(context, variant, outputDirectory, [
		"--discover",
		"--project",
		"docs",
		...files,
		...vitestArgs,
	]);
	const { status } = execute(containerRuntime(), args);
	if (status !== 0) throw new Error(`Discovery failed: ${variant}`);
	return join(outputDirectory, "discovered-tests.json");
}

// TASKS -----------------------------------------------------------------------

function taskDirectoryName(task: EvalTask): string {
	const identity = JSON.stringify([
		task.evalSet,
		task.caseId,
		task.variant,
		task.model,
		task.runNumber,
	]);
	return createHash("sha256").update(identity).digest("hex");
}

// run task

export function runTask(
	context: DockerContext,
	task: EvalTask,
): string | undefined {
	const outputDirectory = join(
		context.artifactDirectory,
		"tasks",
		taskDirectoryName(task),
	);
	const testName = `${task.evalSet} ${task.caseId}`;
	const exactName = `^${testName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
	const args = dockerArgs(context, task.variant, outputDirectory, [
		"--project",
		"docs",
		task.file,
		"--testNamePattern",
		exactName,
	]);
	execute(containerRuntime(), args);
	const reportPath = join(outputDirectory, "vitest.json");
	return existsSync(reportPath) ? reportPath : undefined;
}
