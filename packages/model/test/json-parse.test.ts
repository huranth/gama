// JSON PARSE ------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import {
	parseJsonWithRepair,
	parseStreamingJson,
	repairJson,
} from "../src/utils/json-parse.ts";

describe("parseJsonWithRepair", () => {
	it("parses valid JSON without changing it", () => {
		expect(parseJsonWithRepair<{ value: number }>('{"value":1}')).toEqual({
			value: 1,
		});
		expect(parseJsonWithRepair<string[]>('["a","b"]')).toEqual(["a", "b"]);
	});

	it("repairs invalid string escapes", () => {
		const parsed = parseJsonWithRepair<{ text: string }>(
			String.raw`{"text":"bad\q"}`,
		);

		expect(parsed.text).toBe(String.raw`bad\q`);
	});

	it("repairs raw control characters inside strings", () => {
		const text = '{"text":"line\nnext\ttab"}';

		expect(parseJsonWithRepair<{ text: string }>(text)).toEqual({
			text: "line\nnext\ttab",
		});
	});

	it("preserves valid escapes and unicode sequences", () => {
		const parsed = parseJsonWithRepair<{
			quoted: string;
			letter: string;
			slash: string;
		}>(String.raw`{"quoted":"say \"hi\"","letter":"\u0041","slash":"a\\b"}`);

		expect(parsed).toEqual({
			quoted: 'say "hi"',
			letter: "A",
			slash: "a\\b",
		});
	});

	it("throws the original error when repair cannot make valid JSON", () => {
		expect(() =>
			parseJsonWithRepair(String.raw`{"text":"bad\u12"}`),
		).toThrow();

		const original = new SyntaxError("broken");
		const parse = JSON.parse;
		JSON.parse = (() => {
			throw original;
		}) as typeof JSON.parse;
		try {
			expect(() => parseJsonWithRepair("{}")).toThrow(original);
		} finally {
			JSON.parse = parse;
		}
	});
});

describe("parseStreamingJson", () => {
	it("returns an empty object for missing or blank input", () => {
		expect(parseStreamingJson(undefined)).toEqual({});
		expect(parseStreamingJson("")).toEqual({});
		expect(parseStreamingJson("   ")).toEqual({});
	});

	it("parses complete and partial JSON", () => {
		expect(parseStreamingJson('{"value":1}')).toEqual({ value: 1 });
		expect(parseStreamingJson('{"value":1')).toEqual({ value: 1 });
		expect(parseStreamingJson("[1,2")).toEqual([1, 2]);
	});

	it("returns repaired partial content", () => {
		expect(parseStreamingJson(String.raw`{"text":"bad\q`)).toMatchObject({
			text: expect.stringContaining("bad"),
		});
	});

	it("returns the repaired value when it is at least as complete as the raw value", () => {
		const parsed = parseStreamingJson<Record<string, unknown>>(
			String.raw`{"text":"first\nsecond"}`,
		);

		expect(parsed).toEqual({ text: "first\nsecond" });
	});
});

describe("repairJson", () => {
	it("leaves valid JSON unchanged", () => {
		const json = String.raw`{"text":"ok\n\u0041","nested":[1,true,null]}`;

		expect(repairJson(json)).toBe(json);
	});

	it("doubles an invalid escape", () => {
		expect(repairJson(String.raw`{"text":"a\q"}`)).toBe(
			String.raw`{"text":"a\\q"}`,
		);
	});

	it("escapes every control character", () => {
		expect(repairJson('{"a":"\b\f\n\r\t"}')).toBe(
			String.raw`{"a":"\b\f\n\r\t"}`,
		);
		expect(repairJson('{"a":"\u0001"}')).toBe(String.raw`{"a":"\u0001"}`);
	});

	it("doubles a trailing backslash inside a string", () => {
		expect(repairJson('{"a":"text\\')).toBe('{"a":"text\\\\');
	});

	it("does not treat escaped quotes as closing quotes", () => {
		const json = String.raw`{"a":"say \"hi\"","b":1}`;

		expect(repairJson(json)).toBe(json);
	});

	it("leaves backslashes outside strings untouched", () => {
		expect(repairJson(String.raw`{"a":1}\n`)).toBe(String.raw`{"a":1}\n`);
	});
});
