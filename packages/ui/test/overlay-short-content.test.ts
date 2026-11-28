// OVERLAY SHORT ---------------------------------------------------------------

import assert from "node:assert";
import { describe, it } from "node:test";
import { MainScreen } from "../src/main-screen.ts";
import type { Component, TUI } from "../src/screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

// simple content

class SimpleContent implements Component {
	private lines: string[];

	constructor(lines: string[]) {
		this.lines = lines;
	}

	render(): string[] {
		return this.lines;
	}
	invalidate() {}
}

// simple overlay

class SimpleOverlay implements Component {
	render(): string[] {
		return ["OVERLAY_TOP", "OVERLAY_MID", "OVERLAY_BOT"];
	}
	invalidate() {}
}

describe("TUI overlay with short content", () => {
	it(
		"render overlay when content is " + "shorter than terminal height",
		async () => {
			const terminal = new VirtualTerminal(80, 24);
			const tui: TUI = new MainScreen(terminal);

			tui.addChild(new SimpleContent(["Line 1", "Line 2", "Line 3"]));

			const overlay = new SimpleOverlay();
			tui.showOverlay(overlay);

			tui.start();
			await terminal.waitForRender();

			const viewport = terminal.getViewport();
			const hasOverlay = viewport.some((line) => line.includes("OVERLAY"));

			assert.ok(
				hasOverlay,
				"Overlay should be visible when content is shorter than terminal",
			);

			tui.stop();
		},
	);
});
