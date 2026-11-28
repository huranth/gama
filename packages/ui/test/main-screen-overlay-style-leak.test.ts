// MAIN SCREEN -----------------------------------------------------------------

import assert from "node:assert";
import { describe, it } from "node:test";
import { MainScreen } from "../src/main-screen.ts";
import type { Component, TUI } from "../src/screen.ts";
import {
	getCellItalic,
	renderAndFlush,
	VirtualTerminal,
} from "./virtual-terminal.ts";

// static lines

class StaticLines implements Component {
	private readonly lines: string[];

	constructor(lines: string[]) {
		this.lines = lines;
	}

	render(): string[] {
		return this.lines;
	}

	invalidate(): void {}
}

// static overlay

class StaticOverlay implements Component {
	private readonly line: string;

	constructor(line: string) {
		this.line = line;
	}

	render(): string[] {
		return [this.line];
	}

	invalidate(): void {}
}

// cell italic

// and flush

describe("TUI overlay compositing", () => {
	it(
		"not leak styles when a trailing reset sits beyond the last " +
			"visible column (no overlay)",
		async () => {
			const width = 20;
			const baseLine = `\x1b[3m${"X".repeat(width)}\x1b[23m`;

			const terminal = new VirtualTerminal(width, 6);
			const tui: TUI = new MainScreen(terminal);
			tui.addChild(new StaticLines([baseLine, "INPUT"]));
			tui.start();
			await renderAndFlush(tui, terminal);
			assert.strictEqual(getCellItalic(terminal, 1, 0), 0);
			tui.stop();
		},
	);

	it(
		"not leak styles when overlay " + "slicing drops trailing SGR resets",
		async () => {
			const width = 20;
			const baseLine = `\x1b[3m${"X".repeat(width)}\x1b[23m`;

			const terminal = new VirtualTerminal(width, 6);
			const tui: TUI = new MainScreen(terminal);
			tui.addChild(new StaticLines([baseLine, "INPUT"]));

			tui.showOverlay(new StaticOverlay("OVR"), {
				row: 0,
				col: 5,
				width: 3,
			});
			tui.start();
			await renderAndFlush(tui, terminal);

			assert.strictEqual(getCellItalic(terminal, 1, 0), 0);
			tui.stop();
		},
	);
});
