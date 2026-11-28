// ACTIVITY --------------------------------------------------------------------

import type { AssistantMessage } from "@huranth/gama-ai";
import type { TUI, TuiMouseEvent } from "@huranth/gama-tui";
import chalk from "chalk";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { READ_BEFORE_CHANGE_MESSAGE } from "../src/core/tools/file-read-tracker.ts";
import { ActionsBlockComponent } from "../src/term/parts/actions.ts";
import {
	ActivityLineComponent,
	type ActivityRecord,
	activityKind,
	activityTargetPath,
	formatActivityLine,
} from "../src/term/parts/activity.ts";
import { AssistantMessageComponent } from "../src/term/parts/assistant-message.ts";
import { initTheme, theme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// tui

function tui(rows = 18): { ui: TUI; requestRender: ReturnType<typeof vi.fn> } {
	const requestRender = vi.fn();
	return {
		ui: { terminal: { rows }, requestRender } as unknown as TUI,
		requestRender,
	};
}

// record

function record(
	toolCallId: string,
	overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
	return {
		toolCallId,
		name: "read",
		args: { path: `src/${toolCallId}.ts` },
		status: "running",
		timestamp: Date.now() - 30_000,
		...overrides,
	};
}

// mouse

function mouse(type: TuiMouseEvent["type"], y: number, x = 1): TuiMouseEvent {
	return { ...click(y, x), type, button: "none" };
}

// click

function click(y: number, x = 1): TuiMouseEvent {
	return {
		type: "click",
		button: "left",
		x,
		y,
		screenX: x,
		screenY: y,
		width: 80,
		height: 18,
		shift: false,
		alt: false,
		ctrl: false,
	};
}

// CONSTANTS -------------------------------------------------------------------

const plain = (lines: string[]) => lines.map(stripAnsi).join("\n");

describe("ActionsBlockComponent", () => {
	beforeAll(() => initTheme("dark"));

	it("opens a tool summary first and details after Show more", () => {
		const { ui } = tui();
		const block = new ActionsBlockComponent(ui);
		block.add(
			new ActivityLineComponent({
				record: record("one", {
					name: "bash",
					args: { command: "npm test" },
					status: "success",
				}),
				cwd: () => process.cwd(),
			}),
		);

		expect(plain(block.render(80))).toContain("Actions");
		expect(plain(block.render(80))).not.toContain("npm test");

		const header = block
			.render(80)
			.findIndex((line) => stripAnsi(line).includes("Actions"));
		expect(header).toBeGreaterThanOrEqual(0);
		expect(block.handleMouse(click(header, 2))?.handled).toBe(true);
		expect(plain(block.render(80))).toContain("Show more");
		expect(plain(block.render(80))).toContain("Bash 1");
		expect(plain(block.render(80))).not.toContain("npm test");

		const more = block
			.render(80)
			.findIndex((line) => stripAnsi(line).includes("Show more"));
		expect(more).toBeGreaterThanOrEqual(0);
		expect(block.handleMouse(click(more, 2))?.handled).toBe(true);
		expect(plain(block.render(80))).toContain("bash npm test");
		expect(plain(block.render(80))).not.toContain("Show less");
	});

	it("keeps the real start time across a retry", () => {
		const { ui } = tui();
		const block = new ActionsBlockComponent(ui, false, 1_000);

		block.setFinished(true, 301_000);
		expect(plain(block.render(80))).toContain("Stopped 5m");

		block.resume();
		expect(plain(block.render(80))).toContain("Actions");

		block.setFinished(false, 366_000);
		expect(plain(block.render(80))).toContain("Worked 6m 5s");
	});

	it("labels a provider error as failed rather than stopped", () => {
		const { ui } = tui();
		const block = new ActionsBlockComponent(ui, false, 1_000);

		block.setFinished(true, 61_000, true);

		expect(plain(block.render(80))).toContain("Failed 1m");
		expect(plain(block.render(80))).not.toContain("Stopped");
	});

	it(
		"uses a compact header, then the " + "arrow and bottom-right Show more",
		() => {
			const { ui } = tui();
			const block = new ActionsBlockComponent(ui);

			const closed = block.render(80).map(stripAnsi);
			const header = closed.findIndex((line) => line.includes("Actions"));
			expect(header).toBeGreaterThanOrEqual(0);
			expect(closed[header]?.trimEnd()).toHaveLength(11);
			expect(closed[header]?.trim()).toContain("Actions");
			expect(closed[header]?.trim()).toContain("▼");

			expect(block.handleMouse(click(header, 2))?.handled).toBe(true);

			const open = block.render(80).map(stripAnsi);
			expect(open.join("\n")).toContain("▲");
			expect(open[header]?.trimEnd()).toHaveLength(78);
			expect(open.at(-1)?.trimEnd().endsWith("Show more")).toBe(true);
			expect(open.join("\n")).not.toContain("Show less");

			expect(block.handleMouse(click(header, 2))?.handled).toBe(true);
			const closedAgain = block.render(80).map(stripAnsi);
			expect(closedAgain[header]?.trimEnd()).toHaveLength(11);
			expect(closedAgain.join("\n")).toContain("▼");
			expect(closedAgain.join("\n")).not.toContain("Show more");
		},
	);

	it("gaps the header card and the first detail item", () => {
		const { ui } = tui();
		const block = new ActionsBlockComponent(ui, true);
		const message = {
			role: "assistant",
			content: [{ type: "thinking", thinking: "deep thought" }],
			stopReason: "stop",
			timestamp: 0,
		} as unknown as AssistantMessage;
		block.add(
			new AssistantMessageComponent(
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
			),
		);

		const lines = block.render(80).map(stripAnsi);
		const chip = lines.findIndex((line) => line.includes("Thought"));
		expect(chip).toBeGreaterThan(0);
		expect(lines[chip - 1]).toBe("");
	});

	it("counts hands by batch and merges hand-run tools", () => {
		const { ui } = tui();
		const block = new ActionsBlockComponent(ui);
		block.add(
			new ActivityLineComponent({
				record: record("h1", {
					name: "hands",
					args: {
						action: "start",
						hands: [{ kind: "builder" }, { kind: "builder" }],
					},
					status: "success",
				}),
				cwd: () => process.cwd(),
			}),
		);
		block.add(
			new ActivityLineComponent({
				record: record("r1", { status: "success" }),
				cwd: () => process.cwd(),
			}),
		);

		const header = block
			.render(80)
			.findIndex((line) => stripAnsi(line).includes("Actions"));
		expect(header).toBeGreaterThanOrEqual(0);
		expect(block.handleMouse(click(header, 2))?.handled).toBe(true);

		const opened = plain(block.render(80));
		expect(opened).toContain("Hands 2");
		expect(opened).not.toContain("Hands 1");
		expect(opened).toContain("Read 1");

		block.setHandTools(
			"h1",
			new Map([
				["bash", 3],
				["read", 2],
			]),
		);
		const merged = plain(block.render(80));
		expect(merged).toContain("Hands 2");
		expect(merged).toContain("Bash 3");
		expect(merged).toContain("Read 3");
	});

	it("counts one hand when the agent only waits on it", () => {
		const { ui } = tui();
		const block = new ActionsBlockComponent(ui);
		block.add(
			new ActivityLineComponent({
				record: record("w", {
					name: "hands",
					args: { action: "wait", hand: "Hand 1" },
					status: "success",
				}),
				cwd: () => process.cwd(),
			}),
		);

		const header = block
			.render(80)
			.findIndex((line) => stripAnsi(line).includes("Actions"));
		expect(header).toBeGreaterThanOrEqual(0);
		expect(block.handleMouse(click(header, 2))?.handled).toBe(true);

		const opened = plain(block.render(80));
		expect(opened).toContain("Hands 1");
	});

	it("keeps action counts monotonic and deduplicated across setItems", () => {
		const { ui } = tui();
		const block = new ActionsBlockComponent(ui);
		const line = (toolCallId: string) =>
			new ActivityLineComponent({
				record: record(toolCallId, { status: "success" }),
				cwd: () => process.cwd(),
			});
		const first = line("r1");
		const second = line("r2");
		const third = line("r3");

		block.setItems([first, second, third]);
		const header = block
			.render(80)
			.findIndex((row) => stripAnsi(row).includes("Actions"));
		expect(header).toBeGreaterThanOrEqual(0);
		expect(block.handleMouse(click(header, 2))?.handled).toBe(true);
		expect(plain(block.render(80))).toContain("Read 3");

		block.setItems([second]);
		expect(plain(block.render(80))).toContain("Read 3");
		expect(plain(block.render(80))).not.toContain("Read 2");

		block.setItems([first, second, third, line("r4")]);
		expect(plain(block.render(80))).toContain("Read 4");

		block.setItems([first, second, third]);
		const repeated = plain(block.render(80));
		expect(repeated).toContain("Read 4");
		expect(repeated).not.toContain("Read 5");
	});

	it("sums hand tools without double counting across repeated renders", () => {
		const { ui } = tui();
		const block = new ActionsBlockComponent(ui);
		block.add(
			new ActivityLineComponent({
				record: record("r1", { status: "success" }),
				cwd: () => process.cwd(),
			}),
		);
		block.setHandTools("h1", new Map([["bash", 2]]));

		const header = block
			.render(80)
			.findIndex((row) => stripAnsi(row).includes("Actions"));
		expect(header).toBeGreaterThanOrEqual(0);
		expect(block.handleMouse(click(header, 2))?.handled).toBe(true);

		const opened = plain(block.render(80));
		expect(opened).toContain("Bash 2");
		expect(opened).toContain("Read 1");

		block.setItems([
			new ActivityLineComponent({
				record: record("r1", { status: "success" }),
				cwd: () => process.cwd(),
			}),
		]);
		block.setHandTools("h1", new Map([["bash", 2]]));
		const repeated = plain(block.render(80));
		expect(repeated).toContain("Bash 2");
		expect(repeated).toContain("Read 1");
		expect(repeated).not.toContain("Bash 4");
	});

	it("toggles every thought in Actions from one click", () => {
		const { ui } = tui();
		const block = new ActionsBlockComponent(ui, true);
		const thinking = (text: string) => {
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
		};
		const first = thinking("deep thought");
		const second = thinking("another thought");
		let hidden = false;
		const toggle = () => {
			hidden = !hidden;
			block.setHideThinkingBlock(hidden);
		};
		first.setOnToggleThinkingVisibility(toggle);
		second.setOnToggleThinkingVisibility(toggle);
		block.add(first);
		block.add(second);

		const clickThought = () => {
			const row = block
				.render(80)
				.map(stripAnsi)
				.findIndex(
					(line) => line.includes("Thought") || line.includes("Thinking"),
				);
			expect(row).toBeGreaterThanOrEqual(0);
			expect(block.handleMouse(click(row, 2))?.handled).toBe(true);
		};

		expect(plain(block.render(80))).toContain("deep thought");
		clickThought();
		expect(plain(block.render(80))).not.toContain("deep thought");
		expect(plain(block.render(80))).not.toContain("another thought");

		clickThought();
		expect(plain(block.render(80))).toContain("deep thought");
		expect(plain(block.render(80))).toContain("another thought");
	});
});

describe("activity helpers", () => {
	beforeAll(() => initTheme("dark"));

	it("classifies tools into kinds", () => {
		expect(activityKind("read")).toBe("reading");
		expect(activityKind("grep")).toBe("reading");
		expect(activityKind("fetch")).toBe("reading");
		expect(activityKind("edit")).toBe("editing");
		expect(activityKind("write")).toBe("editing");
		expect(activityKind("bash")).toBe("running");
		expect(activityKind("powershell")).toBe("running");
		expect(activityKind("other")).toBe("working");
	});

	it("extracts the target path from common argument shapes", () => {
		expect(activityTargetPath(record("x", { args: { path: "a.ts" } }))).toBe(
			"a.ts",
		);
		expect(
			activityTargetPath(record("x", { args: { file_path: "b.ts" } })),
		).toBe("b.ts");
		expect(
			activityTargetPath(
				record("x", { args: { url: "https://example.com" } }),
			),
		).toBe("https://example.com");
		expect(
			activityTargetPath(record("x", { args: { command: "npm test" } })),
		).toBe("");
		expect(activityTargetPath(record("x", { args: "junk" }))).toBe("");
	});
});

describe("ActivityLineComponent", () => {
	beforeAll(() => initTheme("dark"));

	it("formats one plain sentence per tool", () => {
		const read = stripAnsi(
			formatActivityLine(
				record("one", {
					name: "read",
					args: { path: "a.ts" },
					status: "running",
				}),
				process.cwd(),
			),
		);
		const bash = stripAnsi(
			formatActivityLine(
				record("two", {
					name: "bash",
					args: { command: "x" },
					status: "success",
				}),
				process.cwd(),
			),
		);
		const fetch = stripAnsi(
			formatActivityLine(
				record("four", {
					name: "fetch",
					args: { url: "https://example.com" },
					status: "success",
				}),
				process.cwd(),
			),
		);
		expect(read).toContain("reading a.ts");
		expect(bash).toContain("bash x");
		expect(fetch).toContain("fetch https://example.com");
	});

	it(
		"labels a write as create for a " + "new file and edit for an overwrite",
		() => {
			const created = stripAnsi(
				formatActivityLine(
					record("c", {
						name: "write",
						args: { path: "new.ts" },
						status: "success",
						result: { content: [], details: { created: true } },
					}),
					process.cwd(),
				),
			);
			const overwritten = stripAnsi(
				formatActivityLine(
					record("o", {
						name: "write",
						args: { path: "old.ts" },
						status: "success",
						result: { content: [], details: { created: false } },
					}),
					process.cwd(),
				),
			);
			expect(created).toContain("create new.ts");
			expect(overwritten).toContain("edit old.ts");
			expect(overwritten).not.toContain("create");
		},
	);

	it("labels an edit as edit", () => {
		const edited = stripAnsi(
			formatActivityLine(
				record("e", {
					name: "edit",
					args: { path: "a.ts" },
					status: "success",
				}),
				process.cwd(),
			),
		);
		expect(edited).toContain("edit a.ts");
		expect(edited).not.toContain("create");
	});

	it("shows hand reads and collections without exposing artifacts", () => {
		const readRecord = record("h-read", {
			name: "hands",
			args: { action: "read", hand: "Hand 2" },
			status: "success",
			result: {
				content: [{ type: "text", text: '{"files":["secret.ts"]}' }],
				details: { hands: [{ result: '{"files":["secret.ts"]}' }] },
			},
		});
		expect(
			stripAnsi(formatActivityLine(readRecord, process.cwd())),
		).toContain("read Hand 2");

		const running = record("h-running", {
			name: "hands",
			args: { action: "read", hand: "Hand 2" },
			status: "running",
		});
		expect(stripAnsi(formatActivityLine(running, process.cwd()))).toContain(
			"reading Hand 2",
		);

		const line = new ActivityLineComponent({
			record: readRecord,
			cwd: () => process.cwd(),
		});
		line.setExpanded(true);
		expect(plain(line.render(80))).not.toContain("secret.ts");

		const collected = stripAnsi(
			formatActivityLine(
				record("h-wait", {
					name: "hands",
					args: { action: "wait" },
					status: "success",
					result: {
						content: [],
						details: {
							hands: [
								{
									id: "hand-1",
									title: "Hand 1",
									kind: "scout",
									status: "done",
								},
								{
									id: "hand-2",
									title: "Hand 2",
									kind: "builder",
									status: "running",
								},
							],
							delivered: ["hand-1"],
						},
					},
				}),
				process.cwd(),
			),
		);
		expect(collected).toContain("collected 1 of 2 hands");

		const card = new ActivityLineComponent({
			record: record("h-wait-card", {
				name: "hands",
				args: { action: "wait" },
				status: "success",
				result: {
					content: [],
					details: {
						hands: [
							{
								id: "hand-1",
								title: "Hand 1",
								kind: "scout",
								status: "done",
							},
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "builder",
								status: "running",
							},
						],
						delivered: ["hand-1"],
					},
				},
			}),
			cwd: () => process.cwd(),
		});
		const cardRows = card.render(80);
		const cardText = plain(cardRows);
		expect(cardText).toContain("1 of 2 collected");
		expect(cardText).not.toContain("1/2");
		expect(cardText).toContain("Hand 1");
		expect(cardText).not.toContain("HANDS");
		expect(cardText).not.toContain("Waiting");
		expect(cardText).not.toContain("◆");
		expect(cardText).not.toContain("·");
		expect(cardRows.join("\n")).toContain(theme.getBgAnsi("handBg"));

		const secondCard = new ActivityLineComponent({
			record: record("h-wait-card-2", {
				name: "hands",
				args: { action: "wait" },
				status: "success",
				result: {
					content: [],
					details: {
						hands: [
							{
								id: "hand-1",
								title: "Hand 1",
								kind: "scout",
								status: "done",
							},
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "builder",
								status: "done",
							},
							{
								id: "hand-3",
								title: "Hand 3",
								kind: "runner",
								status: "running",
							},
						],
						delivered: ["hand-2"],
						collected: ["hand-1", "hand-2"],
					},
				},
			}),
			cwd: () => process.cwd(),
		});
		const secondText = plain(secondCard.render(80));
		expect(secondText).toContain("2 of 3 collected");
		expect(secondText).not.toContain("2/3");
		expect(secondText).toContain("Hand 1, Hand 2");
		expect(secondText).not.toContain("1 of 3");

		const singleHandCard = new ActivityLineComponent({
			record: record("h-wait-card-single", {
				name: "hands",
				args: { action: "wait", hand: "Hand 2" },
				status: "success",
				result: {
					content: [],
					details: {
						hands: [
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "builder",
								status: "done",
							},
						],
						delivered: ["hand-2"],
						collected: ["hand-2"],
						total: 3,
						collectedCount: 2,
						collectedHands: [
							{
								id: "hand-1",
								title: "Hand 1",
								kind: "scout",
								status: "done",
								chars: 10,
							},
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "builder",
								status: "done",
								chars: 20,
							},
						],
					},
				},
			}),
			cwd: () => process.cwd(),
		});
		const singleHandText = plain(singleHandCard.render(80));
		expect(singleHandText).toContain("2 of 3 collected");
		expect(singleHandText).toContain("Hand 1, Hand 2");
		expect(singleHandText).not.toContain("1 of 1");

		const nextBatchCard = new ActivityLineComponent({
			record: record("h-wait-card-next-batch", {
				name: "hands",
				args: { action: "wait", hand: "Hand 2" },
				status: "success",
				result: {
					content: [],
					details: {
						hands: [
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "scout",
								status: "done",
							},
						],
						delivered: ["hand-2"],
						collected: ["hand-2"],
						total: 8,
						collectedCount: 1,
						collectedHands: [
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "scout",
								status: "done",
								chars: 10,
							},
						],
					},
				},
			}),
			cwd: () => process.cwd(),
		});
		const nextBatchText = plain(nextBatchCard.render(80));
		expect(nextBatchText).toContain("1 of 8 collected");
		expect(nextBatchText).toContain("Hand 2");
		expect(nextBatchText).not.toContain("Hand 1");

		const manyHandsCard = new ActivityLineComponent({
			record: record("h-wait-card-many", {
				name: "hands",
				args: { action: "wait" },
				status: "success",
				result: {
					content: [],
					details: {
						hands: [
							{
								id: "hand-4",
								title: "Hand 4",
								kind: "critic",
								status: "done",
							},
						],
						delivered: ["hand-4"],
						collected: ["hand-4"],
						total: 4,
						collectedCount: 4,
						collectedHands: [
							{
								id: "hand-1",
								title: "Hand 1",
								kind: "scout",
								status: "done",
								chars: 1,
							},
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "builder",
								status: "done",
								chars: 2,
							},
							{
								id: "hand-3",
								title: "Hand 3",
								kind: "runner",
								status: "done",
								chars: 3,
							},
							{
								id: "hand-4",
								title: "Hand 4",
								kind: "critic",
								status: "done",
								chars: 4,
							},
						],
					},
				},
			}),
			cwd: () => process.cwd(),
		});
		const manyHandsText = plain(manyHandsCard.render(80));
		expect(manyHandsText).toContain("4 of 4 collected");
		expect(manyHandsText).toContain("Hand 1, Hand 2, Hand 3, +1");

		const repeatWaitCard = new ActivityLineComponent({
			record: record("h-wait-repeat", {
				name: "hands",
				args: { action: "wait" },
				status: "success",
				result: {
					content: [],
					details: {
						hands: [
							{
								id: "hand-3",
								title: "Hand 3",
								kind: "digger",
								status: "done",
							},
							{
								id: "hand-4",
								title: "Hand 4",
								kind: "digger",
								status: "running",
							},
							{
								id: "hand-5",
								title: "Hand 5",
								kind: "digger",
								status: "running",
							},
						],
						delivered: [],
						collected: ["hand-3"],
						total: 5,
						collectedCount: 3,
						collectedHands: [
							{
								id: "hand-1",
								title: "Hand 1",
								kind: "scout",
								status: "done",
								chars: 10,
							},
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "digger",
								status: "done",
								chars: 20,
							},
							{
								id: "hand-3",
								title: "Hand 3",
								kind: "digger",
								status: "done",
								chars: 30,
							},
						],
					},
				},
			}),
			cwd: () => process.cwd(),
		});
		const repeatText = plain(repeatWaitCard.render(80));
		expect(repeatText).toContain("3 of 5 collected");
		expect(repeatText).toContain("Hand 1, Hand 2, Hand 3");
		expect(repeatText).not.toContain("No new results");
		expect(repeatText).not.toContain("still running");

		const waitingCard = new ActivityLineComponent({
			record: record("h-wait-running", {
				name: "hands",
				args: { action: "wait" },
				status: "running",
				result: {
					content: [],
					details: {
						hands: [
							{
								id: "hand-1",
								title: "Hand 1",
								kind: "scout",
								status: "running",
							},
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "builder",
								status: "running",
							},
						],
					},
				},
			}),
			cwd: () => process.cwd(),
		});
		const waitingText = plain(waitingCard.render(80));
		expect(waitingText).toContain("Waiting");
		expect(waitingText).not.toContain("0 of 2");
		expect(waitingText).not.toContain("0/2");
		expect(waitingText).not.toContain("hands live");

		const unknownTotal = new ActivityLineComponent({
			record: record("h-wait-starting", {
				name: "hands",
				args: { action: "wait" },
				status: "running",
			}),
			cwd: () => process.cwd(),
		});
		const unknownText = plain(unknownTotal.render(80));
		expect(unknownText).toContain("Waiting");
		expect(unknownText).not.toContain("0 of 0");
		expect(unknownText).not.toContain("hands live");

		const startCard = new ActivityLineComponent({
			record: record("h-start-card", {
				name: "hands",
				args: {
					action: "start",
					hands: [
						{ kind: "scout", input: {} },
						{ kind: "builder", input: {} },
					],
				},
				status: "success",
				result: {
					content: [],
					details: {
						hands: [
							{
								id: "hand-1",
								title: "Hand 1",
								kind: "scout",
								status: "running",
							},
							{
								id: "hand-2",
								title: "Hand 2",
								kind: "builder",
								status: "running",
							},
						],
					},
				},
			}),
			cwd: () => process.cwd(),
		});
		const startText = plain(startCard.render(80));
		expect(startText).toContain("2 hands started");
		expect(startText).toContain("Scout, Builder");
		expect(startText).not.toContain("started 2 hands");
	});

	it("summarizes started roles past six with +N", () => {
		const startCard = new ActivityLineComponent({
			record: record("h-start-overflow", {
				name: "hands",
				args: { action: "start" },
				status: "success",
				result: {
					content: [],
					details: {
						hands: Array.from({ length: 10 }, (_, index) => ({
							id: `hand-${index + 1}`,
							title: `Hand ${index + 1}`,
							kind: index < 2 ? "scout" : "digger",
							status: "running",
						})),
					},
				},
			}),
			cwd: () => process.cwd(),
		});

		const text = plain(startCard.render(80));
		expect(text).toContain("10 hands started");
		expect(text).toContain(
			"Scout, Scout, Digger, Digger, Digger, Digger, +4",
		);
	});

	it("expands a failed hands row into Reason and Next", () => {
		const line = new ActivityLineComponent({
			record: record("h-start-error", {
				name: "hands",
				args: {
					action: "start",
					hands: [
						{ kind: "scout", input: {} },
						{ kind: "digger", input: {} },
						{ kind: "runner", input: {} },
					],
				},
				status: "error",
				result: {
					content: [{ type: "text", text: "invalid hand payload" }],
				},
			}),
			cwd: () => process.cwd(),
		});

		const collapsed = plain(line.render(80));
		expect(collapsed).toContain("hands start 3 hands");
		expect(collapsed).not.toContain("Reason:");

		expect(line.handleMouse?.(click(0, 2))?.handled).toBe(true);
		const expanded = plain(line.render(80));
		expect(expanded).toContain("Invalid hand payload");
		expect(expanded).not.toContain("Reason:");
		expect(expanded).not.toContain("Next:");
	});

	it("does not duplicate a formatted failed hands body", () => {
		const line = new ActivityLineComponent({
			record: record("h-start-formatted", {
				name: "hands",
				args: { action: "start", hands: [{ kind: "scout", input: {} }] },
				status: "error",
				result: {
					content: [
						{
							type: "text",
							text: "Reason: bad role\nNext: Use a valid role.",
						},
					],
				},
			}),
			cwd: () => process.cwd(),
		});

		line.setExpanded(true);
		const text = plain(line.render(80));
		expect(text).toContain("Bad role");
		expect(text).not.toContain("Reason:");
		expect(text).not.toContain("Next:");
	});

	it("refreshes in place as the record status changes", () => {
		const rec = record("one", {
			name: "read",
			args: { path: "a.ts" },
			status: "running",
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		expect(stripAnsi(line.render(80).join("\n"))).toContain("reading a.ts");
		rec.status = "success";
		rec.result = { content: [{ type: "text", text: "body" }] };
		expect(stripAnsi(line.render(80).join("\n"))).toContain("read a.ts");
	});

	it("keeps one sentence row on a collapsed card", () => {
		const body = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join(
			"\n",
		);
		const rec = record("one", {
			name: "read",
			args: { path: "a.ts" },
			status: "success",
		});
		rec.result = { content: [{ type: "text", text: body }] };
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		const collapsed = line.render(80);
		expect(collapsed).toHaveLength(3);
		expect(plain(collapsed)).toContain("read a.ts");
		expect(plain(collapsed)).toContain("15 lines");
		expect(plain(collapsed)).not.toContain("line 1");
		expect(plain(collapsed)).not.toContain("expand");

		const handled = line.handleMouse(click(0, 2));
		expect(handled?.handled).toBe(true);
		expect(line.isExpanded).toBe(true);
		const expanded = plain(line.render(80));
		expect(expanded).toContain("line 1");
		expect(expanded).toContain("line 15");

		line.handleMouse(click(3, 2));
		expect(line.isExpanded).toBe(false);
		expect(line.render(80)).toHaveLength(3);
	});

	it("wraps long body rows inside the card", () => {
		const rec = record("long", {
			name: "fetch",
			args: { url: "https://example.com" },
			status: "success",
			result: { content: [{ type: "text", text: "word ".repeat(80) }] },
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		line.setExpanded(true);
		const rows = line.render(60);

		for (const row of rows) {
			expect(stripAnsi(row).length).toBeLessThanOrEqual(60);
		}
		const text = plain(rows);
		expect(text).toContain("word word");
		expect(
			text.split("\n").filter((row) => row.includes("word")).length,
		).toBeGreaterThan(1);
	});

	it("caps wrapped body rows and counts hidden rows after wrapping", () => {
		const body = Array.from({ length: 120 }, () =>
			"word ".repeat(40).trim(),
		).join("\n");
		const rec = record("long", {
			name: "fetch",
			args: { url: "https://example.com" },
			status: "success",
			result: { content: [{ type: "text", text: body }] },
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		line.setExpanded(true);

		expect(plain(line.render(40))).toContain("more lines");
	});

	it("caps huge read bodies before highlighting", () => {
		const body = Array.from(
			{ length: 5000 },
			(_, index) => `line ${index + 1}`,
		).join("\n");
		const rec = record("huge", {
			name: "read",
			args: { path: "a.ts" },
			status: "success",
			result: { content: [{ type: "text", text: body }] },
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		line.setExpanded(true);
		const rows = line.render(80);
		const text = plain(rows);

		expect(text).toContain("line 200");
		expect(text).not.toContain("line 201");
		expect(text).toContain("more lines");
		expect(rows.length).toBeLessThan(500);
	});

	it("keeps short content on one line until expanded", () => {
		const rec = record("one", {
			name: "read",
			args: { path: "a.ts" },
			status: "success",
		});
		rec.result = { content: [{ type: "text", text: "line one\nline two" }] };
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		const collapsed = plain(line.render(80));
		expect(collapsed).not.toContain("line one");
		line.setExpanded(true);
		const expanded = plain(line.render(80));
		expect(expanded).toContain("line one");
		expect(expanded).toContain("line two");
	});

	it(
		"shows the written code on an expanded " +
			"write card, not the result stub",
		() => {
			const rec = record("w", {
				name: "write",
				args: { path: "a.py", content: "import secrets\nimport string\n" },
				status: "success",
				result: {
					content: [{ type: "text", text: "Successfully wrote to a.py" }],
				},
			});
			const line = new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
			});
			expect(plain(line.render(80))).not.toContain("import secrets");
			line.setExpanded(true);
			const expanded = plain(line.render(80));
			expect(expanded).toContain("import secrets");
			expect(expanded).toContain("import string");
			expect(expanded).not.toContain("Successfully wrote");
		},
	);

	it(
		"shows removed and added counts on an edit row and the diff when " +
			"expanded",
		() => {
			const diff = "-1 old line\n+1 new line\n 1 context line";
			const rec = record("e", {
				name: "edit",
				args: { path: "a.ts" },
				status: "success",
				result: {
					content: [
						{ type: "text", text: "Successfully replaced 1 block(s)." },
					],
					details: { diff },
				},
			});
			const line = new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
			});
			const collapsed = plain(line.render(80));
			expect(collapsed).toContain("edit a.ts");
			expect(collapsed).toContain("+1");
			expect(collapsed).toContain("-1");
			expect(collapsed).not.toContain("old line");
			line.setExpanded(true);
			const expanded = plain(line.render(80));
			expect(expanded).toContain("-1 old line");
			expect(expanded).toContain("+1 new line");
			expect(expanded).not.toContain("Successfully replaced");
		},
	);

	it("keeps running bash output out of the row until it is expanded", () => {
		const rec = record("b", {
			name: "bash",
			args: { command: "npm test" },
			status: "running",
			result: {
				content: [{ type: "text", text: "12 passed\n3,180 tests passed" }],
			},
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		const collapsed = line.render(80);
		expect(collapsed).toHaveLength(3);
		expect(plain(collapsed)).toContain("running npm test");
		expect(plain(collapsed)).not.toContain("3,180 tests passed");
		line.setExpanded(true);
		const expanded = plain(line.render(80));
		expect(expanded).toContain("12 passed");
		expect(expanded).toContain("3,180 tests passed");
	});

	it("settles a bash row to its command, with the output on expand", () => {
		const rec = record("b", {
			name: "bash",
			args: { command: "npm test" },
			status: "success",
			result: { content: [{ type: "text", text: "12 passed\n0 failed" }] },
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		const collapsed = plain(line.render(80));
		expect(collapsed).toContain("bash npm test");
		expect(collapsed).not.toContain("0 failed");
		line.setExpanded(true);
		expect(plain(line.render(80))).toContain("0 failed");
	});

	it(
		"uses progressive verbs while " + "running and settled verbs when done",
		() => {
			const running = (name: string, args: unknown) =>
				plain(
					new ActivityLineComponent({
						record: record("x", { name, args, status: "running" }),
						cwd: () => process.cwd(),
					}).render(80),
				);
			expect(running("write", { path: "a.ts", content: "x" })).toContain(
				"writing a.ts",
			);
			expect(running("edit", { path: "a.ts" })).toContain("editing a.ts");
			expect(running("read", { path: "a.ts" })).toContain("reading a.ts");

			const done = (name: string, args: unknown) =>
				plain(
					new ActivityLineComponent({
						record: record("x", {
							name,
							args,
							status: "success",
							result: { content: [] },
						}),
						cwd: () => process.cwd(),
					}).render(80),
				);
			expect(done("write", { path: "a.ts", content: "x" })).toContain(
				"write a.ts",
			);
			expect(done("write", { path: "a.ts", content: "x" })).not.toContain(
				"writing",
			);
			expect(done("edit", { path: "a.ts" })).toContain("edit a.ts");
			expect(done("read", { path: "a.ts" })).toContain("read a.ts");
		},
	);

	it("names the target even before the tool has produced anything", () => {
		const rec = record("w", {
			name: "write",
			args: { path: "a.ts" },
			status: "running",
		});
		const collapsed = plain(
			new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
			}).render(80),
		);
		expect(collapsed.trim()).toBe("writing a.ts");
		expect(collapsed).not.toContain("Running...");
		expect(collapsed).not.toContain("Streaming...");
	});

	it("stays off screen until the file path streams in", () => {
		const rec = record("w", {
			name: "write",
			args: { content: "const a = 1;\nconst b = 2;\n" },
			status: "running",
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		expect(line.render(80)).toEqual([]);

		rec.args = { path: "src/a.txt", content: "const a = 1;\nconst b = 2;\n" };
		expect(plain(line.render(80))).toContain("writing src/a.txt");
		expect(plain(line.render(80))).toContain("+2");

		const bare = (name: string) =>
			new ActivityLineComponent({
				record: record("x", { name, args: {}, status: "running" }),
				cwd: () => process.cwd(),
			}).render(80);
		expect(bare("read")).toEqual([]);
		expect(bare("edit")).toEqual([]);
		expect(bare("bash")).toEqual([]);

		const settledUnknown = plain(
			new ActivityLineComponent({
				record: record("x", { name: "todo", args: {}, status: "success" }),
				cwd: () => process.cwd(),
			}).render(80),
		).trim();
		expect(settledUnknown).toBe("todo");
	});

	it("counts written lines as they stream", () => {
		const rec = record("w", {
			name: "write",
			args: { path: "a.ts", content: "const a = 1;\n" },
			status: "running",
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		expect(plain(line.render(80))).toContain("writing a.ts");
		expect(plain(line.render(80))).toContain("+1");
		rec.args = { path: "a.ts", content: "const a = 1;\nconst b = 2;\n" };
		const updated = line.render(80);
		expect(updated).toHaveLength(3);
		expect(plain(updated)).toContain("writing a.ts");
		expect(plain(updated)).toContain("+2");
	});

	it(
		"counts removals as the old text " +
			"streams, before the new text arrives",
		() => {
			const rec = record("e", {
				name: "edit",
				args: { path: "a.ts", edits: [{ oldText: "one\ntwo\nthree\n" }] },
				status: "running",
			});
			const line = new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
			});
			expect(plain(line.render(80))).toContain("editing a.ts");
			expect(plain(line.render(80))).toContain("+0");
			expect(plain(line.render(80))).toContain("-3");

			rec.args = {
				path: "a.ts",
				edits: [{ oldText: "one\ntwo\nthree\n", newText: "uno\n" }],
			};
			expect(plain(line.render(80))).toContain("editing a.ts");
			expect(plain(line.render(80))).toContain("+1");
			expect(plain(line.render(80))).toContain("-3");

			rec.args = {
				path: "a.ts",
				edits: [{ oldText: "one\ntwo\nthree\n", newText: "uno\ndos\n" }],
			};
			expect(plain(line.render(80))).toContain("editing a.ts");
			expect(plain(line.render(80))).toContain("+2");
			expect(plain(line.render(80))).toContain("-3");
		},
	);

	it("counts added and removed lines as an edit streams", () => {
		const rec = record("e", {
			name: "edit",
			args: {
				path: "a.ts",
				edits: [
					{
						oldText: "keep\nold line\nkeep two",
						newText: "keep\nnew line\nnew two\nkeep two",
					},
				],
			},
			status: "running",
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		expect(plain(line.render(80))).toContain("editing a.ts");
		expect(plain(line.render(80))).toContain("+2");
		expect(plain(line.render(80))).toContain("-1");

		rec.args = {
			path: "a.ts",
			edits: [
				{ oldText: "keep\nold line\nkeep two", newText: "keep\nkeep two" },
			],
		};
		expect(plain(line.render(80))).toContain("editing a.ts");
		expect(plain(line.render(80))).toContain("+0");
		expect(plain(line.render(80))).toContain("-1");
	});

	it("treats a rewrite of an existing file as editing while it runs", () => {
		const rec = record("w", {
			name: "write",
			args: { path: "package.json", content: "{}\n" },
			status: "running",
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		expect(plain(line.render(80))).toContain("editing package.json");
		expect(plain(line.render(80))).toContain("+1");
	});

	it("keeps a fast edit on screen long enough to read", () => {
		vi.useFakeTimers();
		try {
			const rec = record("e", {
				name: "edit",
				args: {
					path: "a.ts",
					edits: [{ oldText: "old", newText: "new one\nnew two" }],
				},
				status: "running",
			});
			const line = new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
				ui: { requestRender: vi.fn() } as unknown as TUI,
			});
			expect(plain(line.render(80))).toContain("editing a.ts");
			expect(plain(line.render(80))).toContain("+2");
			expect(plain(line.render(80))).toContain("-1");

			rec.status = "success";
			rec.result = {
				content: [],
				details: { diff: "-1 old\n+1 new one\n+2 new two" },
			};
			const during = plain(line.render(80));
			expect(during).toContain("editing a.ts");
			expect(during).not.toContain("edit a.ts");

			vi.advanceTimersByTime(400);
			expect(plain(line.render(80))).toContain("editing a.ts");

			vi.advanceTimersByTime(900);
			expect(plain(line.render(80))).toContain("edit a.ts");
			expect(plain(line.render(80))).toContain("+2");
			expect(plain(line.render(80))).toContain("-1");
		} finally {
			vi.useRealTimers();
		}
	});

	it("holds a live call that settled before its first frame", () => {
		vi.useFakeTimers();
		try {
			const rec = record("e", {
				name: "edit",
				args: { path: "a.ts", edits: [{ oldText: "old", newText: "new" }] },
				status: "success",
				result: { content: [], details: { diff: "-1 old\n+1 new" } },
				timestamp: Date.now(),
			});
			const line = new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
				ui: { requestRender: vi.fn() } as unknown as TUI,
			});
			expect(plain(line.render(80))).toContain("editing a.ts");
			vi.advanceTimersByTime(900);
			expect(plain(line.render(80))).toContain("edit a.ts");
			expect(plain(line.render(80))).toContain("+1");
			expect(plain(line.render(80))).toContain("-1");
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not hold an old settled row", () => {
		const rec = record("e", {
			name: "edit",
			args: { path: "a.ts" },
			status: "success",
			result: { content: [], details: { diff: "-1 old\n+1 new" } },
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		expect(plain(line.render(80))).toContain("edit a.ts");
		expect(plain(line.render(80))).toContain("+1");
		expect(plain(line.render(80))).toContain("-1");
	});

	it("settles at once once the row has been readable", () => {
		vi.useFakeTimers();
		try {
			const rec = record("e", {
				name: "edit",
				args: { path: "a.ts", edits: [{ oldText: "old", newText: "new" }] },
				status: "running",
			});
			const line = new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
				ui: { requestRender: vi.fn() } as unknown as TUI,
			});
			line.render(80);
			vi.advanceTimersByTime(700);
			rec.status = "success";
			rec.result = { content: [], details: { diff: "-1 old\n+1 new" } };
			expect(plain(line.render(80))).toContain("edit a.ts");
			expect(plain(line.render(80))).toContain("+1");
			expect(plain(line.render(80))).toContain("-1");
		} finally {
			vi.useRealTimers();
		}
	});

	it("sweeps a shine across the running word", () => {
		vi.useFakeTimers();
		vi.setSystemTime(0);
		const previousLevel = chalk.level;
		chalk.level = 3;
		try {
			const rec = record("one", {
				name: "read",
				args: { path: "a.ts" },
				status: "running",
			});
			const line = new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
				ui: { requestRender: vi.fn() } as unknown as TUI,
			});
			const first = line.render(80)[1] ?? "";
			vi.advanceTimersByTime(220);
			const second = line.render(80)[1] ?? "";
			expect(second).not.toBe(first);
			expect(stripAnsi(second)).toBe(stripAnsi(first));
			expect(stripAnsi(second).trim()).toBe("reading a.ts");
		} finally {
			chalk.level = previousLevel;
			vi.useRealTimers();
		}
	});

	it(
		"holds the light on the settled " + "word for a beat and then goes dim",
		() => {
			vi.useFakeTimers();
			const previousLevel = chalk.level;
			chalk.level = 3;
			try {
				const rec = record("one", {
					name: "read",
					args: { path: "a.ts" },
					status: "running",
				});
				const line = new ActivityLineComponent({
					record: rec,
					cwd: () => process.cwd(),
					ui: { requestRender: vi.fn() } as unknown as TUI,
				});
				line.render(80);
				rec.status = "success";
				rec.result = { content: [{ type: "text", text: "body" }] };
				const lit = line.render(80)[1] ?? "";
				vi.advanceTimersByTime(600);
				const dim = line.render(80)[1] ?? "";

				const fresh = new ActivityLineComponent({
					record: { ...rec },
					cwd: () => process.cwd(),
				}).render(80)[1];
				expect(lit).not.toBe(dim);
				expect(dim).toBe(fresh);
				expect(stripAnsi(dim)).toContain("read a.ts");
				expect(stripAnsi(dim)).toContain("1 line");
			} finally {
				chalk.level = previousLevel;
				vi.useRealTimers();
			}
		},
	);

	it("renders a dim sentence inside the card fill", () => {
		const previousLevel = chalk.level;
		chalk.level = 3;
		try {
			const rec = record("w", {
				name: "write",
				args: { path: "index.html", content: "<h1>hi</h1>" },
				status: "success",
				result: {
					content: [
						{ type: "text", text: "Successfully wrote to index.html" },
					],
				},
			});
			const lines = new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
			}).render(80);
			const rendered = lines.join("\n");
			expect(rendered).not.toContain(theme.getFgAnsi("accent"));
			expect(stripAnsi(rendered)).toContain("write index.html");
			expect(rendered).toContain(theme.getBgAnsi("toolSuccessBg"));
			for (const line of lines) {
				expect(stripAnsi(line).length).toBeLessThanOrEqual(80);
			}
		} finally {
			chalk.level = previousLevel;
		}
	});

	it("shows the exact command in red without failure wording", () => {
		const failed = new ActivityLineComponent({
			record: record("f", {
				name: "bash",
				args: { command: "npm test" },
				status: "error",
				result: {
					content: [
						{
							type: "text",
							text:
								"Command exited with code 1\n\nCommand " +
								"failed\nReason: Exit 1\nNext: Fix the failure",
						},
					],
				},
			}),
			cwd: () => process.cwd(),
		})
			.render(80)
			.join("\n");
		expect(failed).toContain(theme.getFgAnsi("error"));
		expect(stripAnsi(failed)).toContain("bash npm test");
		expect(stripAnsi(failed)).not.toContain("Command exited with code 1");
		expect(stripAnsi(failed)).not.toContain("failed to run");
	});

	it(
		"keeps a failed call collapsed on hover and reveals the full message on " +
			"click",
		() => {
			const rec = record("f", {
				name: "write",
				args: { path: "a.ts" },
				status: "error",
				result: {
					content: [{ type: "text", text: READ_BEFORE_CHANGE_MESSAGE }],
				},
			});
			const line = new ActivityLineComponent({
				record: rec,
				cwd: () => process.cwd(),
			});
			const collapsed = plain(line.render(80));
			expect(collapsed).toContain("write a.ts");
			expect(collapsed).not.toContain("Read before writing");

			line.handleMouse(mouse("move", 0));
			expect(plain(line.render(80))).toBe(collapsed);

			line.handleMouse(mouse("leave", 0));
			expect(plain(line.render(80))).toBe(collapsed);

			line.handleMouse(click(0));
			const expanded = plain(line.render(200));
			expect(expanded).toContain("write a.ts");
			expect(expanded).toContain(READ_BEFORE_CHANGE_MESSAGE);
		},
	);

	it("shows only the reason on an expanded failed read card", () => {
		const rec = record("f", {
			name: "read",
			args: { path: "packages/agent/src" },
			status: "error",
			result: {
				content: [
					{
						type: "text",
						text:
							"Could not read packages/agent/src, it is a " +
							"directory, use ls",
					},
				],
			},
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
		});
		line.setExpanded(true);
		const rows = line.render(80);
		const expanded = plain(rows);
		expect(expanded).toContain("read packages/agent/src");
		expect(expanded).toContain("it is a directory, use ls");
		expect(expanded).not.toContain("Could not read");
		expect(expanded.split("packages/agent/src")).toHaveLength(2);
		for (const row of rows) {
			expect(stripAnsi(row).length).toBeLessThanOrEqual(80);
		}
	});

	it("shows the whole body the moment a running card is expanded", () => {
		const body = Array.from(
			{ length: 10 },
			(_, index) => `M${index + 1} ${"x".repeat(90)}`,
		).join("\n");
		const rec = record("w", {
			name: "write",
			args: { path: "a.ts", content: `${body}\n` },
			status: "running",
		});
		const line = new ActivityLineComponent({
			record: rec,
			cwd: () => process.cwd(),
			ui: { requestRender: vi.fn() } as unknown as TUI,
		});
		line.setExpanded(true);
		const expanded = plain(line.render(80));
		expect(expanded).toContain("writing a.ts");
		expect(expanded).toContain("M1");
		expect(expanded).toContain("M10");

		rec.status = "success";
		rec.result = { content: [{ type: "text", text: "ok" }] };
		expect(plain(line.render(80))).toContain("write a.ts");
	});

	it("shows the grep pattern instead of its search path", () => {
		const line = new ActivityLineComponent({
			record: record("grep", {
				name: "grep",
				args: { pattern: "x", path: "." },
				status: "success",
				result: {
					content: [{ type: "text", text: "No matches found" }],
					details: { matchCount: 0 },
				},
			}),
			cwd: () => process.cwd(),
		});

		const text = plain(line.render(80));
		expect(text).toContain("search x");
		expect(text).not.toContain("search .");
		expect(text).not.toContain("1 match");
	});

	it(
		"separates bare line-count searches by path and shows when the match " +
			"cap was hit",
		() => {
			const line = new ActivityLineComponent({
				record: record("grep-cap", {
					name: "grep",
					args: { pattern: "^", path: "src/main.rs" },
					status: "success",
					result: {
						content: [{ type: "text", text: "..." }],
						details: { matchCount: 100, matchLimitReached: 100 },
					},
				}),
				cwd: () => process.cwd(),
			});

			const text = plain(line.render(80));
			expect(text).toContain("search ^ in src/main.rs");
			expect(text).toContain("100+ matches");
		},
	);

	it("shows the find pattern instead of its search path", () => {
		const line = new ActivityLineComponent({
			record: record("find", {
				name: "find",
				args: { pattern: "*.ts", path: "src" },
				status: "success",
				result: { content: [{ type: "text", text: "a.ts\nb.ts" }] },
			}),
			cwd: () => process.cwd(),
		});

		const text = plain(line.render(80));
		expect(text).toContain("search *.ts");
		expect(text).not.toContain("search src");
	});
});
