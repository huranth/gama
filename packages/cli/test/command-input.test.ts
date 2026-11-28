// COMMAND INPUT ---------------------------------------------------------------

import { describe, expect, it, vi } from "vitest";
import { TermApp } from "../src/term/app.ts";
import { parseContextWindowInput } from "../src/term/commands.ts";

describe("parseContextWindowInput", () => {
	it("parses token counts and units", () => {
		expect(parseContextWindowInput("200000")).toBe(200_000);
		expect(parseContextWindowInput("1.5k")).toBe(1_500);
		expect(parseContextWindowInput("2m")).toBe(2_000_000);
	});

	it("rejects values that round to zero", () => {
		expect(parseContextWindowInput("0.0001k")).toBeUndefined();
	});

	it("rejects unsafe integers", () => {
		expect(parseContextWindowInput("9007199254740992")).toBeUndefined();
	});
});

describe("builtin command arguments", () => {
	it.each([
		["/stats extra", "Usage: /stats"],
		["/cache extra", "Usage: /cache"],
		["/warm extra", "Usage: /warm"],
		["/changelog extra", "Usage: /changelog"],
		["/update extra", "Usage: /update"],
	])("rejects extra arguments for %s", async (input, usage) => {
		const showWarning = vi.fn();
		const app = {
			editor: { setText: vi.fn() },
			showWarning,
		} as unknown as TermApp;

		const handled = await TermApp.prototype.routeBuiltinInput.call(
			app,
			input,
		);

		expect(handled).toBe(true);
		expect(showWarning).toHaveBeenCalledWith(usage);
	});
});

describe("routeBuiltinInput", () => {
	it("shows unexpected command failures", async () => {
		const showError = vi.fn();
		const app = {
			editor: { setText: vi.fn() },
			findExactModelMatch: vi.fn(async () => {
				throw new Error("lookup failed");
			}),
			showError,
		} as unknown as TermApp;

		const handled = await TermApp.prototype.routeBuiltinInput.call(
			app,
			"/model x",
		);

		expect(handled).toBe(true);
		expect(showError).toHaveBeenCalledWith("Command failed: lookup failed");
	});
});
