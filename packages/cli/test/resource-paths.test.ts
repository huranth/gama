// RESOURCE PATHS --------------------------------------------------------------

import { describe, expect, it } from "vitest";
import type { SourceInfo } from "../src/core/origin.ts";
import {
	formatDisplayPath,
	formatPathWithSource,
	getShortPath,
} from "../src/term/resource-paths.ts";

const evil = "evil\u009d0;PWN\u009c";

describe("resource paths", () => {
	it("strips terminal controls from displayed paths", () => {
		expect(formatDisplayPath(`/work/${evil}`)).not.toMatch(/[\u007f-\u009f]/);
		expect(formatDisplayPath(`/work/${evil}`)).toContain("evil");
		expect(getShortPath(`/work/${evil}/index.ts`)).not.toContain("PWN");
	});

	it("strips controls from package source labels", () => {
		const sourceInfo: SourceInfo = {
			path: "/work",
			source: `npm:${evil}`,
			scope: "project",
			origin: "top-level",
		};
		const rendered = formatPathWithSource(`/work/${evil}`, sourceInfo);

		expect(rendered).not.toContain("PWN");
		expect(rendered).not.toMatch(/[\u007f-\u009f]/);
	});
});
