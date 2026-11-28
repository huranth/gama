// EDIT DIFF -------------------------------------------------------------------

import {
	fuzzyFindText,
	normalizeForFuzzyMatch,
	normalizeToLF,
	splitBom,
} from "@huranth/gama-ai/utils/edit-match";
import { describe, expect, it } from "vitest";
import {
	applyEditsToNormalizedContent,
	applyReplacementsPreservingUnchangedLines,
	detectLineEnding,
	generateDiffString,
	generateUnifiedPatch,
	restoreLineEndings,
} from "../src/ops/edit-diff.ts";

describe("edit text normalization", () => {
	it("normalizes and restores line endings", () => {
		expect(normalizeToLF("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
		expect(restoreLineEndings("a\nb", "\r\n")).toBe("a\r\nb");
		expect(restoreLineEndings("a\nb", "\n")).toBe("a\nb");
	});

	it("detects the first line ending", () => {
		expect(detectLineEnding("a\r\nb\n")).toBe("\r\n");
		expect(detectLineEnding("a\nb\r\n")).toBe("\n");
		expect(detectLineEnding("a\rb")).toBe("\n");
		expect(detectLineEnding("")).toBe("\n");
	});

	it("strips and reports a byte order mark", () => {
		expect(splitBom("\uFEFFhello")).toEqual({ bom: "\uFEFF", text: "hello" });
		expect(splitBom("hello")).toEqual({ bom: "", text: "hello" });
	});

	it("normalizes smart punctuation, widths, and trailing spaces", () => {
		expect(normalizeForFuzzyMatch("‘a’ “b” – c\u00A0d  \nﬁ")).toBe(
			"'a' \"b\" - c d\nfi",
		);
	});
});

describe("fuzzyFindText", () => {
	it("prefers an exact match", () => {
		const result = fuzzyFindText("hello world", "world");
		expect(result).toMatchObject({
			found: true,
			index: 6,
			matchLength: 5,
			usedFuzzyMatch: false,
			contentForReplacement: "hello world",
		});
	});

	it("falls back to a normalized match", () => {
		const result = fuzzyFindText("say ‘hi’  \nnext", "say 'hi'");
		expect(result).toMatchObject({
			found: true,
			index: 0,
			matchLength: 8,
			usedFuzzyMatch: true,
			contentForReplacement: "say 'hi'\nnext",
		});
	});

	it("reports a miss", () => {
		expect(fuzzyFindText("hello", "missing")).toMatchObject({
			found: false,
			index: -1,
			matchLength: 0,
			usedFuzzyMatch: false,
		});
	});
});

describe("applyEditsToNormalizedContent", () => {
	it("applies multiple non-overlapping edits", () => {
		const result = applyEditsToNormalizedContent(
			"one two three",
			[
				{ oldText: "one", newText: "1" },
				{ oldText: "three", newText: "3" },
			],
			"file.ts",
		);

		expect(result).toEqual({
			baseContent: "one two three",
			newContent: "1 two 3",
		});
	});

	it("normalizes CRLF edit text before matching", () => {
		const result = applyEditsToNormalizedContent(
			"a\nb",
			[{ oldText: "a\r\nb", newText: "c\r\nd" }],
			"file.ts",
		);

		expect(result.newContent).toBe("c\nd");
	});

	it("preserves untouched lines when a fuzzy match is used", () => {
		const result = applyEditsToNormalizedContent(
			"const a = 1;  \nsay ‘hi’\n",
			[{ oldText: "say 'hi'", newText: 'say "bye"' }],
			"file.ts",
		);

		expect(result.newContent).toBe('const a = 1;  \nsay "bye"\n');
	});

	it("rejects empty old text", () => {
		expect(() =>
			applyEditsToNormalizedContent(
				"content",
				[{ oldText: "", newText: "x" }],
				"file.ts",
			),
		).toThrow("Empty oldText: file.ts");
	});

	it("rejects missing, ambiguous, and overlapping edits", () => {
		expect(() =>
			applyEditsToNormalizedContent(
				"content",
				[{ oldText: "absent", newText: "x" }],
				"file.ts",
			),
		).toThrow("Edit missing: file.ts");

		expect(() =>
			applyEditsToNormalizedContent(
				"same same",
				[{ oldText: "same", newText: "x" }],
				"file.ts",
			),
		).toThrow("Ambiguous edit: file.ts");

		expect(() =>
			applyEditsToNormalizedContent(
				"abcd",
				[
					{ oldText: "abc", newText: "x" },
					{ oldText: "bcd", newText: "y" },
				],
				"file.ts",
			),
		).toThrow("Overlapping edits");
	});

	it("rejects edits that change nothing", () => {
		expect(() =>
			applyEditsToNormalizedContent(
				"content",
				[{ oldText: "content", newText: "content" }],
				"file.ts",
			),
		).toThrow("No changes: file.ts");
	});

	it("requires matching line counts for fuzzy replacement", () => {
		expect(() =>
			applyReplacementsPreservingUnchangedLines("a\nb", "a\nb\nc", [
				{ matchIndex: 0, matchLength: 1, newText: "x" },
			]),
		).toThrow("Line count differs");
	});
});

describe("diff rendering", () => {
	it("renders added and removed lines with first changed line", () => {
		const result = generateDiffString("a\nb\nc", "a\nB\nc");

		expect(result.firstChangedLine).toBe(2);
		expect(result.diff).toContain("-2 b");
		expect(result.diff).toContain("+2 B");
		expect(result.diff).not.toContain("...");
	});

	it("collapses long unchanged runs to context", () => {
		const oldText = ["one", "two", "three", "four", "five", "six"].join("\n");
		const newText = ["ONE", "two", "three", "four", "five", "six"].join("\n");
		const result = generateDiffString(oldText, newText, 2);

		expect(result.firstChangedLine).toBe(1);
		expect(result.diff).toContain("...");
		expect(result.diff).not.toContain("six");
	});

	it("returns no first line when nothing changed", () => {
		const result = generateDiffString("same", "same");
		expect(result.firstChangedLine).toBeUndefined();
		expect(result.diff).toBe("");
	});

	it("generates a unified patch with file headers", () => {
		const patch = generateUnifiedPatch("file.ts", "old", "new");
		expect(patch).toContain("--- file.ts");
		expect(patch).toContain("+++ file.ts");
		expect(patch).toContain("-old");
		expect(patch).toContain("+new");
	});
});
