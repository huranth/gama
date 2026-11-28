// TRUNCATE --------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	truncateHead,
	utf8ByteLength,
} from "../src/truncate.ts";

describe("utf8ByteLength", () => {
	it("counts ASCII and multibyte characters", () => {
		expect(utf8ByteLength("abc")).toBe(3);
		expect(utf8ByteLength("é")).toBe(2);
		expect(utf8ByteLength("€")).toBe(3);
		expect(utf8ByteLength("😀")).toBe(4);
		expect(utf8ByteLength("aé€😀")).toBe(10);
	});
});

describe("formatSize", () => {
	it("formats bytes, kilobytes, and megabytes", () => {
		expect(formatSize(0)).toBe("0B");
		expect(formatSize(1023)).toBe("1023B");
		expect(formatSize(1024)).toBe("1.0KB");
		expect(formatSize(1536)).toBe("1.5KB");
		expect(formatSize(1024 * 1024)).toBe("1.0MB");
	});
});

describe("truncateHead", () => {
	it("returns small content untouched", () => {
		const result = truncateHead("hello\nworld");

		expect(result).toMatchObject({
			content: "hello\nworld",
			truncated: false,
			truncatedBy: null,
			totalLines: 2,
			totalBytes: 11,
			outputLines: 2,
			outputBytes: 11,
			lastLinePartial: false,
			firstLineExceedsLimit: false,
		});
	});

	it("counts trailing newlines without adding a line", () => {
		expect(truncateHead("")).toMatchObject({
			totalLines: 0,
			totalBytes: 0,
			truncated: false,
		});
		expect(truncateHead("a\nb\n")).toMatchObject({
			totalLines: 2,
			totalBytes: 4,
		});
		expect(truncateHead("a\n\n")).toMatchObject({
			totalLines: 2,
			totalBytes: 3,
		});
	});

	it("truncates by line limit and keeps the head", () => {
		const result = truncateHead("one\ntwo\nthree", {
			maxLines: 2,
			maxBytes: 100,
		});

		expect(result).toMatchObject({
			content: "one\ntwo",
			truncated: true,
			truncatedBy: "lines",
			totalLines: 3,
			outputLines: 2,
			outputBytes: 7,
		});
	});

	it("truncates by byte limit", () => {
		const result = truncateHead("aa\nbb", { maxLines: 10, maxBytes: 2 });

		expect(result).toMatchObject({
			content: "aa",
			truncated: true,
			truncatedBy: "bytes",
			totalBytes: 5,
			outputLines: 1,
			outputBytes: 2,
			firstLineExceedsLimit: false,
		});
	});

	it("returns nothing when the first line alone exceeds the byte limit", () => {
		const result = truncateHead("abcdefgh", { maxBytes: 3 });

		expect(result).toMatchObject({
			content: "",
			truncated: true,
			truncatedBy: "bytes",
			outputLines: 0,
			outputBytes: 0,
			firstLineExceedsLimit: true,
		});
	});

	it("counts multibyte output correctly", () => {
		const result = truncateHead("é\né", { maxLines: 1, maxBytes: 100 });

		expect(result).toMatchObject({
			content: "é",
			totalBytes: 5,
			outputBytes: 2,
			truncatedBy: "lines",
		});
	});

	it("keeps nothing when maxLines is zero", () => {
		const result = truncateHead("a\nb", { maxLines: 0 });

		expect(result).toMatchObject({
			content: "",
			truncated: true,
			truncatedBy: "lines",
			totalLines: 2,
			outputLines: 0,
			outputBytes: 0,
		});
	});

	it("treats an exact fit as untruncated", () => {
		expect(truncateHead("a\nb", { maxLines: 2, maxBytes: 3 })).toMatchObject({
			content: "a\nb",
			truncated: false,
			truncatedBy: null,
		});
	});

	it("exposes defaults", () => {
		expect(DEFAULT_MAX_LINES).toBe(2000);
		expect(DEFAULT_MAX_BYTES).toBe(51200);
		const result = truncateHead("a");
		expect(result.maxLines).toBe(DEFAULT_MAX_LINES);
		expect(result.maxBytes).toBe(DEFAULT_MAX_BYTES);
	});
});
