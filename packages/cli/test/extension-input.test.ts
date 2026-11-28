// EXTENSION INPUT -------------------------------------------------------------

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
import { Keymap } from "../src/core/hotkeys.ts";
import { ExtensionInputComponent } from "../src/term/parts/extension-input.ts";
import { initTheme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// render

function render(component: ExtensionInputComponent): string {
	return component.render(80).map(stripAnsi).join("\n");
}

describe("ExtensionInputComponent", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new Keymap());
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("renders the title and description", () => {
		const component = new ExtensionInputComponent(
			"Name",
			"placeholder",
			() => {},
			() => {},
			{
				description: "Enter a value",
			},
		);
		const output = render(component);

		expect(output).toContain("Name");
		expect(output).toContain("Enter a value");
	});

	it("submits the initial value on confirm", () => {
		const submitted: string[] = [];
		const component = new ExtensionInputComponent(
			"Name",
			undefined,
			(value) => submitted.push(value),
			() => {},
			{ initialValue: "seed" },
		);

		component.handleInput("\r");

		expect(submitted).toEqual(["seed"]);
	});

	it("submits typed input on newline and cancels on escape", () => {
		const submitted: string[] = [];
		const onCancel = vi.fn();
		const component = new ExtensionInputComponent(
			"Name",
			undefined,
			(value) => submitted.push(value),
			onCancel,
		);

		component.handleInput("x");
		component.handleInput("\n");
		component.handleInput("\x1b");

		expect(submitted).toEqual(["x"]);
		expect(onCancel).toHaveBeenCalledOnce();
	});

	it("tracks focus on the inner input", () => {
		const component = new ExtensionInputComponent(
			"Name",
			undefined,
			() => {},
			() => {},
		);

		expect(component.focused).toBe(false);
		component.focused = true;
		expect(component.focused).toBe(true);
	});

	it("counts down and expires", () => {
		vi.useFakeTimers();
		const onCancel = vi.fn();
		const requestRender = vi.fn();
		const component = new ExtensionInputComponent(
			"Name",
			undefined,
			() => {},
			onCancel,
			{
				timeout: 2000,
				tui: { requestRender } as unknown as TUI,
			},
		);

		expect(render(component)).toContain("(2s)");

		vi.advanceTimersByTime(1000);
		expect(render(component)).toContain("(1s)");
		expect(requestRender).toHaveBeenCalled();

		vi.advanceTimersByTime(1000);
		expect(onCancel).toHaveBeenCalledOnce();
		component.dispose();
	});

	it("disposes the countdown without expiring", () => {
		vi.useFakeTimers();
		const onCancel = vi.fn();
		const component = new ExtensionInputComponent(
			"Name",
			undefined,
			() => {},
			onCancel,
			{
				timeout: 2000,
				tui: { requestRender: () => {} } as unknown as TUI,
			},
		);

		component.dispose();
		vi.advanceTimersByTime(5000);

		expect(onCancel).not.toHaveBeenCalled();
	});
});
