// THINKING VISIBILITY ---------------------------------------------------------

import type { AssistantMessage } from "@huranth/gama-ai";
import { Container, type TUI } from "@huranth/gama-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { TermApp } from "../src/term/app.ts";
import {
	toggleThinkingBlockVisibility,
	updateThinkingBlockVisibility,
} from "../src/term/commands.ts";
import { ActionsBlockComponent } from "../src/term/parts/actions.ts";
import { AssistantMessageComponent } from "../src/term/parts/assistant-message.ts";
import { initTheme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// thinking

function thinking(text: string): AssistantMessageComponent {
	const message = {
		role: "assistant",
		content: [{ type: "thinking", thinking: text }],
		stopReason: "stop",
		timestamp: 0,
	} as unknown as AssistantMessage;

	return new AssistantMessageComponent(
		message,
		false,
		undefined,
		"Thinking",
		1,
		[],
		undefined,
		undefined,
		false,
		"thinkingOnly",
	);
}

const plain = (component: { render(width: number): string[] }) =>
	stripAnsi(component.render(80).join("\n"));

describe("thinking visibility", () => {
	beforeAll(() => initTheme("dark"));

	it("updates every thought nested in Actions and the hand view", () => {
		const actions = new ActionsBlockComponent(
			{ requestRender: () => {} } as unknown as TUI,
			true,
		);
		actions.add(thinking("first thought"));
		actions.add(thinking("second thought"));
		const chat = new Container();
		chat.addChild(actions);
		const setHandThinking = vi.fn();

		const mode = {
			chatContainer: chat,
			hideThinkingBlock: true,
			handViewComponent: { setHideThinkingBlock: setHandThinking },
			ui: { requestRender: () => {} },
		} as unknown as TermApp;

		updateThinkingBlockVisibility(mode);

		expect(plain(actions)).not.toContain("first thought");
		expect(plain(actions)).not.toContain("second thought");
		expect(setHandThinking).toHaveBeenCalledWith(true);

		mode.hideThinkingBlock = false;
		updateThinkingBlockVisibility(mode);

		expect(plain(actions)).toContain("first thought");
		expect(plain(actions)).toContain("second thought");
		expect(setHandThinking).toHaveBeenLastCalledWith(false);
	});

	it("persists the toggle so the last choice survives restarts", () => {
		const setHideThinkingBlock = vi.fn();
		const update = vi.fn();
		const mode = {
			hideThinkingBlock: false,
			settingsManager: { setHideThinkingBlock },
			updateThinkingBlockVisibility: update,
		} as unknown as TermApp;

		toggleThinkingBlockVisibility(mode);

		expect(mode.hideThinkingBlock).toBe(true);
		expect(setHideThinkingBlock).toHaveBeenCalledWith(true);
		expect(update).toHaveBeenCalledOnce();
	});
});
