// SHELL SANITIZE --------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { sanitizeBinaryOutput } from "../src/utils/shell.ts";

describe("sanitizeBinaryOutput", () => {
	it("drops 8-bit control strings", () => {
		expect(sanitizeBinaryOutput("a\u0090dcs\u009cb")).toBe("ab");
		expect(sanitizeBinaryOutput("a\u0098sos\u0007b")).toBe("ab");
		expect(sanitizeBinaryOutput("a\u009dosc\u009cb")).toBe("ab");
		expect(sanitizeBinaryOutput("a\u009epm\u001b\\b")).toBe("ab");
		expect(sanitizeBinaryOutput("a\u009fapc\u009cb")).toBe("ab");
		expect(sanitizeBinaryOutput("a\u009dunterminated")).toBe("a");
	});
});
