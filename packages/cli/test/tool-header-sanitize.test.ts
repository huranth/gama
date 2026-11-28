// TOOL HEADER -----------------------------------------------------------------

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { editRenderers } from "../src/core/tools/ui/edit.ts";
import { withBuiltInRenderers } from "../src/core/tools/ui/index.ts";
import { readRenderers } from "../src/core/tools/ui/read.ts";
import { webfetchRenderers } from "../src/core/tools/ui/web.ts";
import { renderDiff } from "../src/term/parts/diff.ts";
import { initTheme } from "../src/term/theme/theme.ts";

initTheme("dark");

// theme stub

const theme = new Proxy(
	{},
	{
		get:
			() =>
			(...args: unknown[]) =>
				args[args.length - 1],
	},
);

// TESTS -----------------------------------------------------------------------
describe("tool header sanitization", () => {
	it("strips terminal control sequences from built-in tool arguments", () => {
		const renderers = withBuiltInRenderers("read", readRenderers)!;
		const args = { file_path: "src/x\u001b]52;c;cHduZWQ=\u0007.ts" };
		const component = renderers.renderCall!(
			args,
			theme as never,
			{
				cwd: "/work",
				state: {},
			} as never,
		);

		const rendered = component.render(80).join("\n");

		expect(rendered).not.toContain("\u001b");
		expect(rendered).not.toContain("]52;");
		expect(rendered).toContain("src/x.ts");
	});

	it("strips 8-bit control sequences from built-in tool arguments", () => {
		const renderers = withBuiltInRenderers("read", readRenderers)!;
		const args = { file_path: "src/x\u009d52;c;cHduZWQ=\u009c.ts" };
		const component = renderers.renderCall!(
			args,
			theme as never,
			{
				cwd: "/work",
				state: {},
			} as never,
		);

		const rendered = component.render(80).join("\n");

		expect(rendered).not.toMatch(/[\u007f-\u009f]/);
		expect(rendered).toContain("src/x.ts");
	});

	it("keeps edit inputs intact for the diff preview", () => {
		let seen: { file_path?: string; oldText?: string } | undefined;
		const definition = {
			renderCall: (args: { file_path?: string; oldText?: string }) => {
				seen = args;
				return { render: () => [] } as never;
			},
		};
		const renderers = withBuiltInRenderers("edit", definition as never)!;
		const args = {
			file_path: "/work/a\u009d0;title\u009c.ts",
			oldText: "a\u001b]0;title\u0007b",
			newText: "c",
		};

		renderers.renderCall!(
			args,
			theme as never,
			{ cwd: "/work", state: {} } as never,
		);

		expect(seen?.file_path).toBe(args.file_path);
		expect(seen?.oldText).toBe(args.oldText);
	});

	it("previews edits with control bytes without a missing-text error", async () => {
		const dir = mkdtempSync(join(tmpdir(), "gama-edit-sanitize-"));
		const file = join(dir, "evil.txt");
		const oldText = "ok\nabc\u001bdef";
		writeFileSync(file, `${oldText}\n`, "utf8");

		try {
			const renderers = withBuiltInRenderers("edit", editRenderers)!;
			const args = {
				file_path: file,
				oldText,
				newText: `${oldText} changed`,
			};
			const context = {
				cwd: dir,
				state: {},
				argsComplete: true,
				invalidate: () => {},
			};
			const component = renderers.renderCall!(
				args,
				theme as never,
				context as never,
			);

			await new Promise((resolve) => setTimeout(resolve, 100));
			renderers.renderCall!(args, theme as never, context as never);

			const rendered = component.render(120).join("\n");
			expect(rendered).not.toContain("Text missing");
			expect(rendered).toContain("abc");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("strips terminal controls from diff content", () => {
		const rendered = renderDiff(
			"--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new \u009d0;PWN\u009c text\u001b]0;T\u0007\n",
		);

		expect(rendered).not.toContain("PWN");
		expect(rendered).not.toMatch(/[\u0090\u0098\u009d-\u009f]/);
	});

	it("strips terminal controls from fetch titles", () => {
		const result = {
			content: [],
			details: { title: "x\u009d0;PWN\u009c", totalChars: 2 },
		};
		const component = webfetchRenderers.renderResult!(
			result,
			{ expanded: false } as never,
			theme as never,
			{ state: {} } as never,
		);
		const rendered = component.render(80).join("\n");

		expect(rendered).not.toContain("PWN");
		expect(rendered).not.toMatch(/[\u007f-\u009f]/);
	});
});
