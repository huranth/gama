// CUSTOM ENTRY ----------------------------------------------------------------

import { Text } from "@huranth/gama-tui";
import { describe, expect, it, vi } from "vitest";
import type {
	EntryRenderer,
	EntryRenderOptions,
} from "../src/core/ext/types.ts";
import type { CustomEntry } from "../src/core/sessions.ts";
import { CustomEntryComponent } from "../src/term/parts/custom-entry.ts";
import { initTheme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// entry

const entry = {
	type: "custom",
	customType: "demo",
	data: { value: 1 },
	timestamp: 0,
} as unknown as CustomEntry<unknown>;

// render

function render(component: CustomEntryComponent): string {
	return component.render(80).map(stripAnsi).join("\n");
}

describe("CustomEntryComponent", () => {
	it("passes expansion state to the renderer and rebuilds on change", () => {
		initTheme("dark");
		const options: EntryRenderOptions[] = [];
		const renderer: EntryRenderer = (_entry, current) => {
			options.push(current);
			return new Text(current.expanded ? "expanded" : "collapsed");
		};
		const component = new CustomEntryComponent(entry, renderer);

		expect(component.hasContent()).toBe(true);
		expect(render(component)).toContain("collapsed");
		expect(options).toEqual([{ expanded: false }]);

		component.setExpanded(true);
		expect(render(component)).toContain("expanded");
		expect(options).toEqual([{ expanded: false }, { expanded: true }]);

		component.setExpanded(true);
		expect(options).toHaveLength(2);

		component.setExpanded(false);
		expect(options).toHaveLength(3);
		expect(options.at(-1)).toEqual({ expanded: false });
	});

	it("rebuilds on invalidate", () => {
		initTheme("dark");
		const renderer = vi.fn<EntryRenderer>(() => new Text("content"));
		const component = new CustomEntryComponent(entry, renderer);

		component.invalidate();

		expect(renderer).toHaveBeenCalledTimes(2);
	});

	it("reports no content when the renderer returns nothing", () => {
		initTheme("dark");
		const component = new CustomEntryComponent(entry, () => undefined);

		expect(component.hasContent()).toBe(false);
		expect(render(component)).toBe("");
	});

	it("shows a fallback when the renderer throws", () => {
		initTheme("dark");
		const component = new CustomEntryComponent(entry, () => {
			throw new Error("boom");
		});
		const output = render(component);

		expect(component.hasContent()).toBe(true);
		expect(output).toContain("[demo] renderer failed: boom");
	});
});
