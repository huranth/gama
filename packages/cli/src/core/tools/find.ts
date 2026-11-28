// FIND ------------------------------------------------------------------------

import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import type { AgentTool } from "@huranth/gama-agent-core";
import { type Static, Type } from "typebox";
import { ensureTool } from "../../utils/tools-manager.ts";
import type { ExtensionContext, ToolDefinition } from "../ext/types.ts";
import { ABORT_MESSAGE, assertNotAborted } from "./abort.ts";
import { pathExists, resolveToCwd } from "./path-utils.ts";
import {
	DEFAULT_LIMIT,
	finalizeToolResult,
	LIMIT_FACTOR,
	MIN_LIMIT,
	normalizeLimit,
	normalizePattern,
} from "./shared.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";
import {
	DEFAULT_MAX_BYTES,
	formatSize,
	formatTruncationReason,
	type TruncationResult,
	truncateHead,
} from "./truncate.ts";
import { findRenderers } from "./ui/find.ts";

// CONSTANTS -------------------------------------------------------------------

const DEFAULT_IGNORES = ["**/node_modules/**", "**/.git/**"];

const findSchema = Type.Object({
	pattern: Type.String({
		description: "Glob to match files, like *.ts or src/**/*.spec.ts",
	}),
	path: Type.Optional(
		Type.String({
			description: "Directory to search, current directory if omitted",
		}),
	),
	limit: Type.Optional(
		Type.Number({
			description: "Max results, all of them unless you cap it",
		}),
	),
});

// TYPES -----------------------------------------------------------------------

export type FindToolInput = Static<typeof findSchema>;

// tool details

export interface FindToolDetails {
	truncation?: TruncationResult;
	resultCount?: number;
	resultLimitReached?: number;
}

// find operations

export interface FindOperations {
	exists: (absolutePath: string) => Promise<boolean> | boolean;
	glob: (
		pattern: string,
		cwd: string,
		options: { ignore: string[]; limit: number },
	) => Promise<string[]> | string[];
}

// tool options

export interface FindToolOptions {
	operations?: FindOperations;
}

// args input

type FdArgsInput = {
	pattern: string;
	searchPath: string;
	limit: number;
	ops: FindOperations;
};

// pattern args

type PatternArgs = {
	effectivePattern: string;
	fullPath: boolean;
};

// PROMPT ----------------------------------------------------------------------

export const findToolSystemPromptContribution = {
	snippet: "Find files by glob pattern, respects .gitignore",
	guidelines: [],
} as const;

const defaultFindOperations: FindOperations = {
	exists: pathExists,
	glob: () => [],
};

// HELPERS ---------------------------------------------------------------------

// PATHS -----------------------------------------------------------------------

export function relativizeFindResultPath(
	resultPath: string,
	searchPath: string,
	pathModule: Pick<
		typeof path,
		"sep" | "isAbsolute" | "relative" | "basename"
	> = path,
): string {
	const hadTrailingSeparator =
		resultPath.endsWith(pathModule.sep) ||
		(pathModule.sep === "\\" && resultPath.endsWith("/"));
	const relativePath = pathModule.isAbsolute(resultPath)
		? pathModule.relative(searchPath, resultPath)
		: resultPath;
	const normalizedPath = pathModule.isAbsolute(relativePath)
		? pathModule.basename(relativePath)
		: relativePath;

	const posixPath = normalizedPath.split(pathModule.sep).join("/");

	return hadTrailingSeparator && !posixPath.endsWith("/")
		? `${posixPath}/`
		: posixPath;
}

// resolve pattern

function resolvePattern(normalizedPattern: string): PatternArgs {
	const fullPath = normalizedPattern.includes("/");
	const rooted =
		normalizedPattern.startsWith("/") ||
		normalizedPattern.startsWith("**/") ||
		normalizedPattern === "**";
	const prefixNeeded = fullPath && !rooted;

	return {
		effectivePattern: prefixNeeded
			? `**/${normalizedPattern}`
			: normalizedPattern,
		fullPath,
	};
}

// git dir

async function hasGitDir(
	startPath: string,
	ops: FindOperations,
): Promise<boolean> {
	let current = startPath;

	while (true) {
		if (await ops.exists(path.join(current, ".git"))) return true;

		const parent = path.dirname(current);
		if (parent === current) return false;

		current = parent;
	}
}

// ARGS ------------------------------------------------------------------------

async function buildFdArgs(input: FdArgsInput): Promise<string[]> {
	const args = [
		"--glob",
		"--color=never",
		"--hidden",
		"--exclude",
		".git",
		"--exclude",
		"node_modules",
	];

	if (!(await hasGitDir(input.searchPath, input.ops)))
		args.push("--no-require-git");

	if (Number.isFinite(input.limit))
		args.push("--max-results", String(input.limit));

	const normalizedPattern = normalizePattern(input.pattern);
	const { effectivePattern, fullPath } = resolvePattern(normalizedPattern);

	if (fullPath) args.push("--full-path");

	args.push("--", effectivePattern, input.searchPath);

	return args;
}

// SUMMARIZE -------------------------------------------------------------------

