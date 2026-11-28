// NOTICES ---------------------------------------------------------------------

import { describe, expect, test } from "vitest";
import { formatNotice } from "../src/core/notices.ts";

describe("formatNotice", () => {
	test("extracts the human message from a provider JSON body", () => {
		const notice = formatNotice(
			"Error: 400: " +
				'{"type":"invalid_request_error","code":"COMPATIBILITY_ERROR","message":"unsupport' +
				'ed:reasoning_content"}',
		);

		expect(notice).toBe("Unsupported:reasoning_content");
	});

	test(
		"keeps the provider's exact quota " + "detail and drops the raw body",
		() => {
			const notice = formatNotice(
				'429: {"message":"Your free allowance for \':free\' models is used ' +
					"up. It comes back on 17 " +
					"Nov 2026 at 00:57 " +
					'UTC.","type":"free_tier_limit_reached","code":"free_tier_limit_reached"}',
			);

			expect(notice).toBe(
				"Your free allowance for ':free' models is used up",
			);
			expect(notice).not.toContain("{");
			expect(notice).not.toContain("free_tier_limit_reached");
		},
	);

	test("preserves different provider wording without a canned summary", () => {
		expect(
			formatNotice(
				'429: {"message":"Project budget exhausted for workspace alpha"}',
			),
		).toBe("Project budget exhausted for workspace alpha");
	});

	test("redacts keys and bearer tokens", () => {
		const notice = formatNotice(
			"Request failed: Bearer sk-live-1234567890abcdef, " +
				"api_key=supersecretvalue",
		);

		expect(notice).not.toContain("sk-live");
		expect(notice).not.toContain("supersecretvalue");
		expect(notice).toContain("redacted");
	});

	test("keeps a bare provider field name", () => {
		expect(formatNotice("unsupported:reasoning_content")).toBe(
			"Unsupported:reasoning_content",
		);
		expect(formatNotice("unsupported: reasoning")).toBe(
			"Unsupported: reasoning",
		);
	});

	test("drops Windows paths and URLs", () => {
		const notice = formatNotice(
			"Failed to load models.json from " +
				"C:\\Users\\ToLiMan\\AppData\\Roaming\\npm\\node_modules\\x\\R" +
				"EADME.md",
		);

		expect(notice).not.toContain("C:\\");
		expect(notice).not.toContain("README");

		const withUrl = formatNotice(
			"Could not reach https://example.com/models today",
		);
		expect(withUrl).not.toContain("http");
	});

	test("collapses multi-line messages to one line", () => {
		const notice = formatNotice(
			"Could not read settings.\nCheck the file.\nMore detail.",
		);

		expect(notice).toBe("Could not read settings");
		expect(notice).not.toContain("\n");
	});

	test("keeps a complete short first sentence", () => {
		expect(formatNotice("Run failed. Press Esc to retry")).toBe("Run failed");
	});

	test("keeps the command in an actionable update warning", () => {
		const notice = formatNotice(
			"This installation is not writable. Run: npm install -g " +
				"@huranth/gama-harness",
		);

		expect(notice).toContain("npm install -g @huranth/gama-harness");
	});

	test("keeps an already capitalized message", () => {
		expect(formatNotice("No models available")).toBe("No models available");
	});

	test("capitalizes a lowercase message", () => {
		expect(formatNotice("no models available")).toBe("No models available");
	});

	test("falls back for empty input", () => {
		expect(formatNotice("")).toBe("Unknown error");
		expect(formatNotice("   ")).toBe("Unknown error");
	});

	test("always produces a short single line", () => {
		const notice = formatNotice(
			"The provider rejected the request because the account is not " +
				"entitled to this feature at this" +
				" time",
		);

		expect(notice.split("\n")).toHaveLength(1);
		expect(notice.length).toBeLessThanOrEqual(80);
		expect(notice[0]).toBe(notice[0]!.toUpperCase());
	});

	test("strips terminal controls from provider errors", () => {
		const notice = formatNotice(
			"401: Unauthorized \u001b]0;PWNED\u0007 \u009b2J boom",
		);

		expect(notice).toBe("Unauthorized boom");
		expect(notice).not.toMatch(/[\u001b\u007f-\u009f]/);
	});
});
