// 3217 SCOPED -----------------------------------------------------------------

import { setKeybindings, type TUI } from "@huranth/gama-tui";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { Keymap } from "../../../src/core/hotkeys.ts";
import { ModelSelectorComponent } from "../../../src/term/parts/model-selector.ts";
import { ScopedModelsSelectorComponent } from "../../../src/term/parts/scoped-models-selector.ts";
import { initTheme } from "../../../src/term/theme/theme.ts";
import { stripAnsi } from "../../../src/utils/ansi.ts";
import { createHarness, type Harness } from "../harness.ts";

// fake tui

function createFakeTui(): TUI {
	return {
		requestRender: () => {},
	} as unknown as TUI;
}

describe("issue #3217 scoped model ordering", () => {
	const harnesses: Harness[] = [];

	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new Keymap());
	});

	afterEach(() => {
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
	});

	it(
		"propagates reordered scoped " + "models back to the session state",
		async () => {
			const harness = await createHarness({
				models: [
					{ id: "faux-1", name: "One", reasoning: true },
					{ id: "faux-2", name: "Two", reasoning: true },
					{ id: "faux-3", name: "Three", reasoning: true },
				],
			});
			harnesses.push(harness);

			const orderedIds = harness.models.map(
				(model) => `${model.provider}/${model.id}`,
			);
			const changes: Array<string[] | null> = [];
			const selector = new ScopedModelsSelectorComponent(
				{
					allModels: [...harness.models],
					enabledModelIds: orderedIds,
				},
				{
					onChange: (enabledModelIds) => {
						changes.push(enabledModelIds);
					},
					onPersist: () => {},
					onCancel: () => {},
				},
			);

			selector.handleInput("\x1b[1;3B");

			expect(changes).toEqual([
				[orderedIds[1], orderedIds[0], orderedIds[2]],
			]);
		},
	);

	it("preserves scoped model order in the /model scoped tab", async () => {
		const harness = await createHarness({
			models: [
				{ id: "faux-1", name: "One", reasoning: true },
				{ id: "faux-2", name: "Two", reasoning: true },
				{ id: "faux-3", name: "Three", reasoning: true },
			],
		});
		harnesses.push(harness);

		const modelOne = harness.getModel("faux-1")!;
		const modelTwo = harness.getModel("faux-2")!;
		const modelThree = harness.getModel("faux-3")!;
		const selector = new ModelSelectorComponent(
			createFakeTui(),
			modelOne,
			harness.session.modelRuntime,
			[{ model: modelTwo }, { model: modelOne }, { model: modelThree }],
			() => {},
			() => {},
		);

		await vi.waitFor(() => {
			const rendered = stripAnsi(selector.render(120).join("\n"));
			expect(rendered).not.toContain("Refreshing");
			expect(rendered).toContain(modelOne.id);
		});

		// biome-ignore lint/complexity/useLiteralKeys: private field
		const orderedIds = selector["filteredModels"].map((item) => item.id);

		expect(orderedIds).toEqual([modelTwo.id, modelOne.id, modelThree.id]);
	});
});
