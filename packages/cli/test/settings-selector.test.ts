// SETTINGS SELECTOR -----------------------------------------------------------

import { type SettingsList, setKeybindings } from "@huranth/gama-tui";
import chalk from "chalk";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { Keymap } from "../src/core/hotkeys.ts";
import {
	type SettingsCallbacks,
	type SettingsConfig,
	SettingsSelectorComponent,
} from "../src/term/parts/settings-selector.ts";
import { initTheme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

describe("SettingsSelectorComponent", () => {
	let harness: Harness | undefined;

	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new Keymap());
	});

	beforeEach(() => {
		chalk.level = 3;
	});

	afterEach(() => {
		chalk.level = 0;
		harness?.cleanup();
		harness = undefined;
	});

	function getSelectedLabel(list: SettingsList): string {
		const highlighted = list
			.render(120)
			.find((line) => line.includes("\x1b[48;") || line.includes("\x1b[7m"));
		return stripAnsi(highlighted ?? "").trim();
	}

	it("cycles through fullscreen settings", () => {
		const onExitOutputChange = vi.fn();
		const onScrollbarChange = vi.fn();
		const onCopyOnSelectChange = vi.fn();
		const onWheelScrollLinesChange = vi.fn();
		const config = {
			fullscreenExitOutput: "transcript",
			fullscreenScrollbar: "auto",
			fullscreenCopyOnSelect: true,
			fullscreenWheelScrollLines: 7,
			warnings: {},
			defaultModel: "not set",
			availableDefaultModels: [],
			availableThinkingLevels: [],
			modelThinkingLevels: {},
			availableThemes: [],
		} as unknown as SettingsConfig;
		const callbacks = {
			onFullscreenExitOutputChange: onExitOutputChange,
			onFullscreenScrollbarChange: onScrollbarChange,
			onFullscreenCopyOnSelectChange: onCopyOnSelectChange,
			onFullscreenWheelScrollLinesChange: onWheelScrollLinesChange,
		} as unknown as SettingsCallbacks;

		const cycle = (label: string, count: number) => {
			const list = new SettingsSelectorComponent(
				config,
				callbacks,
			).getSettingsList();
			for (const character of label) {
				list.handleInput(character);
			}
			for (let i = 0; i < count; i++) {
				list.handleInput("\r");
			}
		};

		cycle("Fullscreen exit output", 2);
		expect(onExitOutputChange.mock.calls.flat()).toEqual([
			"resume-hint",
			"transcript",
		]);
		cycle("Fullscreen scrollbar", 3);
		expect(onScrollbarChange.mock.calls.flat()).toEqual([
			"always",
			"hidden",
			"auto",
		]);
		cycle("Fullscreen copy on select", 2);
		expect(onCopyOnSelectChange.mock.calls.flat()).toEqual([false, true]);
		cycle("Fullscreen wheel scrolling", 3);
		expect(onWheelScrollLinesChange.mock.calls.flat()).toEqual([
			10,
			"auto",
			1,
		]);
	});

	it("toggles the turn bell", () => {
		const onNotifyOnTurnEndChange = vi.fn();
		const config = {
			notifyOnTurnEnd: true,
			warnings: {},
			defaultModel: "not set",
			availableDefaultModels: [],
			availableThinkingLevels: [],
			modelThinkingLevels: {},
			availableThemes: [],
		} as unknown as SettingsConfig;
		const callbacks = {
			onNotifyOnTurnEndChange,
		} as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(
			config,
			callbacks,
		).getSettingsList();

		for (const character of "Turn bell") {
			list.handleInput(character);
		}
		list.handleInput("\r");
		expect(onNotifyOnTurnEndChange).toHaveBeenCalledWith(false);
	});

	it("keeps the configured fixed theme marked while browsing", () => {
		const config = {
			defaultModel: "not set",
			availableDefaultModels: [],
			modelThinkingLevels: {},
			currentTheme: "dark",
			terminalTheme: "dark",
			availableThemes: ["system", "dark", "light"],
			warnings: {},
		} as unknown as SettingsConfig;
		const callbacks = {
			onThemePreview: vi.fn(),
			onCancel: () => {},
		} as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(
			config,
			callbacks,
		).getSettingsList();

		list.selectItem("theme");
		list.handleInput("\r");
		let output = stripAnsi(list.render(120).join("\n"));
		expect(output).toMatch(/system/);
		expect(output).toContain("Theme from terminal colors");
		expect(output).toContain("automatic");
		expect(getSelectedLabel(list)).toBe("dark");

		list.handleInput("\x1b[B");
		output = stripAnsi(list.render(120).join("\n"));
		expect(getSelectedLabel(list)).toBe("light");
	});

	it("keeps a configured automatic theme marked while browsing", () => {
		const config = {
			defaultModel: "not set",
			availableDefaultModels: [],
			modelThinkingLevels: {},
			currentTheme: "light/dark",
			terminalTheme: "dark",
			availableThemes: ["dark", "light", "other"],
			warnings: {},
		} as unknown as SettingsConfig;
		const callbacks = {
			onThemePreview: vi.fn(),
			onCancel: () => {},
		} as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(
			config,
			callbacks,
		).getSettingsList();

		list.selectItem("theme");
		list.handleInput("\r");
		list.handleInput("\r");
		let output = stripAnsi(list.render(120).join("\n"));
		expect(getSelectedLabel(list)).toBe("light");

		list.handleInput("\x1b[B");
		output = stripAnsi(list.render(120).join("\n"));
		expect(output).toContain("light");
		expect(getSelectedLabel(list)).toBe("other");
	});

	it(
		"keeps the configured per-model " +
			"thinking level marked while browsing",
		async () => {
			harness = await createHarness({
				models: [{ id: "thinking-model", reasoning: true }],
			});
			const model = harness.getModel("thinking-model")!;
			const modelKey = `${model.provider}/${model.id}`;
			const config = {
				defaultModel: modelKey,
				availableDefaultModels: [model],
				thinkingLevel: "high",
				modelThinkingLevels: { [modelKey]: "medium" },
			} as unknown as SettingsConfig;
			const callbacks = {
				onCancel: () => {},
			} as unknown as SettingsCallbacks;
			const list = new SettingsSelectorComponent(
				config,
				callbacks,
			).getSettingsList();

			list.selectItem("model-thinking");
			list.handleInput("\r");
			list.handleInput("\r");

			let output = stripAnsi(list.render(120).join("\n"));
			expect(output).toContain("(clear override)");
			expect(output).toContain("pushing");
			expect(getSelectedLabel(list)).toMatch(/^medium\b/);

			list.handleInput("\x1b[B");
			output = stripAnsi(list.render(120).join("\n"));
			expect(getSelectedLabel(list)).toMatch(/^high\b/);
		},
	);
});
