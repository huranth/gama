// LS --------------------------------------------------------------------------

import { readdir as fsReaddir, stat as fsStat } from "node:fs/promises";
import nodePath from "node:path";
import type { AgentTool } from "@huranth/gama-agent-core";
import { type Static, Type } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../ext/types.ts";
import { assertNotAborted } from "./abort.ts";
import { pathExists, resolveToCwd } from "./path-utils.ts";
import {
	DEFAULT_LIMIT,
	finalizeToolResult,
	LIMIT_FACTOR,
	MIN_LIMIT,
	normalizeLimit,
} from "./shared.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";
import {
	formatTruncationReason,
	type TruncationResult,
	truncateHead,
} from "./truncate.ts";
import { lsRenderers } from "./ui/ls.ts";

// CONSTANTS -------------------------------------------------------------------

const lsSchema = Type.Object({
	path: Type.Optional(
		Type.String({
			description: "Directory to list, current directory if omitted",
		}),
	),
	limit: Type.Optional(
		Type.Number({
			description: "Max entries to return, all of them unless you cap it",
		}),
	),
});

// TYPES -----------------------------------------------------------------------

export type LsToolInput = Static<typeof lsSchema>;

// tool details

export interface LsToolDetails {
	truncation?: TruncationResult;
	entryLimitReached?: number;
}

// ls operations

export interface LsOperations {
	exists: (absolutePath: string) => Promise<boolean> | boolean;
	stat: (
		absolutePath: string,
	) =>
		| Promise<{ isDirectory: () => boolean }>
		| { isDirectory: () => boolean };
	readdir: (absolutePath: string) => Promise<string[]> | string[];
}

// tool options

export interface LsToolOptions {
	operations?: LsOperations;
}

// listing

type Listing = {
	entries: string[];
	entryLimitReached: boolean;
};

export const lsToolSystemPromptContribution = {
	snippet: "List directory contents",
	guidelines: [],
} as const;

// DEFAULTS --------------------------------------------------------------------

const defaultLsOperations: LsOperations = {
	exists: pathExists,
	stat: fsStat,
	readdir: fsReaddir,
};

// HELPERS ---------------------------------------------------------------------

// assert directory

async function assertDirectory(
	dirPath: string,
	ops: LsOperations,
): Promise<void> {
	if (!(await ops.exists(dirPath))) {
		throw new Error("Path missing");
	}

	const stat = await ops.stat(dirPath);
	if (!stat.isDirectory()) {
		throw new Error("Not a directory");
	}
}

// READER ----------------------------------------------------------------------

async function readEntries(
	dirPath: string,
	ops: LsOperations,
): Promise<string[]> {
	try {
		return await ops.readdir(dirPath);
	} catch {
		throw new Error("List failed");
	}
}

// sort entries

function sortEntries(entries: string[]): string[] {
	return [...entries].sort((a, b) =>
		a.toLowerCase().localeCompare(b.toLowerCase()),
	);
}

// format entry

async function formatEntry(
	fullPath: string,
	name: string,
	ops: LsOperations,
): Promise<string> {
	try {
		const stat = await ops.stat(fullPath);
		if (stat.isDirectory()) return `${name}/`;
	} catch {
		// best effort
	}

	return name;
}

// collect entries

async function collectEntries(
	dirPath: string,
	entries: string[],
	limit: number,
	ops: LsOperations,
): Promise<Listing> {
	const results: string[] = [];
	let entryLimitReached = false;

	for (const entry of entries) {
		if (results.length >= limit) {
			entryLimitReached = true;
			break;
		}

		results.push(
			await formatEntry(nodePath.join(dirPath, entry), entry, ops),
		);
	}

	return { entries: results, entryLimitReached };
}

// build notices

function buildNotices(
	listing: Listing,
	effectiveLimit: number,
	truncation: TruncationResult,
): string[] {
	const notices: string[] = [];

	if (listing.entryLimitReached) {
		notices.push(
			`${effectiveLimit} entries limit reached. ` +
				`Use limit=${effectiveLimit * LIMIT_FACTOR} for more`,
		);
	}

	if (truncation.truncated) notices.push(formatTruncationReason(truncation));

	return notices;
}

// RENDER ----------------------------------------------------------------------

function renderListing(listing: Listing, effectiveLimit: number) {
	if (listing.entries.length === 0) {
		return {
			content: [{ type: "text" as const, text: "(empty directory)" }],
			details: undefined,
		};
	}

	const rawOutput = listing.entries.join("\n");
	const truncation = truncateHead(rawOutput);
	const notices = buildNotices(listing, effectiveLimit, truncation);
	const details: LsToolDetails = {};

	if (listing.entryLimitReached) details.entryLimitReached = effectiveLimit;
	if (truncation.truncated) details.truncation = truncation;

	return finalizeToolResult(truncation.content, notices, details);
}

// describe listing

function describeListing(): string {
	return (
		"List directory contents. Lists entries sorted alphabetically, " +
		"with a trailing / on directories. Dotfiles included"
	);
}

// API -------------------------------------------------------------------------

export function createLsToolDefinition(
	cwd: string,
	options?: LsToolOptions,
): ToolDefinition<typeof lsSchema, LsToolDetails | undefined> {
	const ops = options?.operations ?? defaultLsOperations;

	return {
		name: "ls",
		label: "ls",
		description: describeListing(),
		promptSnippet: lsToolSystemPromptContribution.snippet,
		parameters: lsSchema,
		async execute(
			_toolCallId,
			{ path, limit }: { path?: string; limit?: number },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			assertNotAborted(signal);

			const dirPath = resolveToCwd(path || ".", ctx?.cwd || cwd);
			const effectiveLimit = normalizeLimit(limit, DEFAULT_LIMIT, MIN_LIMIT);

			await assertDirectory(dirPath, ops);
			assertNotAborted(signal);

			const entries = sortEntries(await readEntries(dirPath, ops));
			const listing = await collectEntries(
				dirPath,
				entries,
				effectiveLimit,
				ops,
			);

			assertNotAborted(signal);

			return renderListing(listing, effectiveLimit);
		},
		...lsRenderers,
	};
}

// TOOL ------------------------------------------------------------------------

export function createLsTool(
	cwd: string,
	options?: LsToolOptions,
): AgentTool<typeof lsSchema> {
	return wrapToolDefinition(createLsToolDefinition(cwd, options));
}
