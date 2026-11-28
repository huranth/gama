// EDIT ------------------------------------------------------------------------

import {
	normalizeToLF,
	splitBom,
	validateEditInput,
} from "@huranth/gama-ai/utils/edit-match";
import { type Static, Type } from "typebox";
import { defineTool } from "../engine/define.ts";
import type { ToolRegistration } from "../engine/types.ts";
import { operationAborted } from "../errors.ts";
import type { FileError } from "../system/index.ts";
import {
	applyEditsToNormalizedContent,
	detectLineEnding,
	generateDiffString,
	generateUnifiedPatch,
	restoreLineEndings,
} from "./edit-diff.ts";
import { requireEnv } from "./env.ts";
import { withFileMutationQueue } from "./file-mutation-queue.ts";
import { resolveToolPath } from "./path-utils.ts";

// tool input

export type EditToolInput = Static<typeof editSchema>;

// legacy input

type LegacyEditToolInput = EditToolInput & {
	oldText?: unknown;
	newText?: unknown;
};

// TYPES -----------------------------------------------------------------------

type SingleEditInput = { oldText: string; newText: string };

// tool details

export type EditToolDetails = {
	diff: string;
	patch: string;
	firstChangedLine?: number;
};

// CONSTANTS -------------------------------------------------------------------

const replaceEditSchema = Type.Object({
	oldText: Type.String({
		description:
			"Exact text for one targeted replacement, unique in the original " +
			"file and " +
			"not overlapping any other edits[].oldText in the same call",
	}),
	newText: Type.String({ description: "Replacement text for this edit" }),
});

const editSchema = Type.Object({
	path: Type.String({
		description: "Path to the file to edit (relative or absolute)",
	}),
	edits: Type.Array(replaceEditSchema, {
		description:
			"One or more targeted replacements. Each edit is matched against the " +
			"original file, " +
			"not incrementally. Do not include overlapping or nested edits. If " +
			"two changes touch " +
			"the same block or nearby lines, merge them into one edit instead",
	}),
});

// IMPLEMENTATION --------------------------------------------------------------

function editAccessError(path: string, error: FileError): Error {
	return new Error(`Edit failed: ${path}`, { cause: error });
}

// HELPERS ---------------------------------------------------------------------

// edit input

function isSingleEditInput(value: unknown): value is SingleEditInput {
	if (!value || typeof value !== "object" || Array.isArray(value))
		return false;
	const edit = value as Record<string, unknown>;
	return typeof edit.oldText === "string" && typeof edit.newText === "string";
}

// edit arguments

function prepareEditArguments(input: unknown): EditToolInput {
	if (!input || typeof input !== "object" || Array.isArray(input))
		return input as EditToolInput;
	const args: Record<string, unknown> = { ...input };
	if (typeof args.edits === "string") {
		try {
			const parsed: unknown = JSON.parse(args.edits);
			if (Array.isArray(parsed)) {
				args.edits = parsed;
			} else if (isSingleEditInput(parsed)) {
				args.edits = [parsed];
			}
		} catch {
			// bad data
		}
	} else if (isSingleEditInput(args.edits)) {
		args.edits = [args.edits];
	}

	const legacy = args as LegacyEditToolInput;
	if (typeof legacy.oldText !== "string" || typeof legacy.newText !== "string")
		return legacy;
	const edits = Array.isArray(legacy.edits) ? [...legacy.edits] : [];
	edits.push({ oldText: legacy.oldText, newText: legacy.newText });
	const { oldText: _oldText, newText: _newText, ...rest } = legacy;
	return { ...rest, edits };
}

// TOOL ------------------------------------------------------------------------

export function createEditTool(): ToolRegistration<
	typeof editSchema,
	EditToolDetails
> {
	return defineTool({
		name: "edit",
		description:
			"Edit a single file using exact text replacement. Every " +
			"edits[].oldText must match a " +
			"unique, non-overlapping region of the original file. If two changes " +
			"affect the same " +
			"block or nearby lines, merge them into one edit instead of emitting " +
			"overlapping " +
			"edits. Do not include large unchanged regions just to connect " +
			"distant changes",
		parameters: editSchema,
		prepareArguments: prepareEditArguments,
		async execute(args, api, context) {
			const { path, edits } = validateEditInput(args, "Invalid edits");
			const env = requireEnv(api);
			const absolutePath = await resolveToolPath(env, path, context);
			return withFileMutationQueue(
				env,
				absolutePath,
				async () => {
					if (context.abortSignal?.aborted) throw operationAborted();
					const info = await env.fileInfo(absolutePath, context);
					if (!info.ok) throw editAccessError(path, info.error);
					if (
						info.value.kind !== "file" &&
						info.value.kind !== "symlink"
					) {
						throw new Error(`Invalid file: ${path}`);
					}

					const readResult = await env.readTextFile(absolutePath, context);
					if (!readResult.ok)
						throw editAccessError(path, readResult.error);
					if (context.abortSignal?.aborted) throw operationAborted();

					const { bom, text: content } = splitBom(readResult.value);
					const originalEnding = detectLineEnding(content);
					const normalizedContent = normalizeToLF(content);
					const { baseContent, newContent } =
						applyEditsToNormalizedContent(normalizedContent, edits, path);
					if (context.abortSignal?.aborted) throw operationAborted();

					const finalContent =
						bom + restoreLineEndings(newContent, originalEnding);
					const writeResult = await env.writeFile(
						absolutePath,
						finalContent,
						context,
					);
					if (!writeResult.ok)
						throw editAccessError(path, writeResult.error);
					if (context.abortSignal?.aborted) throw operationAborted();

					const diffResult = generateDiffString(baseContent, newContent);
					const details: EditToolDetails = {
						diff: diffResult.diff,
						patch: generateUnifiedPatch(path, baseContent, newContent),
						...(diffResult.firstChangedLine === undefined
							? {}
							: { firstChangedLine: diffResult.firstChangedLine }),
					};
					return {
						content: [
							{
								type: "text",
								text:
									`Successfully replaced ${edits.length} block(s) ` +
									`in ${path}.`,
							},
						],
						details,
					};
				},
				context,
			);
		},
	});
}
