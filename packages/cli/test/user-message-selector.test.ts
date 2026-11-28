// USER MESSAGE SELECTOR -------------------------------------------------------

import { setKeybindings } from "@huranth/gama-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Keymap } from "../src/core/hotkeys.ts";
import { UserMessageSelectorComponent } from "../src/term/parts/user-message-selector.ts";
import { initTheme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// messages

const messages = [
	{ id: "one", text: "first message" },
	{ id: "two", text: "second\nmessage" },
	{ id: "three", text: "third message" },
];

// selector

function selector(
	entries = messages,
	onSelect: (id: string) => void = () => {},
	onCancel: () => void = () => {},
	initialSelectedId?: string,
) {
	return new UserMessageSelectorComponent(
		entries,
		onSelect,
		onCancel,
		initialSelectedId,
	);
}

// render list

function renderList(component: UserMessageSelectorComponent): string[] {
	return component
		.getMessageList()
		.render(80)
		.map((line) => stripAnsi(line));
}

// selected line

function selectedLine(lines: string[]): string | undefined {
	return lines.find((line) => line.startsWith("> "));
}

// selected index

function selectedPosition(lines: string[]): string | undefined {
	const index = lines.findIndex((line) => line.startsWith("> "));
	const metadata = lines[index + 1];
	return metadata?.match(/Message (\d+) of/)?.[1];
}

describe("UserMessageSelectorComponent", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new Keymap());
	});

	it("renders an empty state", () => {
		vi.useFakeTimers();
		const onCancel = vi.fn();
		const component = selector([], () => {}, onCancel);

		expect(renderList(component)).toEqual(["  No user messages found"]);

		vi.advanceTimersByTime(100);
		expect(onCancel).toHaveBeenCalledOnce();
		vi.useRealTimers();
	});

	it("starts on the most recent message and normalizes text", () => {
		const lines = renderList(selector());
		const selected = selectedLine(lines);

		expect(selected).toContain("third message");
		expect(selectedPosition(lines)).toBe("3");
		expect(lines.join("\n")).toContain("second message");
	});

	it("moves up and down with wraparound", () => {
		const lines = renderList(selector());
		expect(selectedPosition(lines)).toBe("3");

		const component = selector();
		const list = component.getMessageList();
		list.handleInput("\x1b[A");
		expect(selectedPosition(renderList(component))).toBe("2");

		list.handleInput("\x1b[A");
		list.handleInput("\x1b[A");
		list.handleInput("\x1b[A");
		expect(selectedPosition(renderList(component))).toBe("2");
	});

	it("wraps downward from the last message to the first", () => {
		const component = selector();
		component.getMessageList().handleInput("\x1b[B");

		expect(selectedPosition(renderList(component))).toBe("1");
	});

	it("selects the highlighted message and cancels", () => {
		const selected: string[] = [];
		const onCancel = vi.fn();
		const component = selector(messages, (id) => selected.push(id), onCancel);
		const list = component.getMessageList();

		list.handleInput("\x1b[A");
		list.handleInput("\r");
		expect(selected).toEqual(["two"]);

		list.handleInput("\x1b");
		expect(onCancel).toHaveBeenCalledOnce();
	});

	it("honors an initial selection and falls back to the last message", () => {
		const initial = selector(
			messages,
			() => {},
			() => {},
			"one",
		);
		expect(selectedPosition(renderList(initial))).toBe("1");

		const fallback = selector(
			messages,
			() => {},
			() => {},
			"missing",
		);
		expect(selectedPosition(renderList(fallback))).toBe("3");
	});

	it("limits the visible window and reports scroll position", () => {
		const many = Array.from({ length: 12 }, (_, index) => ({
			id: `message-${index + 1}`,
			text: `message ${index + 1}`,
		}));
		const lines = renderList(selector(many));

		expect(lines.join("\n")).toContain("Message 12 of 12");
		expect(lines.join("\n")).not.toContain("Message 1 of 12");
		expect(lines.at(-1)).toContain("(12/12)");
		expect(lines).toHaveLength(31);
	});
});
