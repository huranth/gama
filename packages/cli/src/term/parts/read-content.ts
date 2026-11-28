// READ CONTENT ----------------------------------------------------------------

import { truncateToWidth } from "@huranth/gama-tui";
import { getTextOutput, replaceTabs } from "../../core/tools/render-utils.ts";
import { trimTrailingEmptyLines } from "../../core/tools/ui/format.ts";
import { getLanguageFromPath, highlightCode, theme } from "../theme/theme.ts";
import type { ActivityRecord } from "./activity.ts";
import { renderDiff } from "./diff.ts";

// TYPES -----------------------------------------------------------------------

export interface CardBodyArgs {
	path?: string;
	file_path?: string;
	content?: string;
	edits?: unknown;
	newText?: unknown;
}

// API -------------------------------------------------------------------------

export function clipToWidth(
	value: string,
	width: number,
	ellipsis = "",
): string {
	return truncateToWidth(value, Math.max(0, width), ellipsis);
}

// CONTENT ---------------------------------------------------------------------

export interface CardBody {
	rows: string[];
	total: number;
}

export function renderCardBodyRows(
	record: ActivityRecord,
	maxRows: number,
): CardBody {
	return (
		editDiffRows(record, maxRows) ??
		editStreamingRows(record, maxRows) ??
		writeContentRows(record, maxRows) ??
		resultTextRows(record, maxRows)
	);
}

// HELPERS ---------------------------------------------------------------------

function editDiffRows(
	record: ActivityRecord,
	maxRows: number,
): CardBody | undefined {
	if (record.name !== "edit") return undefined;

	const details = record.result?.details as { diff?: unknown } | undefined;
	const diff = details?.diff;
	if (typeof diff !== "string" || !diff.trim()) return undefined;

	const lines = trimTrailingEmptyLines(renderDiff(diff).split("\n"));

	return { rows: lines.slice(0, maxRows), total: lines.length };
}

// streaming rows

function editStreamingRows(
	record: ActivityRecord,
	maxRows: number,
): CardBody | undefined {
	if (record.name !== "edit") return undefined;
	if (record.status !== "pending" && record.status !== "running")
		return undefined;

	const args = cardArgs(record);
	const parts = pendingTextParts(args);
	if (parts.length === 0) return undefined;

	const lines = toLines(parts.join("\n"));
	if (lines.length === 0) return undefined;

	const path = args.path ?? args.file_path;
	const rows = colorCodeRows(path, lines.slice(0, maxRows));

	return { rows, total: lines.length };
}

// content rows

function writeContentRows(
	record: ActivityRecord,
	maxRows: number,
): CardBody | undefined {
	if (record.name !== "write" || record.status === "error") return undefined;

	const args = cardArgs(record);
	if (typeof args.content !== "string" || !args.content) return undefined;

	const lines = toLines(args.content);
	if (lines.length === 0) return undefined;

	const path = args.path ?? args.file_path;
	const rows = colorCodeRows(path, lines.slice(0, maxRows));

	return { rows, total: lines.length };
}

// text rows

function resultTextRows(record: ActivityRecord, maxRows: number): CardBody {
	const output = stripReadPrefix(record, getTextOutput(record.result, true));
	if (!output.trim()) return { rows: [], total: 0 };

	const lines = toLines(output);
	if (lines.length === 0) return { rows: [], total: 0 };

	const args = cardArgs(record);
	const path = args.path ?? args.file_path;
	const isFileRead = record.name === "read" || record.name === "write";
	const lang = isFileRead && path ? getLanguageFromPath(path) : undefined;
	const color = record.status === "error" ? "error" : "toolOutput";
	const preview = lines.slice(0, maxRows);
	if (!lang) {
		const rows = preview.map((line) =>
			isNoteLine(line) ? theme.fg("muted", line) : theme.fg(color, line),
		);

		return { rows, total: lines.length };
	}

	const highlighted = highlightCode(preview.join("\n"), lang);
	const rows = preview.map((raw, index) => {
		if (isNoteLine(raw)) return theme.fg("muted", raw);
		if (record.status === "error") return theme.fg("error", raw);

		return highlighted[index] ?? theme.fg(color, raw);
	});

	return { rows, total: lines.length };
}

// strip prefix

function stripReadPrefix(record: ActivityRecord, output: string): string {
	if (record.status !== "error" || record.name !== "read") return output;

	const args = cardArgs(record);
	const path = args.path ?? args.file_path;
	if (!path) return output;

	for (const prefix of [
		`Could not read ${path}, `,
		`Could not read the image ${path}, `,
	]) {
		if (output.startsWith(prefix)) return output.slice(prefix.length);
	}

	return output;
}

// text parts

function pendingTextParts(args: CardBodyArgs): string[] {
	const parts: string[] = [];
	if (Array.isArray(args.edits)) {
		for (const entry of args.edits) {
			if (!entry || typeof entry !== "object" || Array.isArray(entry))
				continue;

			const next = (entry as Record<string, unknown>).newText;
			if (typeof next === "string" && next) parts.push(next);
		}
	}

	if (parts.length === 0 && typeof args.newText === "string" && args.newText) {
		parts.push(args.newText);
	}

	return parts;
}

// code rows

function colorCodeRows(path: string | undefined, lines: string[]): string[] {
	const lang = path ? getLanguageFromPath(path) : undefined;
	if (!lang) return lines.map((line) => theme.fg("toolOutput", line));

	return highlightCode(lines.join("\n"), lang);
}

// to lines

function toLines(text: string): string[] {
	return trimTrailingEmptyLines(replaceTabs(text).split("\n"));
}

// card args

function cardArgs(record: ActivityRecord): CardBodyArgs {
	const args = record.args;
	if (!args || typeof args !== "object" || Array.isArray(args)) return {};

	return args as CardBodyArgs;
}

// note line

function isNoteLine(line: string): boolean {
	const trimmed = line.trim();

	return trimmed.startsWith("[") && trimmed.endsWith("]");
}
