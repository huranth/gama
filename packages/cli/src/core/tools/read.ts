// READ ------------------------------------------------------------------------

import { constants, createReadStream } from "node:fs";
import {
	access as fsAccess,
	readFile as fsReadFile,
	stat as fsStat,
} from "node:fs/promises";
import { createInterface } from "node:readline";
import type { AgentTool } from "@huranth/gama-agent-core";
import type {
	Api,
	ImageContent,
	Model,
	ModelImageResizeOptions,
	TextContent,
} from "@huranth/gama-ai";
import { type Static, Type } from "typebox";
import { errorCode } from "../../utils/errors.ts";
import { processImage } from "../../utils/image-process.ts";
import { detectSupportedImageMimeTypeFromFile } from "../../utils/mime.ts";
import { splitLines, stripBom } from "../../utils/text.ts";
import type { ExtensionContext, ToolDefinition } from "../ext/types.ts";
import { assertNotAborted } from "./abort.ts";
import type { FileReadTracker } from "./file-read-tracker.ts";
import { resolveReadPathAsync } from "./path-utils.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";
import {
	formatSize,
	NO_TRUNCATION,
	type TruncationResult,
	truncateHead,
} from "./truncate.ts";
import { readRenderers } from "./ui/read.ts";

// CONSTANTS -------------------------------------------------------------------

const BYTES_PER_KB = 1024;

const MAX_BUFFERED_TEXT_BYTES = 4 * BYTES_PER_KB * BYTES_PER_KB;

const MAX_TEXT_OUTPUT_BYTES = 8 * BYTES_PER_KB * BYTES_PER_KB;

const BINARY_SAMPLE_BYTES = 8000;

const BINARY_REPLACEMENT_LIMIT = 4;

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

// TYPES -----------------------------------------------------------------------

export type ReadToolInput = Static<typeof readSchema>;

// tool details

export interface ReadToolDetails {
	truncation?: TruncationResult;
}

// read operations

export interface ReadOperations {
	readFile: (absolutePath: string) => Promise<Buffer>;
	access: (absolutePath: string) => Promise<void>;
	detectImageMimeType?: (
		absolutePath: string,
	) => Promise<string | null | undefined>;
}

// tool options

export interface ReadToolOptions {
	autoResizeImages?: boolean;
	resizeOptions?: ModelImageResizeOptions;
	operations?: ReadOperations;
	tracker?: FileReadTracker;
}

// PROMPT ----------------------------------------------------------------------

export const readToolSystemPromptContribution = {
	snippet: "Read file contents",
	guidelines: ["Use read to examine files instead of cat or sed"],
} as const;

const defaultReadOperations: ReadOperations = {
	readFile: (path) => fsReadFile(path),
	access: (path) => fsAccess(path, constants.R_OK),
	detectImageMimeType: detectSupportedImageMimeTypeFromFile,
};

// read context

type ReadContext = {
	absolutePath: string;
	displayPath: string;
	ops: ReadOperations;
	tracker: FileReadTracker | undefined;
	autoResizeImages: boolean;
	resizeOptions: ModelImageResizeOptions | undefined;
	model: Model<Api> | undefined;
};

// read outcome

type ReadOutcome = {
	content: (TextContent | ImageContent)[];
	details: ReadToolDetails | undefined;
	isError?: true;
};

// READ TOOL -------------------------------------------------------------------

export function createReadTool(
	cwd: string,
	options?: ReadToolOptions,
): AgentTool<typeof readSchema> {
	return wrapToolDefinition(createReadToolDefinition(cwd, options));
}

// tool definition

