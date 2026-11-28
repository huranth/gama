// 6999 MODELS -----------------------------------------------------------------

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setKeybindings, type TUI } from "@huranth/gama-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Keymap } from "../../../src/core/hotkeys.ts";
import { AuthStorage } from "../../../src/core/vault.ts";
import { ModelSelectorComponent } from "../../../src/term/parts/model-selector.ts";
import { initTheme } from "../../../src/term/theme/theme.ts";
import { stripAnsi } from "../../../src/utils/ansi.ts";
import {
	createModelRegistry,
	getModelRuntime,
} from "../../model-run-test-utils.ts";

// observe refresh

function observeRefreshRender(): {
	tui: TUI;
	renderedAfterRefresh: Promise<void>;
} {
	let renderCount = 0;
	let resolveRefreshRender = () => {};
	const renderedAfterRefresh = new Promise<void>((resolve) => {
		resolveRefreshRender = resolve;
	});
	return {
		tui: {
			requestRender: () => {
				renderCount++;
				if (renderCount === 2) resolveRefreshRender();
			},
		} as unknown as TUI,
		renderedAfterRefresh,
	};
}

// models json

function modelsJson(provider: string, model: string): Record<string, unknown> {
	return {
		providers: {
			[provider]: {
				baseUrl: "https://example.test/v1",
				api: "openai-completions",
				apiKey: "test-key",
				models: [{ id: model }],
			},
		},
	};
}

describe("issue #6999 models.json hot reload", () => {
	let tempDir: string | undefined;

	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new Keymap());
	});

	afterEach(() => {
		if (tempDir) rmSync(tempDir, { recursive: true, force: true });
		tempDir = undefined;
	});

	it("reloads models.json when opening /model", async () => {
		tempDir = mkdtempSync(join(tmpdir(), "gama-models-json-hot-reload-"));
		const modelsPath = join(tempDir, "models.json");
		writeFileSync(
			modelsPath,
			JSON.stringify(modelsJson("old-provider", "old-model")),
		);
		const modelRuntime = getModelRuntime(
			await createModelRegistry(AuthStorage.inMemory(), modelsPath),
		);
		expect(modelRuntime.getModel("old-provider", "old-model")).toBeDefined();

		writeFileSync(
			modelsPath,
			JSON.stringify(modelsJson("new-provider", "new-model")),
		);
		const { tui, renderedAfterRefresh } = observeRefreshRender();
		const selector = new ModelSelectorComponent(
			tui,
			undefined,
			modelRuntime,
			[],
			() => {},
			() => {},
		);

		await renderedAfterRefresh;
		const available = modelRuntime
			.getAvailableSnapshot()
			.map((model) => `${model.provider}/${model.id}`);
		expect(available).toContain("new-provider/new-model");
		expect(available).not.toContain("old-provider/old-model");

		for (const char of "new-model") {
			selector.handleInput(char);
		}
		const rendered = stripAnsi(selector.render(120).join("\n"));
		expect(rendered).toContain("new-model");
		expect(rendered).not.toContain("old-model");
	});
});
