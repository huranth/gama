// BASH TIMEOUT ----------------------------------------------------------------

import { stripVTControlCharacters } from "node:util";
import type { Component } from "@huranth/gama-tui";
import { beforeAll, describe, expect, it } from "vitest";
import type { ToolRenderContext } from "../src/core/ext/types.ts";
import {
	createBashTool,
	createBashToolDefinition,
} from "../src/core/tools/bash.ts";
import { createShellRenderers } from "../src/core/tools/ui/bash.ts";
import { initTheme, theme } from "../src/term/theme/theme.ts";

// context

function context(args: Record<string, unknown>): ToolRenderContext {
	return {
		args,
		toolCallId: "call",
		invalidate: () => {},
		lastComponent: undefined,
		state: {},
		cwd: "/",
		executionStarted: true,
		argsComplete: true,
		isPartial: false,
		expanded: true,
		showImages: false,
		isError: false,
	} satisfies ToolRenderContext;
}

// render call

function renderCall(args: Record<string, unknown>): string {
	const renderers = createShellRenderers("$");
	const component = renderers.renderCall!(
		args as any,
		theme,
		context(args),
	) as Component;

	return stripVTControlCharacters(component.render(200).join("\n")).trim();
}

beforeAll(() => initTheme("dark"));

describe("bash timeout", () => {
	it("marks the timeout as required", () => {
		const definition = createBashToolDefinition(process.cwd());

		expect(definition.parameters.required).toContain("timeout");
	});

	it("refuses to run without a timeout", async () => {
		const tool = createBashTool(process.cwd());

		await expect(
			tool.execute("call", { command: "true" } as any),
		).rejects.toThrow(/No timeout[\s\S]*Pass timeout/);
	});

	it("shows the timeout beside the command", () => {
		expect(renderCall({ command: "npm run build", timeout: 300 })).toContain(
			"$ npm run build (timeout 300s)",
		);
	});
});
