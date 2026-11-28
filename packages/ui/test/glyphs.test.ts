// GLYPHS ----------------------------------------------------------------------

import assert from "node:assert";
import { describe, it } from "node:test";
import {
	ASCII_GLYPHS,
	detectGlyphSetName,
	getGlyphSet,
	UNICODE_GLYPHS,
} from "../src/glyphs.ts";

describe("glyphs", () => {
	it("honors an explicit case-insensitive glyph choice", () => {
		assert.strictEqual(detectGlyphSetName({ GAMA_GLYPHS: "ascii" }), "ascii");
		assert.strictEqual(
			detectGlyphSetName({ GAMA_GLYPHS: "UNICODE" }),
			"unicode",
		);
		assert.strictEqual(
			detectGlyphSetName({ GAMA_GLYPHS: "invalid" }),
			"unicode",
		);
	});

	it("falls back to ASCII for dumb and Linux terminals", () => {
		assert.strictEqual(detectGlyphSetName({ TERM: "dumb" }), "ascii");
		assert.strictEqual(detectGlyphSetName({ TERM: "linux" }), "ascii");
		assert.strictEqual(detectGlyphSetName({ TERM: "LINUX-16" }), "ascii");
	});

	it("uses locale precedence and requires UTF-8", () => {
		assert.strictEqual(detectGlyphSetName({ LANG: "C" }), "ascii");
		assert.strictEqual(
			detectGlyphSetName({ LANG: "en_US.UTF-8" }),
			"unicode",
		);
		assert.strictEqual(detectGlyphSetName({ LANG: "en_US.utf8" }), "unicode");
		assert.strictEqual(
			detectGlyphSetName({ LANG: "en_US.UTF-8", LC_ALL: "C" }),
			"ascii",
		);
		assert.strictEqual(
			detectGlyphSetName({ LANG: "C", LC_CTYPE: "en_US.UTF-8" }),
			"unicode",
		);
		assert.strictEqual(detectGlyphSetName({}), "unicode");
	});

	it("returns explicit and detected sets", () => {
		assert.strictEqual(getGlyphSet("ascii"), ASCII_GLYPHS);
		assert.strictEqual(getGlyphSet("unicode"), UNICODE_GLYPHS);
		const custom = { ...ASCII_GLYPHS, bullet: "@" };
		assert.strictEqual(getGlyphSet(custom), custom);
		assert.strictEqual(
			getGlyphSet(undefined, { TERM: "dumb" }),
			ASCII_GLYPHS,
		);
		assert.strictEqual(
			getGlyphSet(undefined, { LANG: "en_US.UTF-8" }),
			UNICODE_GLYPHS,
		);
	});

	it("keeps all glyph fields populated", () => {
		for (const set of [ASCII_GLYPHS, UNICODE_GLYPHS]) {
			for (const value of Object.values(set)) {
				assert.strictEqual(typeof value, "string");
				assert.ok(value.length > 0);
			}
		}
	});
});
