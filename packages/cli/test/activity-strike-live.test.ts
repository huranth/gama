// ACTIVITY STRIKE -------------------------------------------------------------

import type { Component, TUI } from "@huranth/gama-tui";
import type { Terminal as XtermTerminalType } from "@xterm/headless";
import { describe, expect, it } from "vitest";
import { MainScreen } from "../../ui/src/main-screen.ts";
import { VirtualTerminal } from "../../ui/test/virtual-terminal.ts";
import { ActivityLineComponent } from "../src/term/parts/activity.ts";
import { initTheme } from "../src/term/theme/theme.ts";

// CONSTANTS -------------------------------------------------------------------

const command = [
	"printf 'export const x = missingSymbol + 1;\\n' > /tmp/undef.ts",
	"npx tsc --noEmit --strict /tmp/undef.ts 2>&1 | tail -n 5",
	'echo "exit=$?"',
].join("\n");

const output =
	"=== 1: self-SIGKILL, reported through the shell ===\nnode exited with " +
	"1\nexit=1";

// bash card

function failedBashCard(expanded = false): ActivityLineComponent {
	const card = new ActivityLineComponent({
		record: {
			toolCallId: "failed-bash",
			name: "bash",
			args: { command },
			status: "error",
			timestamp: Date.now() - 30_000,
			result: { content: [{ type: "text", text: output }] },
		},
	});
	card.setExpanded(expanded);
	return card;
}

// render card

async function renderCard(width: number, height: number, expanded = false) {
	const terminal = new VirtualTerminal(width, height);
	const tui: TUI = new MainScreen(terminal);
	tui.addChild(new Wrapper(failedBashCard(expanded)));
	tui.start();
	tui.requestRender(true);
	await new Promise<void>((resolve) => process.nextTick(resolve));
	await terminal.waitForRender();
	return { terminal, tui };
}

// rows of

function rowsOf(
	terminal: VirtualTerminal,
): Array<{ text: string; struck: number[] }> {
	const xterm = (terminal as unknown as { xterm: XtermTerminalType }).xterm;
	const buffer = xterm.buffer.active;
	const rows: Array<{ text: string; struck: number[] }> = [];
	for (let row = 0; row < terminal.rows; row++) {
		const line = buffer.getLine(buffer.viewportY + row);
		let text = "";
		const struck: number[] = [];
		for (let column = 0; column < terminal.columns; column++) {
			const cell = line?.getCell(column);
			text += cell?.getChars() || " ";
			if (cell?.isStrikethrough()) struck.push(column);
		}
		rows.push({ text, struck });
	}
	return rows;
}

// wrapper

class Wrapper implements Component {
	private readonly inner: Component;

	constructor(inner: Component) {
		this.inner = inner;
	}

	render(width: number): string[] {
		return this.inner.render(width);
	}

	invalidate(): void {}
}

describe("failed command card", () => {
	initTheme("dark");

	it("shows the exact command without failure wording", async () => {
		const { terminal, tui } = await renderCard(80, 30);
		const screen = rowsOf(terminal)
			.map((row) => row.text)
			.join("\n");

		expect(screen).toContain("bash printf 'export const");
		expect(screen).not.toContain("failed to run");
		expect(screen).not.toContain("node exited with 1");
		tui.stop();
	});

	it("draws no strikethrough on the failed card", async () => {
		const { terminal, tui } = await renderCard(80, 30);

		for (const row of rowsOf(terminal)) {
			expect(row.struck).toHaveLength(0);
		}

		tui.stop();
	});

	it("keeps the captured output visible under the command", async () => {
		const { terminal, tui } = await renderCard(80, 30, true);
		const screen = rowsOf(terminal)
			.map((row) => row.text)
			.join("\n");

		expect(screen).toContain("node exited with 1");
		expect(screen).toContain("self-SIGKILL");

		tui.stop();
	});
});
