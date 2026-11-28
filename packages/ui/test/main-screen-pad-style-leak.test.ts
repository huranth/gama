// MAIN SCREEN -----------------------------------------------------------------

import assert from "node:assert";
import { describe, it } from "node:test";
import type { Terminal as XtermTerminalType } from "@xterm/headless";
import { MainScreen } from "../src/main-screen.ts";
import type { Component, TUI } from "../src/screen.ts";
import { Text } from "../src/view/text.ts";
import { renderAndFlush, VirtualTerminal } from "./virtual-terminal.ts";

// struck columns

function struckColumns(terminal: VirtualTerminal, row: number): number[] {
	const xterm = (terminal as unknown as { xterm: XtermTerminalType }).xterm;
	const buffer = xterm.buffer.active;
	const line = buffer.getLine(buffer.viewportY + row);
	assert.ok(line, `Missing buffer line at row ${row}`);
	const columns: number[] = [];
	for (let column = 0; column < terminal.columns; column++) {
		if (line.getCell(column)?.isStrikethrough()) columns.push(column);
	}
	return columns;
}

// underlined columns

function underlinedColumns(terminal: VirtualTerminal, row: number): number[] {
	const xterm = (terminal as unknown as { xterm: XtermTerminalType }).xterm;
	const buffer = xterm.buffer.active;
	const line = buffer.getLine(buffer.viewportY + row);
	assert.ok(line, `Missing buffer line at row ${row}`);
	const columns: number[] = [];
	for (let column = 0; column < terminal.columns; column++) {
		if (line.getCell(column)?.isUnderline()) columns.push(column);
	}
	return columns;
}

// inverse columns

function inverseColumns(terminal: VirtualTerminal, row: number): number[] {
	const xterm = (terminal as unknown as { xterm: XtermTerminalType }).xterm;
	const buffer = xterm.buffer.active;
	const line = buffer.getLine(buffer.viewportY + row);
	assert.ok(line, `Missing buffer line at row ${row}`);
	const columns: number[] = [];
	for (let column = 0; column < terminal.columns; column++) {
		if (line.getCell(column)?.isInverse()) columns.push(column);
	}
	return columns;
}

// and flush

describe("TUI line padding", () => {
	it(
		"keeps a strike out of the card " + "fill after a failed command",
		async () => {
			const width = 40;
			const text = "  bash failed";
			const bg = "\x1b[48;2;51;44;45m";
			const line = `${bg}\x1b[9m${text}${" ".repeat(width - text.length)}\x1b[49m`;

			const terminal = new VirtualTerminal(width, 6);
			const tui: TUI = new MainScreen(terminal);
			tui.addChild(new StaticLines([line, "next row"]));
			tui.start();
			await renderAndFlush(tui, terminal);

			assert.deepStrictEqual(
				struckColumns(terminal, 0),
				Array.from({ length: text.length }, (_, i) => i),
			);
			assert.deepStrictEqual(struckColumns(terminal, 1), []);
			tui.stop();
		},
	);

	it("keeps the cursor cell after typed text", async () => {
		const width = 20;
		const line = `> a\x1b[7m \x1b[27m${" ".repeat(width - 5)}`;

		const terminal = new VirtualTerminal(width, 6);
		const tui: TUI = new MainScreen(terminal);
		tui.addChild(new StaticLines([line]));
		tui.start();
		await renderAndFlush(tui, terminal);

		assert.deepStrictEqual(inverseColumns(terminal, 0), [3]);
		tui.stop();
	});

	it(
		"keeps an underline out of the " + "padding after a clipped link",
		async () => {
			const width = 30;
			const text = "/tmp/some/file.ts";
			const line = `\x1b[4m${text}${" ".repeat(width - text.length)}\x1b[24m`;

			const terminal = new VirtualTerminal(width, 6);
			const tui: TUI = new MainScreen(terminal);
			tui.addChild(new StaticLines([line]));
			tui.start();
			await renderAndFlush(tui, terminal);

			assert.deepStrictEqual(
				underlinedColumns(terminal, 0),
				Array.from({ length: text.length }, (_, i) => i),
			);
			tui.stop();
		},
	);

	it(
		"keeps an underline out of the " + "fill when a line ends styled",
		async () => {
			const width = 30;
			const text = "styled tail";
			const line = `\x1b[4m${text}`;

			const terminal = new VirtualTerminal(width, 6);
			const tui: TUI = new MainScreen(terminal);
			tui.addChild(new Text(line, 0, 0));
			tui.start();
			await renderAndFlush(tui, terminal);

			const columns = underlinedColumns(terminal, 0);
			assert.ok(
				columns.every((column) => column < text.length),
				`underline reached into padding: ${columns.join(",")}`,
			);
			tui.stop();
		},
	);
});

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
