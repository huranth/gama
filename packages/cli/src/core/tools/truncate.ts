// TRUNCATE --------------------------------------------------------------------

import {
	formatSize,
	splitLinesForCounting,
} from "@huranth/gama-ai/utils/bytes";

export { formatSize };

// TYPES -----------------------------------------------------------------------

export interface TruncationResult {
	content: string;
	truncated: boolean;
	truncatedBy: "lines" | "bytes" | null;
	totalLines: number;
	totalBytes: number;
	outputLines: number;
	outputBytes: number;
	lastLinePartial: boolean;
	firstLineExceedsLimit: boolean;
	maxLines: number;
	maxBytes: number;
}

// truncation options

export interface TruncationOptions {
	maxLines?: number;
	maxBytes?: number;
}

// truncation result

export interface MiddleTruncationResult {
	content: string;
	truncated: boolean;
	removedChars: number;
	totalBytes: number;
	totalLines: number;
}

// LIMITS ----------------------------------------------------------------------

export const DEFAULT_MAX_LINES = 2000;

const BYTES_PER_KB = 1024;

export const DEFAULT_MAX_BYTES = 50 * BYTES_PER_KB;

export const GREP_MAX_LINE_LENGTH = 500;

export const NO_TRUNCATION: TruncationOptions = {
	maxLines: Number.POSITIVE_INFINITY,
	maxBytes: Number.POSITIVE_INFINITY,
};

const continuationMask = 0xc0;

const continuationBits = 0x80;

const truncatedSuffix = "... [truncated]";

const loneSurrogate = /[\uD800-\uDBFF]$/;

// HELPERS ---------------------------------------------------------------------

// truncation reason

export function formatTruncationReason(truncation: TruncationResult): string {
	if (truncation.truncatedBy === "lines")
		return `${truncation.maxLines} line limit reached`;

	return `${formatSize(truncation.maxBytes)} limit reached`;
}

// bytes end

function truncateStringToBytesFromEnd(str: string, maxBytes: number): string {
	const buf = Buffer.from(str, "utf-8");
	if (buf.length <= maxBytes) return str;

	let start = buf.length - maxBytes;

	while (
		start < buf.length &&
		(buf[start] & continuationMask) === continuationBits
	) {
		start++;
	}

	return buf.slice(start).toString("utf-8");
}

// CUTTING ---------------------------------------------------------------------

export function truncateLine(
	line: string,
	maxChars: number = GREP_MAX_LINE_LENGTH,
): { text: string; wasTruncated: boolean } {
	if (line.length <= maxChars) return { text: line, wasTruncated: false };

	if (maxChars <= truncatedSuffix.length) {
		return { text: truncatedSuffix.slice(0, maxChars), wasTruncated: true };
	}

	let text = line.slice(0, maxChars - truncatedSuffix.length);

	if (loneSurrogate.test(text)) text = text.slice(0, -1);

	return { text: `${text}${truncatedSuffix}`, wasTruncated: true };
}

// TRUNCATION ------------------------------------------------------------------

// unchanged result

function unchangedResult(
	content: string,
	totalLines: number,
	totalBytes: number,
	maxLines: number,
	maxBytes: number,
): TruncationResult {
	return {
		content,
		truncated: false,
		truncatedBy: null,
		totalLines,
		totalBytes,
		outputLines: totalLines,
		outputBytes: totalBytes,
		lastLinePartial: false,
		firstLineExceedsLimit: false,
		maxLines,
		maxBytes,
	};
}

