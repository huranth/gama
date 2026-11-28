// OPEN BROWSER ----------------------------------------------------------------

import { beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock("node:child_process", () => ({ spawn: spawnMock }));

import { openBrowser } from "../src/utils/open-browser.ts";

// TESTS -----------------------------------------------------------------------
describe("openBrowser", () => {
	beforeEach(() => {
		spawnMock.mockReset();
		spawnMock.mockReturnValue({ on: () => ({ unref: () => {} }) });
	});

	it("blocks unsafe link protocols", () => {
		for (const target of [
			"file:///etc/passwd",
			"javascript:alert(1)",
			"data:text/html,x",
		]) {
			openBrowser(target);
		}

		expect(spawnMock).not.toHaveBeenCalled();
	});

	it("opens web links", () => {
		openBrowser("https://example.com");

		expect(spawnMock).toHaveBeenCalledTimes(1);
		expect(spawnMock.mock.calls[0]?.[1]).toContain("https://example.com");
	});
});
