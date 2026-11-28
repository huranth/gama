// NOTICES ---------------------------------------------------------------------

import { stripAnsi } from "../utils/ansi.ts";
import { isRecord } from "../utils/json.ts";
import { sanitizeBinaryOutput } from "../utils/shell.ts";

const MAX_NOTICE_CHARS = 80;

const ACTIONABLE_COMMAND =
	/\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|global)\b|\bRun:\s*\S/i;

const TRANSPORT_PREFIX =
	/^(?:(?:error|request failed|provider error)\s*:\s*)?(?:(?:http\s*)?\d{3}\s*[:\-–—]\s*)?/i;

// first sentence

function firstSentence(text: string): string | undefined {
	const match = /^(.+?[.!?])(?:\s|$)/.exec(text);

	return match?.[1];
}

// truncate notice

function truncateNotice(text: string): string {
	if (text.length <= MAX_NOTICE_CHARS) return text;

	const limit = MAX_NOTICE_CHARS - 3;
	const clipped = text.slice(0, limit);
	const lastSpace = clipped.lastIndexOf(" ");
	const cut = (lastSpace > 0 ? clipped.slice(0, lastSpace) : clipped).replace(
		/[.,;:\s]+$/,
		"",
	);

	return `${cut}...`;
}

// READER ----------------------------------------------------------------------

function readJsonMessage(text: string): string | undefined {
	const start = text.indexOf("{");
	if (start === -1) return undefined;

	try {
		const parsed = JSON.parse(text.slice(start));
		if (!isRecord(parsed)) return undefined;

		const record = parsed;
		if (typeof record.message === "string" && record.message.trim() !== "")
			return record.message;
		if (typeof record.error === "string" && record.error.trim() !== "")
			return record.error;

		const error = record.error;
		if (typeof error === "object" && error !== null) {
			const nested = (error as Record<string, unknown>).message;
			if (typeof nested === "string" && nested.trim() !== "") return nested;
		}
	} catch {
		// best effort
	}

	return undefined;
}

// notice text

function cleanNoticeText(text: string): string {
	const firstLine = text.split("\n")[0] ?? "";

	return firstLine
		.replace(TRANSPORT_PREFIX, "")
		.replace(/https?:\/\/\S+/gi, "")
		.replace(/[A-Za-z]:\\[^\s,;)]+/g, "")
		.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, "[redacted]")
		.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
		.replace(
			/\b((?:api[_-]?key|apiKey|token|secret))\b\s*[:=]\s*["']?[^\s,"'}]+/gi,
			"$1 [redacted]",
		)
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^[:\-–—\s]+/, "");
}

// format notice
export function formatNotice(message: string): string {
	let text = sanitizeBinaryOutput(stripAnsi(message.trim()));
	if (!text) return "Unknown error";

	const jsonMessage = readJsonMessage(text);
	if (jsonMessage !== undefined) text = jsonMessage;

	text = cleanNoticeText(text);
	if (!text) return "Unknown error";

	const first = text[0] ?? "";
	if (first === first.toLowerCase()) {
		text = first.toUpperCase() + text.slice(1);
	}

	if (ACTIONABLE_COMMAND.test(text)) return text;

	const sentence = firstSentence(text);
	if (sentence) text = sentence;

	text = text.replace(/[.,;:\s]+$/, "");

	return truncateNotice(text);
}
