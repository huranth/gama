// CRASH EXTENSION -------------------------------------------------------------

import { describe, expect, test } from "vitest";
import { formatCrashExtensionHint } from "../src/term/app.ts";

describe("formatCrashExtensionHint", () => {
	test("identifies extensions with frames in a crash stack", () => {
		expect(formatCrashExtensionHint(["npm:gama-observational-memory"])).toBe(
			"Extension may be involved, disable",
		);
		expect(formatCrashExtensionHint(undefined)).toBeUndefined();
	});

	test("pluralizes multiple extensions", () => {
		expect(formatCrashExtensionHint(["ext-a", "ext-b"])).toBe(
			"Extensions may be involved, disable",
		);
	});
});