function summarizeFindResults(
	results: string[],
	searchPath: string,
	limit: number,
	suggestMore: boolean,
) {
	const hasMore = results.length > limit;
	const visible = hasMore ? results.slice(0, limit) : results;
	const relativized = visible.map((line) =>
		relativizeFindResultPath(line, searchPath),
	);

	if (relativized.length === 0) {
		return {
			content: [
				{ type: "text" as const, text: "No files found matching pattern" },
			],
			details: { resultCount: 0 },
		};
	}

	const truncation = truncateHead(relativized.join("\n"));
	const details: FindToolDetails = { resultCount: relativized.length };
	const notices: string[] = [];

	if (hasMore) {
		notices.push(limitNotice(limit, suggestMore));
		details.resultLimitReached = limit;
	}

	if (truncation.truncated) {
		notices.push(formatTruncationReason(truncation));
		details.truncation = truncation;
	}

	return finalizeToolResult(truncation.content, notices, details);
}

// NOTICES ---------------------------------------------------------------------

function limitNotice(limit: number, suggestMore: boolean): string {
	if (!suggestMore) return `${limit} results limit reached`;

	return (
		`${limit} results limit reached. ` +
		`Use limit=${limit * LIMIT_FACTOR} for more, or refine pattern`
	);
}

// clean lines

function cleanLines(lines: string[]): string[] {
	return lines
		.map((line) => line.replace(/\r$/, ""))
		.filter((line) => line.length > 0);
}

// find error

function findError(stderr: string, cause?: unknown): Error {
	const last = stderr.trim().split("\n").pop() ?? "";
	const reason = last.replace(/^(?:\[fd[^\]]*\]|fd):\s*/, "").trim();
	const spawnCause = cause instanceof Error ? cause.message.trim() : "";
	const detail = [reason, spawnCause].filter(Boolean).join(" ");

	return new Error(detail ? `Find failed: ${detail}` : "Find failed");
}

// RUNNER ----------------------------------------------------------------------

function runFd(
	fdPath: string,
	args: string[],
	searchPath: string,
	limit: number,
	signal: AbortSignal | undefined,
) {
	if (signal?.aborted) return Promise.reject(new Error(ABORT_MESSAGE));

	return new Promise<ReturnType<typeof summarizeFindResults>>(
		(resolve, reject) => {
			const child = spawn(fdPath, args, {
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
			});
			const rl = createInterface({ input: child.stdout });
			const lines: string[] = [];
			let stderr = "";

			const cleanup = () => rl.close();

			const onAbort = () => {
				if (!child.killed) child.kill();

				cleanup();
				reject(new Error(ABORT_MESSAGE));
			};

			signal?.addEventListener("abort", onAbort, { once: true });

			child.stderr?.on("data", (chunk) => {
				stderr += chunk.toString();
			});

			rl.on("line", (line) => {
				lines.push(line);
			});

			child.on("error", (error) => {
				cleanup();
				reject(findError(stderr, error));
			});

			child.on("close", (code) => {
				cleanup();
				signal?.removeEventListener("abort", onAbort);

				if (signal?.aborted) {
					reject(new Error(ABORT_MESSAGE));
					return;
				}

				if (code !== 0) {
					reject(findError(stderr));
					return;
				}

				resolve(
					summarizeFindResults(cleanLines(lines), searchPath, limit, true),
				);
			});
		},
	);
}

// IMPLEMENTATION --------------------------------------------------------------

export function createFindToolDefinition(
	cwd: string,
	options?: FindToolOptions,
): ToolDefinition<typeof findSchema, FindToolDetails | undefined> {
	const customOps = options?.operations;

	return {
		name: "find",
		label: "find",
		description:
			"Find files by glob. Returns matching paths relative to the search " +
			"directory " +
			"and respects .gitignore. Globs use /; on Windows backslashes become " +
			"/. Match a " +
			"literal [ with a character class, like q[[]1[]]. Output stops at " +
			`${formatSize(DEFAULT_MAX_BYTES)}; pass ` +
			"limit to cap the count sooner",
		promptSnippet: findToolSystemPromptContribution.snippet,
		parameters: findSchema,
		async execute(
			_toolCallId,
			{
				pattern,
				path: searchDir,
				limit,
			}: { pattern: string; path?: string; limit?: number },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			assertNotAborted(signal);

			const searchPath = resolveToCwd(searchDir || ".", ctx?.cwd || cwd);
			const effectiveLimit = normalizeLimit(limit, DEFAULT_LIMIT, MIN_LIMIT);
			const ops = customOps ?? defaultFindOperations;

			if (!(await ops.exists(searchPath))) {
				throw new Error("Path missing");
			}

			assertNotAborted(signal);

			if (customOps?.glob) {
				const results = await ops.glob(pattern, searchPath, {
					ignore: DEFAULT_IGNORES,
					limit: effectiveLimit + 1,
				});

				assertNotAborted(signal);

				return summarizeFindResults(
					results,
					searchPath,
					effectiveLimit,
					false,
				);
			}

			const fdPath = await ensureTool("fd");

			assertNotAborted(signal);

			if (!fdPath) throw new Error("Fd missing");

			const args = await buildFdArgs({
				pattern,
				searchPath,
				limit: effectiveLimit + 1,
				ops,
			});

			assertNotAborted(signal);

			return runFd(fdPath, args, searchPath, effectiveLimit, signal);
		},
		...findRenderers,
	};
}

// TOOL ------------------------------------------------------------------------

export function createFindTool(
	cwd: string,
	options?: FindToolOptions,
): AgentTool<typeof findSchema> {
	return wrapToolDefinition(createFindToolDefinition(cwd, options));
}
