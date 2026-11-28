// HANDS UI --------------------------------------------------------------------

import type { AssistantMessage } from "@huranth/gama-ai";
import {
	type Component,
	colorToRgb,
	type TUI,
	type TuiMouseEvent,
	visibleWidth,
} from "@huranth/gama-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { HandSnapshot, HandTranscriptItem } from "../src/core/hands.ts";
import type { TermApp } from "../src/term/app.ts";
import { isSilentTool } from "../src/term/chat.ts";
import {
	handleHandsFinished,
	handleHandsStarted,
	handleHandsUpdated,
} from "../src/term/hands.ts";
import { ActionsBlockComponent } from "../src/term/parts/actions.ts";
import { ActivityLineComponent } from "../src/term/parts/activity.ts";
import { AssistantMessageComponent } from "../src/term/parts/assistant-message.ts";
import { HandBackComponent } from "../src/term/parts/hand-back.ts";
import { HandCardComponent } from "../src/term/parts/hand-card.ts";
import {
	handSpotlightBg,
	handSpotlightColor,
	handStatusColor,
} from "../src/term/parts/hand-colors.ts";
import {
	fillHandLine,
	handBackgroundAnsi,
} from "../src/term/parts/hand-fill.ts";
import { HandGridComponent } from "../src/term/parts/hand-grid.ts";
import { HandViewComponent } from "../src/term/parts/hand-view.ts";
import { initTheme, theme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// CONSTANTS -------------------------------------------------------------------

const WIDTH = 80;

// click row

function clickRow(component: Component, marker: string): void {
	const lines = component.render(WIDTH);
	const row = lines.findIndex((line) => stripAnsi(line).includes(marker));
	expect(row).toBeGreaterThanOrEqual(0);
	const event: TuiMouseEvent = {
		type: "click",
		button: "left",
		x: 2,
		y: row,
		screenX: 2,
		screenY: row,
		width: WIDTH,
		height: lines.length,
		shift: false,
		alt: false,
		ctrl: false,
		clickCount: 1,
	};
	expect(component.handleMouse?.(event)?.handled).toBe(true);
}

// assistant

function assistant(text: string): HandTranscriptItem {
	const message = {
		role: "assistant",
		content: [{ type: "text", text }],
		stopReason: "end",
		timestamp: 0,
	} as unknown as AssistantMessage;
	return { role: "assistant", id: `a:${text}`, message };
}

// tool item

function toolItem(name: string): HandTranscriptItem {
	return {
		role: "tool",
		id: `${name}-1`,
		toolCallId: `call-${name}-1`,
		name,
		args: {},
		status: "success",
	};
}

// thinking assistant

function thinkingAssistant(
	text: string,
	streaming = false,
): HandTranscriptItem {
	const message = {
		role: "assistant",
		content: [{ type: "thinking", thinking: text }],
		stopReason: "stop",
		timestamp: streaming ? Date.now() : 1,
	} as unknown as AssistantMessage;
	return streaming
		? { role: "assistant", id: `a:${text}`, message, streaming: true }
		: { role: "assistant", id: `a:${text}`, message };
}

const runningHand: HandSnapshot = {
	id: "hand-1",
	index: 0,
	title: "Hand 1",
	kind: "builder",
	task: "check the login flow",
	status: "running",
	transcript: [assistant("I am checking it now")],
	startedAt: Date.now(),
};

describe("hand views", () => {
	beforeAll(() => initTheme("dark"));

	test("renders a compact clickable rectangle card", () => {
		let opened = false;
		const card = new HandCardComponent(runningHand, () => {
			opened = true;
		});

		const lines = card.render(WIDTH);
		const text = stripAnsi(lines.join("\n"));
		expect(lines).toHaveLength(5);
		expect(
			lines.every((line) => line.includes(theme.getBgAnsi("handBg"))),
		).toBe(true);
		expect(lines[0]).not.toContain("\x1b[53m");
		expect(lines[3]).toContain(theme.getBgAnsi("handChipBg"));
		expect(text).toContain("Hand 1");
		expect(text).toContain("Builder");
		expect(text).not.toContain("▕");
		expect(text).not.toContain("Running");
		expect(text).not.toContain("BUILDER");
		expect(text).not.toContain("◆");
		expect(text).not.toContain("◌");
		expect(text).not.toContain("show");
		expect(text).not.toContain("check the login flow");
		expect(text).not.toContain("I am checking it now");
		expect(visibleWidth(lines[0] ?? "")).toBe(80);
		expect(lines[0]?.startsWith(" ")).toBe(true);

		card.setSnapshot({
			...runningHand,
			kind: "scout",
			status: "done",
			transcript: [assistant("all checked")],
		});
		const updatedLines = card.render(WIDTH);
		const updated = stripAnsi(updatedLines.join("\n"));
		expect(updated).toContain("Scout");
		expect(stripAnsi(updatedLines[0] ?? "").trimEnd()).toBe("");
		expect(updated).not.toContain("▕");
		expect(updated).not.toContain("SCOUT");
		expect(updated).not.toContain("Done");
		expect(updated).not.toContain("all checked");

		clickRow(card, "Hand 1");
		expect(opened).toBe(true);
	});

	test("keeps the classic card background across every status", () => {
		for (const status of [
			"running",
			"done",
			"failed",
			"cancelled",
		] as const) {
			const card = new HandCardComponent(
				{ ...runningHand, status },
				() => {},
			);
			const lines = card.render(WIDTH);
			expect(
				lines.every((line) => line.includes(theme.getBgAnsi("handBg"))),
			).toBe(true);
		}
	});

	test("moves a green spotlight with the pointer on running cards", () => {
		const card = new HandCardComponent(runningHand, () => {});
		const base = theme.colors.handBg;
		const accent = handSpotlightColor("running");
		if (!accent) throw new Error("expected a running spotlight");

		card.setHover(14, 2);
		const center = handSpotlightBg(base, accent, { x: 13, y: 2 }, 13, 2);
		expect(card.render(WIDTH)[2]).toContain(handBackgroundAnsi(center));

		card.setHover(24, 3);
		expect(card.render(WIDTH)[3]).toContain(handBackgroundAnsi(center));
		expect(card.render(WIDTH)[2]).not.toContain(handBackgroundAnsi(center));
	});

	test("uses a red spotlight only for failed cards", () => {
		const base = theme.colors.handBg;
		const failedAccent = handSpotlightColor("failed");
		if (!failedAccent) throw new Error("expected a failed spotlight");

		const failed = new HandCardComponent(
			{ ...runningHand, status: "failed" },
			() => {},
		);
		failed.setHover(14, 2);
		const center = handSpotlightBg(
			base,
			failedAccent,
			{ x: 13, y: 2 },
			13,
			2,
		);
		expect(failed.render(WIDTH)[2]).toContain(handBackgroundAnsi(center));

		expect(handSpotlightColor("done")).toBeUndefined();
		expect(handSpotlightColor("cancelled")).toBeUndefined();
		const done = new HandCardComponent(
			{ ...runningHand, status: "done" },
			() => {},
		);
		done.setHover(14, 2);
		expect(done.render(WIDTH)[2]).not.toContain(handBackgroundAnsi(center));
	});

	test("forwards pointer movement and clears the spotlight on leave", () => {
		const grid = new HandGridComponent();
		grid.addCard(new HandCardComponent(runningHand, () => {}));
		const base = theme.colors.handBg;
		const accent = handSpotlightColor("running");
		if (!accent) throw new Error("expected a running spotlight");

		const move: TuiMouseEvent = {
			type: "move",
			button: "none",
			x: 14,
			y: 2,
			screenX: 14,
			screenY: 2,
			width: 96,
			height: 5,
			shift: false,
			alt: false,
			ctrl: false,
			clickCount: 0,
		};
		expect(grid.handleMouse?.(move)?.handled).toBe(true);
		const center = handSpotlightBg(base, accent, { x: 13, y: 2 }, 13, 2);
		expect(grid.render(96)[2]).toContain(handBackgroundAnsi(center));

		grid.handleMouse?.({ ...move, type: "leave" });
		expect(grid.render(96)[2]).not.toContain(handBackgroundAnsi(center));
	});

	test("uses vivid green running and red stopped status colors", () => {
		const running = handStatusColor("running");
		const stopped = handStatusColor("cancelled");
		if (typeof running === "string" || typeof stopped === "string") {
			throw new Error("expected derived status colors");
		}

		const run = colorToRgb(running);
		const stop = colorToRgb(stopped);
		expect(run.g - run.r).toBeGreaterThan(30);
		expect(run.g - run.b).toBeGreaterThan(50);
		expect(stop.r - stop.g).toBeGreaterThan(50);
		expect(stop.r - stop.b).toBeGreaterThan(50);
	});

	test("lays hand cards out in rows and wraps", () => {
		const grid = new HandGridComponent();
		const opened: number[] = [];
		for (let index = 0; index < 4; index++) {
			grid.addCard(
				new HandCardComponent(
					{
						...runningHand,
						id: `hand-${index}`,
						index,
						title: `Hand ${index + 1}`,
					},
					() => opened.push(index),
				),
			);
		}

		const lines = grid.render(96);
		const row = (start: number) =>
			stripAnsi(lines.slice(start, start + 5).join("\n"));
		expect(row(0)).toContain("Hand 1");
		expect(row(0)).toContain("Hand 2");
		expect(row(0)).toContain("Hand 3");
		expect(row(0)).not.toContain("Hand 4");
		expect(stripAnsi(lines[5] ?? "")).toBe("");
		expect(row(6)).toContain("Hand 4");

		const event: TuiMouseEvent = {
			type: "click",
			button: "left",
			x: 32,
			y: 2,
			screenX: 32,
			screenY: 2,
			width: 96,
			height: lines.length,
			shift: false,
			alt: false,
			ctrl: false,
			clickCount: 1,
		};
		grid.handleMouse?.(event);
		expect(opened).toEqual([1]);
	});

	test("shows only the failed hand's error in the hand view", () => {
		const view = new HandViewComponent({
			...runningHand,
			status: "failed",
			error: "model stopped",
			finishedAt: Date.now(),
		});

		const text = stripAnsi(view.render(WIDTH).join("\n"));
		expect(text).toContain("Model stopped");
		expect(text).not.toContain("Reason:");
		expect(text).not.toContain("Next:");
	});

	test("shows Aborted for a cancelled hand", () => {
		const view = new HandViewComponent({
			...runningHand,
			status: "cancelled",
			error: "Hand stopped",
			finishedAt: Date.now(),
		});

		const text = stripAnsi(view.render(WIDTH).join("\n"));
		expect(text).toContain("Aborted");
		expect(text).not.toContain("Hand stopped");
	});

	test(
		"does not repeat Aborted when the " +
			"cancelled message already shows it",
		() => {
			const aborted = assistant("stopped mid-thought");
			if (aborted.role !== "assistant")
				throw new Error("expected assistant");
			aborted.message = { ...aborted.message, stopReason: "aborted" };
			const view = new HandViewComponent({
				...runningHand,
				status: "cancelled",
				transcript: [aborted],
			});

			const text = stripAnsi(view.render(WIDTH).join("\n"));
			expect((text.match(/Aborted/g) ?? []).length).toBe(1);
		},
	);

	test(
		"shows one Aborted when a cancelled " + "message also has tool calls",
		() => {
			const aborted = assistant("stopped mid-thought");
			if (aborted.role !== "assistant")
				throw new Error("expected assistant");
			aborted.message = { ...aborted.message, stopReason: "aborted" };
			aborted.message.content.push({
				type: "toolCall",
				id: "tool-1",
				name: "read",
				arguments: { path: "file.txt" },
			});
			const view = new HandViewComponent({
				...runningHand,
				status: "cancelled",
				transcript: [aborted],
			});

			const text = stripAnsi(view.render(WIDTH).join("\n"));
			expect((text.match(/Aborted/g) ?? []).length).toBe(1);
		},
	);

	test("never puts a hand's final answer into the main chat", () => {
		const addChatChild = vi.fn();
		const mode = {
			handSnapshots: new Map(),
			handCards: new Map(),
			handToolBlocks: new Map(),
			handViewId: undefined,
			addChatChild,
			ui: { requestRender: () => {} },
		} as unknown as TermApp;
		const done = {
			...runningHand,
			status: "done" as const,
			transcript: [assistant("hand final answer")],
		};

		handleHandsUpdated(mode, { type: "hands_updated", hand: done });
		handleHandsFinished(mode, { type: "hands_finished", hands: [done] });

		expect(addChatChild).not.toHaveBeenCalled();
	});

	test("skips a redraw for transcript-only updates", () => {
		const requestRender = vi.fn();
		const setSnapshot = vi.fn().mockReturnValue(false);
		const mode = {
			handSnapshots: new Map([[runningHand.id, runningHand]]),
			handCards: new Map([[runningHand.id, { setSnapshot }]]),
			handToolBlocks: new Map(),
			handViewId: undefined,
			ui: { requestRender },
		} as unknown as TermApp;
		const next = { ...runningHand, transcript: [assistant("more detail")] };

		handleHandsUpdated(mode, { type: "hands_updated", hand: next });
		expect(mode.handSnapshots.get(runningHand.id)).toBe(next);
		expect(setSnapshot).toHaveBeenCalledWith(next);
		expect(requestRender).not.toHaveBeenCalled();

		setSnapshot.mockReturnValue(true);
		const done = { ...next, status: "done" as const };
		handleHandsUpdated(mode, { type: "hands_updated", hand: done });
		expect(setSnapshot).toHaveBeenCalledWith(done);
		expect(requestRender).toHaveBeenCalledOnce();
	});

	test("updates a card from the live mutable snapshot", () => {
		const hand = { ...runningHand };
		const card = new HandCardComponent(hand, () => {});
		const requestRender = vi.fn();
		const mode = {
			handSnapshots: new Map([[hand.id, hand]]),
			handCards: new Map([[hand.id, card]]),
			handToolBlocks: new Map(),
			handViewId: undefined,
			ui: { requestRender },
		} as unknown as TermApp;

		hand.status = "done";
		handleHandsUpdated(mode, { type: "hands_updated", hand });

		expect(card.setSnapshot(hand)).toBe(false);
		expect(requestRender).toHaveBeenCalledOnce();
	});

	test("reports a status change on the same card snapshot", () => {
		const hand = { ...runningHand };
		const card = new HandCardComponent(hand, () => {});

		expect(card.setSnapshot(hand)).toBe(false);
		hand.status = "done";
		expect(card.setSnapshot(hand)).toBe(true);
	});

	test("keeps the grid card current while a hand view is open", () => {
		const setSnapshot = vi.fn();
		const setViewSnapshot = vi.fn();
		const requestRender = vi.fn();
		const mode = {
			handSnapshots: new Map([[runningHand.id, runningHand]]),
			handCards: new Map([[runningHand.id, { setSnapshot }]]),
			handToolBlocks: new Map(),
			handViewId: runningHand.id,
			handViewComponent: { setSnapshot: setViewSnapshot },
			ui: { requestRender },
		} as unknown as TermApp;
		const done = { ...runningHand, status: "done" as const };

		handleHandsUpdated(mode, { type: "hands_updated", hand: done });

		expect(setSnapshot).toHaveBeenCalledWith(done);
		expect(setViewSnapshot).toHaveBeenCalledWith(done);
		expect(requestRender).toHaveBeenCalledOnce();
	});

	test("puts every hand batch inside the current Actions block", () => {
		const actions = new ActionsBlockComponent(
			{ requestRender: () => {} } as unknown as TUI,
			true,
		);
		const mode = {
			handGrid: undefined,
			handSnapshots: new Map(),
			handCards: new Map(),
			handToolBlocks: new Map(),
			currentActions: actions,
			ensureActions: () => {},
			openHand: () => {},
			ui: { invalidate: () => {}, requestRender: () => {} },
		} as unknown as TermApp;
		const event = (
			index: number,
		): Parameters<typeof handleHandsStarted>[1] => ({
			type: "hands_started",
			hands: [
				{
					...runningHand,
					id: `batch-${index}`,
					index,
					title: `Hand ${index + 1}`,
				},
			],
		});

		handleHandsStarted(mode, event(0));
		handleHandsStarted(mode, event(1));

		const text = stripAnsi(actions.render(WIDTH).join("\n"));
		expect(text).toContain("Hand 1");
		expect(text).toContain("Hand 2");
		expect(mode.handSnapshots.has("batch-0")).toBe(true);
		expect(mode.handSnapshots.has("batch-1")).toBe(true);
	});

	test("reports the tools a hand runs in the Actions summary", () => {
		const actions = new ActionsBlockComponent({
			requestRender: () => {},
		} as unknown as TUI);
		const mode = {
			handGrid: undefined,
			handSnapshots: new Map(),
			handCards: new Map(),
			handToolBlocks: new Map(),
			currentActions: actions,
			ensureActions: () => {},
			openHand: () => {},
			handViewId: undefined,
			ui: { invalidate: () => {}, requestRender: () => {} },
		} as unknown as TermApp;
		actions.add(
			new ActivityLineComponent({
				record: {
					toolCallId: "hands-1",
					name: "hands",
					args: {
						action: "start",
						hands: [{ kind: "builder" }, { kind: "builder" }],
					},
					status: "success",
					timestamp: Date.now(),
				},
			}),
		);

		handleHandsStarted(mode, {
			type: "hands_started",
			hands: [
				{ ...runningHand, id: "batch-0" },
				{ ...runningHand, id: "batch-1", title: "Hand 2" },
			],
		});
		expect(mode.handToolBlocks.get("batch-0")).toBe(actions);

		handleHandsUpdated(mode, {
			type: "hands_updated",
			hand: {
				...runningHand,
				id: "batch-0",
				transcript: [toolItem("bash"), toolItem("bash"), toolItem("read")],
			},
		});

		clickRow(actions, "Actions");
		const text = stripAnsi(actions.render(WIDTH).join("\n"));
		expect(text).toContain("Hands 2");
		expect(text).toContain("Bash 2");
		expect(text).toContain("Read 1");
	});

	test(
		"keeps cumulative hand tool counts " + "after the transcript shrinks",
		() => {
			const actions = new ActionsBlockComponent({
				requestRender: () => {},
			} as unknown as TUI);
			const mode = {
				handGrid: undefined,
				handSnapshots: new Map(),
				handCards: new Map(),
				handToolBlocks: new Map(),
				currentActions: actions,
				ensureActions: () => {},
				openHand: () => {},
				handViewId: undefined,
				ui: { invalidate: () => {}, requestRender: () => {} },
			} as unknown as TermApp;

			handleHandsStarted(mode, {
				type: "hands_started",
				hands: [{ ...runningHand, id: "batch-0", toolCounts: {} }],
			});
			handleHandsUpdated(mode, {
				type: "hands_updated",
				hand: {
					...runningHand,
					id: "batch-0",
					transcript: [toolItem("read")],
					toolCounts: { read: 62 },
				},
			});

			clickRow(actions, "Actions");
			expect(stripAnsi(actions.render(WIDTH).join("\n"))).toContain(
				"Read 62",
			);

			handleHandsUpdated(mode, {
				type: "hands_updated",
				hand: {
					...runningHand,
					id: "batch-0",
					transcript: [],
					toolCounts: { read: 62, bash: 3 },
				},
			});
			const text = stripAnsi(actions.render(WIDTH).join("\n"));
			expect(text).toContain("Read 62");
			expect(text).toContain("Bash 3");
		},
	);

	test("renders the hand's final answer below its own Actions block", () => {
		const final = assistant("hand final answer");
		const view = new HandViewComponent({
			...runningHand,
			status: "running",
			transcript: [toolItem("read"), final],
		});

		const lines = stripAnsi(view.render(WIDTH).join("\n")).split("\n");
		const actionsRow = lines.findIndex((line) => line.includes("Actions"));
		const finalRow = lines.findIndex((line) =>
			line.includes("hand final answer"),
		);

		expect(actionsRow).toBeGreaterThanOrEqual(0);
		expect(finalRow).toBeGreaterThan(actionsRow);
	});

	test(
		"keeps the last final answer when " + "a later message has no final text",
		() => {
			const view = new HandViewComponent({
				...runningHand,
				status: "running",
				transcript: [
					assistant("hand final answer"),
					thinkingAssistant("still thinking", true),
				],
			});

			const text = stripAnsi(view.render(WIDTH).join("\n"));
			expect(text).toContain("hand final answer");
		},
	);

	test("hides an intermediate hand answer when work follows", () => {
		const work: HandTranscriptItem = {
			role: "assistant",
			id: "a:work",
			message: {
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "call-read-1",
						name: "read",
						arguments: {},
					},
				],
				stopReason: "toolUse",
				timestamp: 1,
			} as unknown as AssistantMessage,
		};
		const view = new HandViewComponent({
			...runningHand,
			status: "running",
			transcript: [
				assistant("intermediate hand note"),
				work,
				toolItem("read"),
			],
		});

		let text = stripAnsi(view.render(WIDTH).join("\n"));
		expect(text).not.toContain("intermediate hand note");

		view.setSnapshot({
			...runningHand,
			status: "done",
			transcript: [
				assistant("intermediate hand note"),
				work,
				toolItem("read"),
				assistant("hand final answer"),
			],
		});
		text = stripAnsi(view.render(WIDTH).join("\n"));
		expect(text).toContain("hand final answer");
		expect(text).not.toContain("intermediate hand note");
	});

	test("reveals a hand's final answer after the hand finishes", () => {
		vi.useFakeTimers();
		try {
			const longFinal =
				"half an answer, still going and going well past one line of text " +
				"here";
			const partial = assistant(longFinal);
			if (partial.role === "assistant") partial.streaming = true;
			const view = new HandViewComponent({
				...runningHand,
				status: "running",
				transcript: [partial],
			});

			let text = stripAnsi(view.render(WIDTH).join("\n"));
			expect(text).not.toContain("half an answer");

			view.setSnapshot({
				...runningHand,
				status: "done",
				transcript: [assistant(longFinal)],
			});
			text = stripAnsi(view.render(WIDTH).join("\n"));
			expect(text).toContain("half an answer,");
			expect(text).not.toContain("past one line");

			vi.advanceTimersByTime(2000);
			text = stripAnsi(view.render(WIDTH).join("\n"));
			expect(text).toContain("past one line");
			expect(text.match(/half an answer/g)).toHaveLength(1);
			view.dispose();
		} finally {
			vi.useRealTimers();
		}
	});

	test("renders one Actions block for a hand with follow-up messages", () => {
		const view = new HandViewComponent({
			...runningHand,
			status: "running",
			transcript: [
				{ role: "user", id: "u:1", text: "first task" },
				toolItem("read"),
				{ role: "user", id: "u:2", text: "follow-up" },
				assistant("hand final answer"),
			],
		});

		const text = stripAnsi(view.render(WIDTH).join("\n"));
		expect(text.match(/Actions/g)).toHaveLength(1);
		expect(text).toContain("first task");
		expect(text).toContain("follow-up");
		expect(text).toContain("hand final answer");
	});

	test(
		"renders a read-only transcript " + "without a title or in-view back bar",
		() => {
			const view = new HandViewComponent({
				...runningHand,
				status: "done",
				result: "I am checking it now",
				finishedAt: Date.now(),
			});

			const text = stripAnsi(view.render(WIDTH).join("\n"));
			expect(text).not.toContain("Hand 1");
			expect(text).not.toContain("builder hand");
			expect(text).not.toContain("done");
			expect(text).toContain("check the login flow");
			expect(text).toContain("I am checking it now");
			expect(text).not.toContain("back to main chat");
		},
	);

	test(
		"renders the hand's title, agent " +
			"content, and explanation as written",
		() => {
			vi.useFakeTimers();
			try {
				const reply =
					"## Core map\n\nAgent content:\n```json\n" +
					'{"files":[{"path":"src/core/index.ts","purpose":"barrel","lines":9}]}\n```\n\n' +
					"Explanation:\nThe core is a thin barrel over the registry.";
				const view = new HandViewComponent({
					...runningHand,
					kind: "scout",
					status: "done",
					result: reply,
					transcript: [assistant(reply)],
				});

				vi.advanceTimersByTime(4000);
				const text = stripAnsi(view.render(WIDTH).join("\n"));
				expect(text).toContain("Core map");
				expect(text).toContain("Agent content:");
				expect(text).toContain("src/core/index.ts");
				expect(text).toContain("Explanation:");
				expect(text).toContain("thin barrel over the registry");
				view.dispose();
			} finally {
				vi.useRealTimers();
			}
		},
	);

	test("never renders hand thinking in the transcript or Actions", () => {
		const item = thinkingAssistant("deep thought", true);
		const view = new HandViewComponent({
			...runningHand,
			status: "running",
			transcript: [item],
		});

		let text = stripAnsi(view.render(WIDTH).join("\n"));
		expect(text).not.toContain("deep thought");
		expect(text).not.toContain("Thinking");
		expect(text).not.toContain("Thought");

		if (item.role === "assistant") {
			item.message.content.push({ type: "text", text: "final answer" });
		}
		view.setSnapshot({ ...runningHand, status: "done", transcript: [item] });
		text = stripAnsi(view.render(WIDTH).join("\n"));
		expect(text).toContain("final answer");
		expect(text).not.toContain("deep thought");
		expect(text).not.toContain("Thought");
	});

	test(
		"collapses tool calls into an " + "activity group, not raw arguments",
		() => {
			const view = new HandViewComponent({
				...runningHand,
				status: "done",
				transcript: [
					assistant("checking the index"),
					{
						role: "tool",
						id: "t:1",
						timestamp: 1,
						toolCallId: "tool-1",
						name: "read",
						args: { path: "notes/00-index.md" },
						status: "success",
						result: {
							content: [{ type: "text", text: "line one\nline two" }],
						},
					},
				],
			});

			const collapsed = stripAnsi(view.render(WIDTH).join("\n"));
			expect(collapsed).toMatch(/Worked \d+s/);
			expect(collapsed).toContain("checking the index");
			expect(collapsed).not.toContain("notes/00-index.md");

			view.setToolOutputExpanded(true);
			const expanded = stripAnsi(view.render(WIDTH).join("\n"));
			expect(expanded).toContain("notes/00-index.md");
			expect(expanded).toContain("2 lines");
			expect(expanded).not.toContain('{"path"');
			expect(expanded).not.toContain("↳");
		},
	);

	test("keeps one hand tool group across assistant turns", () => {
		const tool = (id: string, path: string) => ({
			role: "tool" as const,
			id,
			timestamp: 1,
			toolCallId: id,
			name: "read",
			args: { path },
			status: "success" as const,
			result: { content: [{ type: "text" as const, text: "one\ntwo" }] },
		});
		const view = new HandViewComponent({
			...runningHand,
			status: "done",
			transcript: [
				assistant("first pass"),
				tool("t:1", "notes/first.md"),
				assistant("second pass"),
				tool("t:2", "notes/second.md"),
			],
		});

		const collapsed = stripAnsi(view.render(WIDTH).join("\n"));
		expect(collapsed.match(/Worked \d+s/g)).toHaveLength(1);
		expect(collapsed).toContain("second pass");
		expect(collapsed).not.toContain("notes/first.md");

		view.setToolOutputExpanded(true);
		const expanded = stripAnsi(view.render(WIDTH).join("\n"));
		expect(expanded).not.toContain("first pass");
		expect(expanded).toContain("notes/first.md");
		expect(expanded).toContain("notes/second.md");
	});

	test(
		"shows cumulative tool counts when " + "the view opens after compaction",
		() => {
			const view = new HandViewComponent({
				...runningHand,
				status: "running",
				transcript: [toolItem("read")],
				toolCounts: { read: 62 },
			});

			clickRow(view, "Actions");
			expect(stripAnsi(view.render(WIDTH).join("\n"))).toContain("Read 62");
		},
	);

	test("fills the card background through padding", () => {
		const bg = theme.getBgAnsi("customMessageBg");
		const filled = fillHandLine(
			theme.fg("customMessageText", "Hand 1"),
			30,
			"customMessageBg",
		);
		expect(filled).toContain(`${bg}${" ".repeat(24)}\x1b[49m`);
	});

	test("renders a solid Back rectangle", () => {
		let wentBack = false;
		const back = new HandBackComponent(() => {
			wentBack = true;
		});

		const lines = back.render(WIDTH);
		const text = stripAnsi(lines.join("\n"));
		expect(lines).toHaveLength(3);
		expect(text).toContain("Back");
		expect(text).not.toContain("write back");
		expect(text).not.toContain("back to main chat");
		expect(
			lines.every((line) => line.includes(theme.getBgAnsi("selectedBg"))),
		).toBe(true);

		clickRow(back, "Back");
		expect(wentBack).toBe(true);
	});

	test("shows hand actions in the main transcript", () => {
		expect(isSilentTool("hands")).toBe(false);
	});

	test(
		"shows the open hand view's answer once it settles and keeps one " +
			"component",
		() => {
			vi.useFakeTimers();
			try {
				const settledAssistant = (
					id: string,
					text: string,
				): HandTranscriptItem => {
					const message = {
						role: "assistant",
						content: [{ type: "text", text }],
						stopReason: "stop",
						timestamp: 7,
					} as unknown as AssistantMessage;
					return { role: "assistant", id, message };
				};
				const findAssistant = (
					root: Component,
				): AssistantMessageComponent | undefined => {
					if (root instanceof AssistantMessageComponent) return root;
					const children =
						(root as { children?: Component[] }).children ?? [];
					for (const child of children) {
						const found = findAssistant(child);
						if (found) return found;
					}
					return undefined;
				};
				const longFinal =
					"checking the login flow and then some more text to push past one " +
					"line";

				const runningAssistant: HandTranscriptItem = {
					role: "assistant",
					id: "a:7:0",
					message: {
						role: "assistant",
						content: [{ type: "text", text: "checking" }],
						stopReason: "stop",
						timestamp: 7,
					} as unknown as AssistantMessage,
					streaming: true,
				};
				const view = new HandViewComponent({
					...runningHand,
					transcript: [runningAssistant],
				});
				expect(findAssistant(view)).toBeUndefined();
				expect(stripAnsi(view.render(WIDTH).join("\n"))).not.toContain(
					"checking",
				);

				view.setSnapshot({
					...runningHand,
					status: "done",
					transcript: [settledAssistant("a:7:0", longFinal)],
				});
				const first = findAssistant(view);
				expect(first).toBeDefined();
				let text = stripAnsi(view.render(WIDTH).join("\n"));
				expect(text).toContain("checking the login");
				expect(text).not.toContain("past one line");

				view.setSnapshot({
					...runningHand,
					status: "done",
					transcript: [settledAssistant("a:7:0", longFinal)],
				});
				expect(findAssistant(view)).toBe(first);

				vi.advanceTimersByTime(2000);
				text = stripAnsi(view.render(WIDTH).join("\n"));
				expect(text).toContain("past one line");
				expect(text.match(/checking the login/g)).toHaveLength(1);
				view.dispose();
			} finally {
				vi.useRealTimers();
			}
		},
	);

	test("keeps inline DSML out of a hand until it settles", () => {
		const markup = [
			"<| | DSLM | | calls>",
			'<| | DSLM | | invoke name="read">',
			'<| | DSLM | | parameter name="path" string="true">a.ts</ | | DSLM | ' +
				"| parameter>",
			"</ | | DSLM | | invoke>",
			"</ | | DSLM | | calls>",
		].join("\n");
		const item: HandTranscriptItem = {
			role: "assistant",
			id: "a:dsml",
			message: {
				role: "assistant",
				content: [{ type: "text", text: `Hand result.\n${markup}` }],
				stopReason: "stop",
				timestamp: 7,
			} as unknown as AssistantMessage,
			streaming: true,
		};
		const view = new HandViewComponent({
			...runningHand,
			status: "running",
			transcript: [item],
		});

		let text = stripAnsi(view.render(WIDTH).join("\n"));
		expect(text).not.toContain("Hand result");
		expect(text).not.toContain("DSLM");

		view.setSnapshot({
			...runningHand,
			status: "done",
			transcript: [{ ...item, streaming: false }],
		});
		text = stripAnsi(view.render(WIDTH).join("\n"));
		expect(text).toContain("Hand result.");
		expect(text).not.toContain("DSLM");
		expect(text).not.toContain("invoke");
		view.dispose();
	});
});