export function createReadToolDefinition(
	cwd: string,
	options?: ReadToolOptions,
): ToolDefinition<typeof readSchema, ReadToolDetails | undefined> {
	const autoResizeImages = options?.autoResizeImages ?? true;
	const fallbackResizeOptions = options?.resizeOptions;
	const ops = options?.operations ?? defaultReadOperations;
	const tracker = options?.tracker;

	return {
		name: "read",
		label: "read",
		description:
			"Read file contents. Handles text and images (jpg, png, gif, webp, " +
			"bmp), and " +
			"sends images as attachments. Text output is capped for very large " +
			"streams; use " +
			"offset/limit to page through big files",
		promptSnippet: readToolSystemPromptContribution.snippet,
		promptGuidelines: [...readToolSystemPromptContribution.guidelines],
		parameters: readSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		async execute(
			_toolCallId,
			{
				path,
				offset,
				limit,
			}: { path: string; offset?: number; limit?: number },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		): Promise<ReadOutcome> {
			try {
				const absolutePath = await resolveReadPathAsync(
					path,
					ctx?.cwd || cwd,
				);
				assertNotAborted(signal);

				await assertAccess(absolutePath, ops);
				assertNotAborted(signal);

				const model = ctx?.model;
				const resizeOptions =
					model?.inputLimits?.images?.resize ?? fallbackResizeOptions;
				const context: ReadContext = {
					absolutePath,
					displayPath: path,
					ops,
					tracker,
					autoResizeImages,
					resizeOptions,
					model,
				};

				const mimeType = ops.detectImageMimeType
					? await ops.detectImageMimeType(absolutePath)
					: undefined;
				const result = mimeType
					? await readImage(context, mimeType)
					: await readText(context, offset, limit, signal);

				assertNotAborted(signal);

				return result;
			} catch (error) {
				const code = errorCode(error);

				throw code ? describeReadError(error) : error;
			}
		},
		...readRenderers,
	};
}

// HELPERS ---------------------------------------------------------------------

// describe error

function describeReadError(error: unknown): Error {
	switch (errorCode(error)) {
		case "ENOENT":
			return new Error("File missing");
		case "EACCES":
		case "EPERM":
			return new Error("Read denied");
		case "EISDIR":
			return new Error("Not a file");
		default:
			return new Error("Read failed");
	}
}

// image note

function getNonVisionImageNote(
	model: Model<Api> | undefined,
): string | undefined {
	if (!model || model.input.includes("image")) return undefined;

	return (
		"[Current model does not support images, the image is omitted from " +
		"this request]"
	);
}

// GUARDS ----------------------------------------------------------------------

async function assertAccess(
	absolutePath: string,
	ops: ReadOperations,
): Promise<void> {
	try {
		await ops.access(absolutePath);
	} catch (error) {
		throw describeReadError(error);
	}
}

// READER ----------------------------------------------------------------------

async function readFileBuffer(context: ReadContext): Promise<Buffer> {
	try {
		return await context.ops.readFile(context.absolutePath);
	} catch (error) {
		throw describeReadError(error);
	}
}

// binary buffer

function isBinaryBuffer(buffer: Buffer): boolean {
	const sample = buffer.subarray(0, BINARY_SAMPLE_BYTES);
	if (sample.includes(0)) return true;
	const text = sample.toString("utf-8");
	const replacements = text.match(/\uFFFD/g)?.length ?? 0;

	return replacements > BINARY_REPLACEMENT_LIMIT;
}

// binary outcome

function binaryReadOutcome(context: ReadContext): ReadOutcome {
	return {
		content: [
			{
				type: "text",
				text:
					`Could not read ${context.displayPath}, it looks like a ` +
					`binary file`,
			},
		],
		details: undefined,
		isError: true,
	};
}

// IMAGE -----------------------------------------------------------------------

async function readImage(
	context: ReadContext,
	mimeType: string,
): Promise<ReadOutcome> {
	const buffer = await readFileBuffer(context);
	const processed = await processImage(buffer, mimeType, {
		autoResizeImages: context.autoResizeImages,
		resizeOptions: context.resizeOptions,
	});
	const note = getNonVisionImageNote(context.model);

	if (!processed.ok) {
		let text = "Image omitted";

		if (note) text += `\n${note}`;

		return {
			content: [{ type: "text", text }],
			details: undefined,
			isError: true,
		};
	}

	let text = `Read image file [${processed.mimeType}]`;

	if (processed.hints.length > 0) text += `\n${processed.hints.join("\n")}`;
	if (note) text += `\n${note}`;

	context.tracker?.markRead(context.absolutePath);
	return {
		content: [
			{ type: "text", text },
			{ type: "image", data: processed.data, mimeType: processed.mimeType },
		],
		details: undefined,
	};
}

