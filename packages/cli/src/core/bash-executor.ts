// BASH EXECUTOR ---------------------------------------------------------------

import { randomBytes } from "node:crypto";
import { createWriteStream, type WriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { BRAND } from "../config.ts";
import { stripAnsi } from "../utils/ansi.ts";
import { PRIVATE_FILE_MODE } from "../utils/mode.ts";
import { sanitizeBinaryOutput } from "../utils/shell.ts";
import { pruneTempFiles } from "../utils/temp-cleanup.ts";
import type { BashOperations } from "./tools/bash.ts";
import { truncateTail } from "./tools/truncate.ts";

// CONSTANTS -------------------------------------------------------------------

const TEMP_FILE_ID_BYTES = 8;

const TEMP_FILE_MODE = PRIVATE_FILE_MODE;

const TEMP_FILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const MAX_CAPTURED_OUTPUT_BYTES = 4 * 1024 * 1024;

// EXECUTION -------------------------------------------------------------------

export interface BashExecutorOptions {
	onChunk?: (chunk: string) => void;
	signal?: AbortSignal;
}

// bash result

export interface BashResult {
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	truncated: boolean;
	fullOutputPath?: string;
}

// HELPERS ---------------------------------------------------------------------

function cleanText(text: string): string {
	return text.replace(/\r/g, "");
}

// clean chunk

function cleanChunk(text: string): string {
	return cleanText(sanitizeBinaryOutput(stripAnsi(text)));
}

// close stream

async function closeStream(stream: WriteStream): Promise<void> {
	stream.end();

	try {
		await finished(stream);
	} catch {
		// cleanup
	}
}

// SETUP -----------------------------------------------------------------------

function createOutputSink(onChunk: ((chunk: string) => void) | undefined) {
	const chunks: string[] = [];
	const maxWindowBytes = MAX_CAPTURED_OUTPUT_BYTES;
	const decoder = new TextDecoder();
	let windowBytes = 0;
	let overflowed = false;
	let tempFilePath: string | undefined;
	let tempFileStream: WriteStream | undefined;

	function openTempFile(): void {
		if (tempFilePath) return;

		pruneTempFiles({
			prefix: `${BRAND.slug}-bash-`,
			maxAgeMs: TEMP_FILE_MAX_AGE_MS,
			isTarget: (name) => name.endsWith(".log"),
		});

		const id = randomBytes(TEMP_FILE_ID_BYTES).toString("hex");
		tempFilePath = join(tmpdir(), `${BRAND.slug}-bash-${id}.log`);
		tempFileStream = createWriteStream(tempFilePath, {
			mode: TEMP_FILE_MODE,
		});
		tempFileStream.on("error", () => {
			tempFileStream = undefined;
			tempFilePath = undefined;
		});

		for (const chunk of chunks) tempFileStream.write(chunk);
	}

	function trimWindow(): void {
		while (windowBytes > maxWindowBytes && chunks.length > 1) {
			const removed = chunks.shift() ?? "";

			windowBytes -= removed.length;
		}
	}

	function push(text: string): void {
		if (text.length === 0) return;

		if (tempFileStream) tempFileStream.write(text);

		chunks.push(text);
		windowBytes += text.length;

		if (!tempFileStream && windowBytes > maxWindowBytes) {
			overflowed = true;
			openTempFile();
		}

		trimWindow();

		if (onChunk) onChunk(text);
	}

	function onData(data: Buffer): void {
		const text = cleanChunk(decoder.decode(data, { stream: true }));

		push(text);
	}

	async function finish(): Promise<{
		output: string;
		truncated: boolean;
		fullOutputPath: string | undefined;
	}> {
		push(cleanChunk(decoder.decode()));

		const fullOutput = chunks.join("");
		const truncation = truncateTail(fullOutput, {
			maxLines: Number.POSITIVE_INFINITY,
			maxBytes: MAX_CAPTURED_OUTPUT_BYTES,
		});

		if (truncation.truncated) openTempFile();
		if (tempFileStream) await closeStream(tempFileStream);

		return {
			output: truncation.truncated ? truncation.content : fullOutput,
			truncated: truncation.truncated || overflowed,
			fullOutputPath: tempFilePath,
		};
	}

	async function close(): Promise<void> {
		if (!tempFileStream) return;

		await closeStream(tempFileStream);
	}

	return { onData, finish, close };
}

// bash operations

export async function executeBashWithOperations(
	command: string,
	cwd: string,
	operations: BashOperations,
	options?: BashExecutorOptions,
): Promise<BashResult> {
	const sink = createOutputSink(options?.onChunk);

	try {
		const result = await operations.exec(command, cwd, {
			onData: sink.onData,
			signal: options?.signal,
		});

		const cancelled = options?.signal?.aborted ?? false;
		const exitCode = cancelled ? undefined : (result.exitCode ?? undefined);
		const output = await sink.finish();

		return { ...output, exitCode, cancelled };
	} catch (error) {
		if (options?.signal?.aborted) {
			const output = await sink.finish();

			return { ...output, exitCode: undefined, cancelled: true };
		}

		await sink.close();

		throw error;
	}
}
