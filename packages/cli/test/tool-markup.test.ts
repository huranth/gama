// TOOL MARKUP -----------------------------------------------------------------

import { describe, expect, test } from "vitest";
import { stripToolCallMarkup } from "../src/utils/tool-markup.ts";

const spacedDsml = [
	"<| | DSLM | | calls>",
	'<| | DSLM | | invoke name="bash">',
	'<| | DSLM | | parameter name="command" string="true">ls -1</ | | DSLM | | parameter>',
	'<| | DSLM | | parameter name="timeout" string="false">15</ | | DSLM | | parameter>',
	"</ | | DSLM | | invoke>",
	"</ | | DSLM | | calls>",
].join("\n");

describe("stripToolCallMarkup", () => {
	test("removes a DeepSeek DSML call block with its payload", () => {
		const raw =
			'<|DSML|tool_calls>\n<|DSML|invoke name="final">\n' +
			'<|DSML|parameter name="claims">{"claims":[]}</|DSML|parameter>\n' +
			"</|DSML|invoke>\n</|DSML|tool_calls>";

		const cleaned = stripToolCallMarkup(raw);

		expect(cleaned).toBe("");
	});

	test("removes the spaced DSML shape from the transcript", () => {
		expect(stripToolCallMarkup(spacedDsml)).toBe("");
	});

	test("keeps prose around a removed block", () => {
		const cleaned = stripToolCallMarkup(`before\n${spacedDsml}\nafter`);

		expect(cleaned).toContain("before");
		expect(cleaned).toContain("after");
		expect(cleaned).not.toContain("DSLM");
		expect(cleaned).not.toContain("invoke");
	});

	test("removes fullwidth DSML blocks", () => {
		const raw =
			'<｜DSML｜tool_calls>\n<｜DSML｜invoke name="read">\n' +
			'<｜DSML｜parameter name="path">a.ts</｜DSML｜parameter>\n' +
			"</｜DSML｜invoke>\n</｜DSML｜tool_calls>";

		expect(stripToolCallMarkup(raw)).toBe("");
	});

	test("removes a bare DSML invoke when the wrapper is missing", () => {
		const raw =
			'<|DSML|invoke name="read">\n' +
			'<|DSML|parameter name="path">a.ts</|DSML|parameter>\n' +
			"</|DSML|invoke>";

		expect(stripToolCallMarkup(raw)).toBe("");
	});

	test("removes Kimi K2 tool-call sections", () => {
		const raw =
			"<|tool_calls_section_begin|><|tool_call_begin|>" +
			'functions.read:0<|tool_call_argument_begin|>{"path":"a.ts"}' +
			"<|tool_call_end|><|tool_calls_section_end|>";

		expect(stripToolCallMarkup(raw)).toBe("");
	});

	test("removes an antml invoke block", () => {
		const raw =
			'<antml:function_calls><antml:invoke name="read">' +
			'<antml:parameter name="path">a.ts</antml:parameter>' +
			"</antml:invoke></antml:function_calls>";

		expect(stripToolCallMarkup(raw)).toBe("");
	});

	test("removes an unterminated block from a streamed tail", () => {
		const raw =
			'answer <|DSML|invoke name="bash">\n<|DSML|parameter name="command">ls';

		expect(stripToolCallMarkup(raw)).toBe("answer ");
	});

	test("leaves ordinary model text alone", () => {
		expect(stripToolCallMarkup("a < b and c | d > e")).toBe(
			"a < b and c | d > e",
		);
	});
});
