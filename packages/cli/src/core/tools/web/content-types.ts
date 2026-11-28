// CONTENT TYPES ---------------------------------------------------------------

import { extractMarkdownFrontmatter } from "./extract/frontmatter.ts";
import {
	type ExtractedContent,
	extractReadableHtml,
} from "./extract/readability.ts";
import { normalizeText } from "./extract/text.ts";

// CONSTANTS -------------------------------------------------------------------

const TEXT_PROBE_BYTES = 2_048;

const BINARY_CONTROL = /[\u0000-\u0008\u000e-\u001f]/;

export const BINARY_MESSAGE = "Binary content";

// TYPES -----------------------------------------------------------------------

// extracted content

export type { ExtractedContent } from "./extract/readability.ts";

export interface ContentHandler {
	name: string;
	matches: (type: string) => boolean;
	accepts?: (body: string) => boolean;
	extract?: (body: string) => ExtractedContent;
	binary?: string;
}

// HANDLERS --------------------------------------------------------------------

function plainText(body: string): ExtractedContent {
	return { text: normalizeText(body), truncated: false };
}

// markdown text

function markdownText(body: string): ExtractedContent {
	const doc = extractMarkdownFrontmatter(body);

	return {
		...(doc.title ? { title: doc.title } : {}),
		...(doc.description ? { description: doc.description } : {}),
		text: doc.text,
		truncated: false,
	};
}

// json text

function jsonText(body: string): ExtractedContent {
	let text: string;

	try {
		text = JSON.stringify(JSON.parse(body), null, 2);
	} catch {
		// bad json
		text = normalizeText(body);
	}

	return { text, truncated: false };
}

// html text

function htmlText(body: string): ExtractedContent {
	return extractReadableHtml(body, Number.MAX_SAFE_INTEGER);
}

// looks textual

function looksTextual(body: string): boolean {
	return !BINARY_CONTROL.test(body.slice(0, TEXT_PROBE_BYTES));
}

// HANDLERS --------------------------------------------------------------------

export const contentHandlers: readonly ContentHandler[] = [
	{
		name: "html",
		matches: (type) =>
			type.includes("text/html") || type.includes("application/xhtml"),
		extract: htmlText,
	},
	{
		name: "svg",
		matches: (type) => type.includes("image/svg+xml"),
		extract: plainText,
	},
	{
		name: "xml",
		matches: (type) =>
			type.includes("xml") || type.includes("rss") || type.includes("atom"),
		extract: plainText,
	},
	{
		name: "markdown",
		matches: (type) => type.includes("markdown"),
		extract: markdownText,
	},
	{
		name: "json",
		matches: (type) =>
			type.includes("application/json") || type.includes("+json"),
		extract: jsonText,
	},
	{
		name: "yaml",
		matches: (type) => type.includes("yaml") || type.includes("x-yml"),
		extract: plainText,
	},
	{
		name: "csv",
		matches: (type) =>
			type.includes("text/csv") || type.includes("application/csv"),
		extract: plainText,
	},
	{
		name: "text",
		matches: (type) => type.startsWith("text/"),
		extract: plainText,
	},
	{
		name: "octet-stream",
		matches: (type) => type.includes("application/octet-stream"),
		accepts: looksTextual,
		extract: plainText,
		binary: "Binary content: application/octet-stream",
	},
	{
		name: "pdf",
		matches: (type) => type.includes("application/pdf"),
		binary: "Binary content: application/pdf",
	},
];

// API -------------------------------------------------------------------------

export function findContentHandler(
	contentType: string,
): ContentHandler | undefined {
	const type = contentType.trim().toLowerCase();

	return contentHandlers.find((handler) => handler.matches(type));
}

// content type

export function isSupportedContentType(contentType: string): boolean {
	const handler = findContentHandler(contentType);

	return Boolean(handler?.extract);
}

// extract content

export function extractContent(
	handler: ContentHandler,
	body: string,
): ExtractedContent {
	if (!handler.extract) throw new Error(BINARY_MESSAGE);
	if (handler.accepts && !handler.accepts(body))
		throw new Error(BINARY_MESSAGE);

	return handler.extract(body);
}
