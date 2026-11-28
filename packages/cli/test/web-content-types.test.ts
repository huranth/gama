// WEB CONTENT TYPES -----------------------------------------------------------

import { describe, expect, it } from "vitest";
import {
	contentHandlers,
	extractContent,
	findContentHandler,
	isSupportedContentType,
} from "../src/core/tools/web/content-types.ts";

// handler

function handler(type: string) {
	const found = findContentHandler(type);
	if (!found) throw new Error(`Missing handler: ${type}`);
	return found;
}

describe("content type handlers", () => {
	it("matches case-insensitively and with parameters", () => {
		expect(handler("Text/HTML; charset=UTF-8").name).toBe("html");
		expect(handler("application/xhtml+xml").name).toBe("html");
		expect(handler("image/svg+xml").name).toBe("svg");
		expect(handler("application/atom+xml").name).toBe("xml");
		expect(handler("text/markdown").name).toBe("markdown");
		expect(handler("application/ld+json").name).toBe("json");
		expect(handler("text/plain").name).toBe("text");
		expect(handler("application/pdf").name).toBe("pdf");
		expect(findContentHandler("application/unknown")).toBeUndefined();
	});

	it("reports only handlers that can extract text", () => {
		expect(isSupportedContentType("text/plain")).toBe(true);
		expect(isSupportedContentType("application/json")).toBe(true);
		expect(isSupportedContentType("application/pdf")).toBe(false);
		expect(isSupportedContentType("application/unknown")).toBe(false);
		expect(contentHandlers).toHaveLength(10);
	});

	it("normalizes plain text", () => {
		expect(
			extractContent(handler("text/plain"), "  hello \r\n\r\n world  "),
		).toEqual({
			text: "hello\nworld",
			truncated: false,
		});
	});

	it("pretty-prints JSON and falls back to normalized text", () => {
		expect(extractContent(handler("application/json"), '{"a":1}')).toEqual({
			text: '{\n  "a": 1\n}',
			truncated: false,
		});
		expect(extractContent(handler("application/json"), "{")).toEqual({
			text: "{",
			truncated: false,
		});
	});

	it("extracts markdown frontmatter metadata", () => {
		const extracted = extractContent(
			handler("text/markdown"),
			'---\ntitle: "Hello"\ndescription: First page\n---\n\n# Heading\n\nBody',
		);

		expect(extracted).toMatchObject({
			title: "Hello",
			description: "First page",
			truncated: false,
		});
		expect(extracted.text).toContain("# Heading");
		expect(extracted.text).toContain("Body");
	});

	it("extracts readable HTML", () => {
		const extracted = extractContent(
			handler("text/html"),
			"<html><body><article><h1>Title</h1><p>This is the article body.</p></article></body></html>",
		);

		expect(extracted.truncated).toBe(false);
		expect(extracted.text).toContain("This is the article body.");
	});

	it("rejects binary octet streams and binary-only handlers", () => {
		expect(() =>
			extractContent(handler("application/octet-stream"), "\u0000\u0001raw"),
		).toThrow("Binary content");
		expect(() =>
			extractContent(handler("application/pdf"), "not text"),
		).toThrow("Binary content");
	});

	it("extracts textual octet streams", () => {
		expect(
			extractContent(handler("application/octet-stream"), "plain payload"),
		).toEqual({
			text: "plain payload",
			truncated: false,
		});
	});
});
