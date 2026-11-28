// TERM FOCUS ------------------------------------------------------------------

import type { Component, TUI, TuiMouseEvent } from "@huranth/gama-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { TermApp } from "../src/term/app.ts";
import { handleAgentSettled } from "../src/term/events.ts";
import { ActionsBlockComponent } from "../src/term/parts/actions.ts";
import { initTheme } from "../src/term/theme/theme.ts";

// make app

function makeApp(focused: Component | null, handViewId?: string) {
	const editor = {
		focused: false,
		handleInput: vi.fn(),
	} as unknown as Component;
	const setFocus = vi.fn();
	const mode = {
		editor,
		handViewId,
		agentRunStartedAt: undefined,
		agentRunAborted: false,
		settingsManager: { getNotifyOnTurnEnd: () => false },
		renderer: { getFocusedComponent: () => focused },
		ui: {
			setFocus,
			requestRender: vi.fn(),
			terminal: { write: vi.fn() },
		},
		checkShutdownRequested: vi.fn(async () => {}),
	} as unknown as TermApp;
	return { mode, editor, setFocus };
}

describe("agent settle focus", () => {
	beforeAll(() => initTheme("dark"));

	it("returns focus to the editor when a clickable row stole it", async () => {
		const { mode, editor, setFocus } = makeApp({} as Component);

		await handleAgentSettled(mode);

		expect(setFocus).toHaveBeenCalledWith(editor);
	});

	it("does not steal focus from a component that accepts input", async () => {
		const input = {
			focused: false,
			handleInput: vi.fn(),
		} as unknown as Component;
		const { mode, setFocus } = makeApp(input);

		await handleAgentSettled(mode);

		expect(setFocus).not.toHaveBeenCalled();
	});

	it("leaves hand-view focus alone", async () => {
		const { mode, setFocus } = makeApp({} as Component, "hand-1");

		await handleAgentSettled(mode);

		expect(setFocus).not.toHaveBeenCalled();
	});

	it("does not request focus from an Actions header click", () => {
		const actions = new ActionsBlockComponent({
			requestRender: () => {},
		} as unknown as TUI);
		const lines = actions.render(80);
		const row = lines.findIndex((line) => line.includes("Actions"));
		expect(row).toBeGreaterThanOrEqual(0);
		const event: TuiMouseEvent = {
			type: "click",
			button: "left",
			x: 2,
			y: row,
			screenX: 2,
			screenY: row,
			width: 80,
			height: lines.length,
			shift: false,
			alt: false,
			ctrl: false,
			clickCount: 1,
		};

		const result = actions.handleMouse?.(event);

		expect(result?.handled).toBe(true);
		expect(result?.focus).not.toBe(true);
	});
});
