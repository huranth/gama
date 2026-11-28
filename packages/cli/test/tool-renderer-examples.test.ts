// TOOL RENDERER ---------------------------------------------------------------

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@huranth/gama-ai/compat";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ToolDefinition } from "../src/core/ext/types.ts";
import { createToolHtmlRenderer } from "../src/core/html/tool-renderer.ts";
import { createAgentSession } from "../src/core/kit.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SessionStore } from "../src/core/sessions.ts";
import { SettingsStore } from "../src/core/settings.ts";
import { withBuiltInRenderers } from "../src/core/tools/ui/index.ts";
import { initTheme, theme } from "../src/term/theme/theme.ts";

// CONSTANTS -------------------------------------------------------------------

const examplesDir = join(import.meta.dirname, "../examples/extensions");

// edit tool

function renderEditTool(
	definition: ToolDefinition,
	cwd: string,
): string | undefined {
	const renderer = createToolHtmlRenderer({
		getToolRenderers: (name) => withBuiltInRenderers(name, definition),
		theme,
		cwd,
		width: 40,
	});
	return renderer.renderCall("edit-shell-test", "edit", {
		path: "notes.txt",
		oldText: "before",
		newText: "after",
	});
}

describe("tool renderer examples", () => {
	let tempDir: string;
	let agentDir: string;

	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		tempDir = join(
			tmpdir(),
			`gama-tool-renderer-example-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	async function getSessionState(
		extensionPath: string | undefined,
		tools: string[],
	) {
		const settingsManager = SettingsStore.inMemory();
		const resourceLoader = new DefaultResourceLoader({
			cwd: tempDir,
			agentDir,
			settingsManager,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			additionalExtensionPaths: extensionPath ? [extensionPath] : [],
		});
		await resourceLoader.reload();
		expect(resourceLoader.getExtensions().errors).toEqual([]);
		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model: getModel("anthropic", "claude-sonnet-4-5"),
			settingsManager,
			sessionManager: SessionStore.inMemory(tempDir),
			resourceLoader,
			tools,
		});
		try {
			return {
				systemPrompt: session.systemPrompt,
				editToolDefinition: session.getToolDefinition("edit"),
			};
		} finally {
			session.dispose();
		}
	}

	it.each([
		{
			name: "built-in tool renderer",
			extensionPath: join(examplesDir, "built-in-tool-renderer.ts"),
			tools: ["read", "bash", "edit", "write"],
		},
		{
			name: "minimal mode",
			extensionPath: join(examplesDir, "minimal-mode.ts"),
			tools: ["read", "bash", "write", "edit", "find", "grep", "ls"],
		},
	])(
		"keeps the system prompt unchanged for the $name example",
		async ({ extensionPath, tools }) => {
			const baseline = await getSessionState(undefined, tools);
			const withRenderer = await getSessionState(extensionPath, tools);

			expect(withRenderer.systemPrompt).toBe(baseline.systemPrompt);
		},
	);

	it("keeps minimal mode's edit tool in the default shell", async () => {
		const minimalMode = await getSessionState(
			join(examplesDir, "minimal-mode.ts"),
			["edit"],
		);
		const editToolDefinition = minimalMode.editToolDefinition;
		if (!editToolDefinition)
			throw new Error("minimal mode did not register the edit tool");
		const { renderShell: _renderShell, ...defaultShellDefinition } =
			editToolDefinition;

		expect(renderEditTool(editToolDefinition, tempDir)).toEqual(
			renderEditTool(defaultShellDefinition, tempDir),
		);
	});
});
