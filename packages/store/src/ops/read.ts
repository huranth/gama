// READ ------------------------------------------------------------------------

import { type Static, Type } from "typebox";
import { defineTool } from "../engine/define.ts";
import { characterEnd } from "../engine/output.ts";
import type { ToolDiagnostic, ToolRegistration } from "../engine/types.ts";
import { getOrThrow } from "../system/index.ts";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	type TruncationResult,
	truncateHead,
} from "../truncate.ts";
import { requireEnv } from "./env.ts";
import { detectSupportedImageMimeType } from "./image.ts";
import { resolveReadToolPath } from "./path-utils.ts";

// tool input

export type ReadToolInput = Static<typeof readSchema>;

// IMPLEMENTATION --------------------------------------------------------------

export type ReadToolDetails = {
	truncation?: Omit<TruncationResult, "content">;
};

// CONSTANTS -------------------------------------------------------------------

const readSchema = Type.Object({
	path: Type.String({
		description: "Path to the file to read (relative or absolute)",
	}),
	offset: Type.Optional(
		Type.Number({
			description: "Line number to start reading from (1-indexed)",
		}),
	),
	limit: Type.Optional(
		Type.Number({ description: "Maximum number of lines to read" }),
	),
});

// TOOL ------------------------------------------------------------------------

export function createReadTool(): ToolRegistration<
	typeof readSchema,
	ReadToolDetails
> {
	return defineTool({
		name: "read",
		description:
			"Read the contents of a text file. Output is truncated to " +
			`${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB ` +
			"(whichever is hit first). Use offset/limit for large files. " +
			"When you need the full file, continue with offset until complete",
		parameters: readSchema,
		async execute(args, api, context) {
			const { path, offset, limit } = args;
			if (
				offset !== undefined &&
				(!Number.isInteger(offset) || offset < 1)
			) {
				throw new Error("Invalid offset");
			}
			if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
				throw new Error("Invalid limit");
			}
			const env = requireEnv(api);
			const absolutePath = await resolveReadToolPath(env, path, context);
			const bytes = getOrThrow(
				await env.readBinaryFile(absolutePath, context),
			);
			const mimeType = detectSupportedImageMimeType(bytes);
			if (mimeType) {
				return {
					content: [],
					isError: true,
					diagnostics: [
						{
							severity: "error",
							code: "unsupported_image",
							message:
								`${path} is an image (${mimeType}); reading ` +
								`images is not supported`,
						},
					],
				};
			}

			const textContent = new TextDecoder().decode(bytes);
			const allLines = textContent.split("\n");
			const hasTrailingNewline =
				allLines.length > 1 && allLines.at(-1) === "";
			const totalFileLines = allLines.length - (hasTrailingNewline ? 1 : 0);
			const startLine = offset ? Math.max(0, offset - 1) : 0;
			const startLineDisplay = startLine + 1;
			if (startLine >= totalFileLines) {
				throw new Error(`Past end: ${offset}`);
			}

			let selectedContent: string;
			let userLimitedLines: number | undefined;
			if (limit !== undefined) {
				const endLine = Math.min(startLine + limit, allLines.length);
				selectedContent = allLines.slice(startLine, endLine).join("\n");
				userLimitedLines = endLine - startLine;
			} else {
				selectedContent = allLines.slice(startLine).join("\n");
			}

			const { content: headText, ...truncation } =
				truncateHead(selectedContent);
			const diagnostics: ToolDiagnostic[] = [];
			let outputText = headText;
			let details: ReadToolDetails | undefined;
			if (truncation.firstLineExceedsLimit) {
				const lineBytes = new TextEncoder().encode(allLines[startLine]);
				const end = characterEnd(lineBytes, DEFAULT_MAX_BYTES);
				outputText = new TextDecoder().decode(lineBytes.subarray(0, end));
				diagnostics.push({
					severity: "warn",
					code: "truncated",
					message:
						`Line ${startLineDisplay} is ` +
						`${formatSize(lineBytes.byteLength)}, exceeds ` +
						`the ${formatSize(DEFAULT_MAX_BYTES)} limit; showing its ` +
						`first ` +
						`${formatSize(end)}. Use bash: sed -n ` +
						`'${startLineDisplay}p' ${path} ` +
						`| tail -c +${end + 1}`,
				});
				details = {
					truncation: { ...truncation, outputBytes: end, outputLines: 1 },
				};
			} else if (truncation.truncated) {
				const endLineDisplay =
					startLineDisplay + truncation.outputLines - 1;
				const nextOffset = endLineDisplay + 1;
				const limitText =
					truncation.truncatedBy === "lines"
						? ""
						: ` (${formatSize(DEFAULT_MAX_BYTES)} limit)`;
				diagnostics.push({
					severity: "info",
					code: "truncated",
					message:
						`Showing lines ${startLineDisplay}-${endLineDisplay} of ` +
						`${totalFileLines}${limitText}. Use offset=${nextOffset} to ` +
						`continue.`,
				});
				details = { truncation };
			} else if (
				userLimitedLines !== undefined &&
				startLine + userLimitedLines < totalFileLines
			) {
				const remaining = totalFileLines - (startLine + userLimitedLines);
				const nextOffset = startLine + userLimitedLines + 1;
				diagnostics.push({
					severity: "info",
					message:
						`${remaining} more lines in file. Use ` +
						`offset=${nextOffset} to continue.`,
				});
			}

			return {
				content:
					outputText === "" ? [] : [{ type: "text", text: outputText }],
				...(details === undefined ? {} : { details }),
				diagnostics,
			};
		},
	});
}
