// TOOL META -------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { getToolMeta, registerToolMeta } from "../src/core/tools/meta.ts";

describe("getToolMeta", () => {
	it("returns metadata for a built-in tool", () => {
		expect(getToolMeta("read")?.kind).toBe("reading");
	});

	it("ignores inherited object properties", () => {
		expect(getToolMeta("toString")).toBeUndefined();
		expect(getToolMeta("constructor")).toBeUndefined();
		expect(getToolMeta("__proto__")).toBeUndefined();
	});

	it("prefers a registered override", () => {
		registerToolMeta({
			name: "custom_tool",
			kind: "editing",
			verbs: { running: "editing", done: "edited" },
		});

		expect(getToolMeta("custom_tool")?.kind).toBe("editing");
	});
});