// TEXT ------------------------------------------------------------------------

async function readText(
	context: ReadContext,
	offset: number | undefined,
	limit: number | undefined,
	signal?: AbortSignal,
): Promise<ReadOutcome> {
	if (offset !== undefined && (!Number.isInteger(offset) || offset < 1)) {
		throw new Error("Bad offset");
	}
	if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
		throw new Error("Bad limit");
	}

	if (context.ops === defaultReadOperations) {
		const stats = await fsStat(context.absolutePath).catch(() => {
			// no file
			return undefined;
		});
		if (stats && stats.size > MAX_BUFFERED_TEXT_BYTES) {
			return readTextStream(context, offset, limit, signal);
		}
	}

	const buffer = await readFileBuffer(context);
	if (isBinaryBuffer(buffer)) return binaryReadOutcome(context);
	const lines = splitLines(stripBom(buffer.toString("utf-8")));
	const startLine = offset === undefined ? 0 : offset - 1;

	if (startLine >= lines.length) {
		throw new Error("Offset too big");
	}

	const endLine =
		limit === undefined
			? lines.length
			: Math.min(startLine + limit, lines.length);
	const selected = lines.slice(startLine, endLine).join("\n");
	const truncation = truncateHead(selected, NO_TRUNCATION);
	const output = formatTextOutput({
		truncation,
		totalLines: lines.length,
		firstLine: lines[startLine],
		startLine,
		offset,
		limit,
		displayPath: context.displayPath,
	});

	const complete =
		startLine === 0 &&
		endLine === lines.length &&
		!truncation.truncated &&
		!truncation.firstLineExceedsLimit;
	context.tracker?.markRead(context.absolutePath, { complete });
	return {
		content: [{ type: "text", text: output.text }],
		details: output.details,
	};
}

// STREAM ----------------------------------------------------------------------

async function readTextStream(
	context: ReadContext,
	offset: number | undefined,
	limit: number | undefined,
	signal?: AbortSignal,
): Promise<ReadOutcome> {
	const startLine = offset === undefined ? 0 : offset - 1;
	const stream = createReadStream(context.absolutePath, { encoding: "utf-8" });
	const lines = createInterface({ input: stream, crlfDelay: Infinity });
	const selected: string[] = [];
	let selectedBytes = 0;
	let lineCount = 0;
	let hasMoreLines = false;
	let reachedByteLimit = false;
	let oversizedFirstLine: string | undefined;

	try {
		for await (const raw of lines) {
			assertNotAborted(signal);

			const line = lineCount === 0 ? stripBom(raw) : raw;
			lineCount += 1;

			if (lineCount - 1 < startLine) continue;

			if (limit !== undefined && selected.length >= limit) {
				hasMoreLines = true;
				break;
			}

			const lineBytes =
				Buffer.byteLength(line, "utf-8") + (selected.length > 0 ? 1 : 0);
			if (selectedBytes + lineBytes > MAX_TEXT_OUTPUT_BYTES) {
				reachedByteLimit = true;
				if (selected.length === 0) oversizedFirstLine = line;
				break;
			}

			selected.push(line);
			selectedBytes += lineBytes;
		}
	} finally {
		lines.close();
		stream.destroy();
	}

	if (selected.some((line) => line.includes("\x00"))) {
		return binaryReadOutcome(context);
	}

	if (lineCount === 0) {
		lineCount = 1;
		selected.push("");
	}

	if (startLine >= lineCount) {
		throw new Error("Offset too big");
	}

	if (oversizedFirstLine !== undefined) {
		const truncation: TruncationResult = {
			content: "",
			truncated: true,
			truncatedBy: "bytes",
			totalLines: lineCount,
			totalBytes: Buffer.byteLength(oversizedFirstLine, "utf-8"),
			outputLines: 0,
			outputBytes: 0,
			lastLinePartial: false,
			firstLineExceedsLimit: true,
			maxLines: Number.POSITIVE_INFINITY,
			maxBytes: MAX_TEXT_OUTPUT_BYTES,
		};
		context.tracker?.markRead(context.absolutePath, { complete: false });

		return {
			content: [
				{
					type: "text",
					text: formatTextOutput({
						truncation,
						totalLines: lineCount,
						firstLine: oversizedFirstLine,
						startLine,
						offset,
						limit,
						displayPath: context.displayPath,
					}).text,
				},
			],
			details: { truncation },
		};
	}

	const endLine =
		limit === undefined ? lineCount : Math.min(startLine + limit, lineCount);
	const truncation = {
		...truncateHead(selected.join("\n"), {
			maxLines: Number.POSITIVE_INFINITY,
			maxBytes: MAX_TEXT_OUTPUT_BYTES,
		}),
		truncated: reachedByteLimit,
		truncatedBy: reachedByteLimit ? ("bytes" as const) : null,
		totalLines: Math.max(0, endLine - startLine),
	};
	const output = formatTextOutput({
		truncation,
		totalLines: lineCount,
		firstLine: selected[0] ?? "",
		startLine,
		offset,
		limit,
		displayPath: context.displayPath,
		hasMoreLines,
	});

	const complete =
		startLine === 0 &&
		!hasMoreLines &&
		!reachedByteLimit &&
		endLine === lineCount &&
		!truncation.truncated &&
		!truncation.firstLineExceedsLimit;
	context.tracker?.markRead(context.absolutePath, { complete });

	return {
		content: [{ type: "text", text: output.text }],
		details: output.details,
	};
}