export function truncateHead(
	content: string,
	options: TruncationOptions = {},
): TruncationResult {
	const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

	const totalBytes = Buffer.byteLength(content, "utf-8");
	const lines = splitLinesForCounting(content);
	const totalLines = lines.length;

	if (totalLines <= maxLines && totalBytes <= maxBytes) {
		return unchangedResult(
			content,
			totalLines,
			totalBytes,
			maxLines,
			maxBytes,
		);
	}

	const firstLineBytes = Buffer.byteLength(lines[0], "utf-8");

	if (firstLineBytes > maxBytes) {
		return {
			content: "",
			truncated: true,
			truncatedBy: "bytes",
			totalLines,
			totalBytes,
			outputLines: 0,
			outputBytes: 0,
			lastLinePartial: false,
			firstLineExceedsLimit: true,
			maxLines,
			maxBytes,
		};
	}

	const kept: string[] = [];
	let keptBytes = 0;
	let truncatedBy: "lines" | "bytes" = "lines";

	for (let i = 0; i < lines.length && i < maxLines; i++) {
		const line = lines[i];
		const lineBytes = Buffer.byteLength(line, "utf-8") + (i > 0 ? 1 : 0);

		if (keptBytes + lineBytes > maxBytes) {
			truncatedBy = "bytes";
			break;
		}

		kept.push(line);
		keptBytes += lineBytes;
	}

	if (kept.length >= maxLines && keptBytes <= maxBytes) truncatedBy = "lines";

	const outputContent = kept.join("\n");

	return {
		content: outputContent,
		truncated: true,
		truncatedBy,
		totalLines,
		totalBytes,
		outputLines: kept.length,
		outputBytes: Buffer.byteLength(outputContent, "utf-8"),
		lastLinePartial: false,
		firstLineExceedsLimit: false,
		maxLines,
		maxBytes,
	};
}

// TAIL ------------------------------------------------------------------------

export function truncateTail(
	content: string,
	options: TruncationOptions = {},
): TruncationResult {
	const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

	const totalBytes = Buffer.byteLength(content, "utf-8");
	const lines = splitLinesForCounting(content);
	const totalLines = lines.length;

	if (totalLines <= maxLines && totalBytes <= maxBytes) {
		return unchangedResult(
			content,
			totalLines,
			totalBytes,
			maxLines,
			maxBytes,
		);
	}

	const kept: string[] = [];
	let keptBytes = 0;
	let truncatedBy: "lines" | "bytes" = "lines";
	let lastLinePartial = false;

	for (let i = lines.length - 1; i >= 0 && kept.length < maxLines; i--) {
		const line = lines[i];
		const lineBytes =
			Buffer.byteLength(line, "utf-8") + (kept.length > 0 ? 1 : 0);

		if (keptBytes + lineBytes > maxBytes) {
			truncatedBy = "bytes";

			if (kept.length === 0) {
				const partial = truncateStringToBytesFromEnd(line, maxBytes);
				kept.unshift(partial);
				keptBytes = Buffer.byteLength(partial, "utf-8");
				lastLinePartial = true;
			}

			break;
		}

		kept.unshift(line);
		keptBytes += lineBytes;
	}

	if (kept.length >= maxLines && keptBytes <= maxBytes) truncatedBy = "lines";

	const outputContent = kept.join("\n");

	return {
		content: outputContent,
		truncated: true,
		truncatedBy,
		totalLines,
		totalBytes,
		outputLines: kept.length,
		outputBytes: Buffer.byteLength(outputContent, "utf-8"),
		lastLinePartial,
		firstLineExceedsLimit: false,
		maxLines,
		maxBytes,
	};
}

// MIDDLE ----------------------------------------------------------------------

export function truncateMiddle(
	content: string,
	maxBytes: number,
): MiddleTruncationResult {
	const buf = Buffer.from(content, "utf-8");
	const totalLines = splitLinesForCounting(content).length;

	if (buf.length <= maxBytes) {
		return {
			content,
			truncated: false,
			removedChars: 0,
			totalBytes: buf.length,
			totalLines,
		};
	}

	const isBoundary = (index: number) =>
		index >= buf.length ||
		(buf[index] & continuationMask) !== continuationBits;

	const headBudget = Math.floor(maxBytes / 2);

	let headEnd = headBudget;
	while (headEnd > 0 && !isBoundary(headEnd)) headEnd--;

	let tailStart = buf.length - (maxBytes - headBudget);
	while (tailStart < buf.length && !isBoundary(tailStart)) tailStart++;

	const head = buf.subarray(0, headEnd).toString("utf-8");
	const tail = buf.subarray(tailStart).toString("utf-8");
	const removedChars = Array.from(
		buf.subarray(headEnd, tailStart).toString("utf-8"),
	).length;

	return {
		content: `${head}...${removedChars} chars truncated...${tail}`,
		truncated: true,
		removedChars,
		totalBytes: buf.length,
		totalLines,
	};
}