// FORMAT ----------------------------------------------------------------------

function formatTextOutput(input: {
	truncation: TruncationResult;
	totalLines: number;
	firstLine: string;
	startLine: number;
	offset: number | undefined;
	limit: number | undefined;
	displayPath: string;
	hasMoreLines?: boolean;
}): { text: string; details: ReadToolDetails | undefined } {
	const {
		truncation,
		totalLines,
		firstLine,
		startLine,
		limit,
		displayPath,
		hasMoreLines,
	} = input;
	const startLineDisplay = startLine + 1;

	if (truncation.firstLineExceedsLimit) {
		const firstLineSize = formatSize(Buffer.byteLength(firstLine, "utf-8"));

		return {
			text:
				`[Line ${startLineDisplay} is ${firstLineSize}, ` +
				`exceeds ${formatSize(truncation.maxBytes)} limit. ` +
				`Use bash: sed -n '${startLineDisplay}p' ${displayPath} ` +
				`| head -c ${truncation.maxBytes}]`,
			details: { truncation },
		};
	}

	if (truncation.truncated) {
		const endLineDisplay = startLineDisplay + truncation.outputLines - 1;
		const nextOffset = endLineDisplay + 1;
		const limitNote =
			truncation.truncatedBy === "lines"
				? ""
				: ` (${formatSize(truncation.maxBytes)} limit)`;

		return {
			text:
				`${truncation.content}\n\n[Showing lines ` +
				`${startLineDisplay}-${endLineDisplay} ` +
				`of ${totalLines}${limitNote}. Use offset=${nextOffset} to ` +
				`continue.]`,
			details: { truncation },
		};
	}

	if (hasMoreLines) {
		const nextOffset = startLine + truncation.outputLines + 1;

		return {
			text:
				`${truncation.content}\n\n[More lines in file. Use ` +
				`offset=${nextOffset} to continue.]`,
			details: undefined,
		};
	}

	if (limit !== undefined && startLine + limit < totalLines) {
		const remaining = totalLines - (startLine + limit);
		const nextOffset = startLine + limit + 1;

		return {
			text:
				`${truncation.content}\n\n[${remaining} more lines in file. ` +
				`Use offset=${nextOffset} to continue.]`,
			details: undefined,
		};
	}

	return { text: truncation.content, details: undefined };
}
