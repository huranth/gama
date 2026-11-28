// ASSISTANT MESSAGE -----------------------------------------------------------

import type { AssistantMessage } from "@huranth/gama-ai";
import type { TuiMouseEvent } from "@huranth/gama-tui";
import { visibleWidth } from "@huranth/gama-tui";
import { describe, expect, test, vi } from "vitest";
import {
	AssistantMessageComponent,
	hasVisibleAssistantText,
} from "../src/term/parts/assistant-message.ts";
import { CenteredColumn } from "../src/term/parts/centered-column.ts";
import { UserMessageComponent } from "../src/term/parts/user-message.ts";
import { initTheme, theme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { createAssistantMessage as makeMsg } from "./assistant-fixture.ts";

// CONSTANTS -------------------------------------------------------------------

const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";

// assistant message

function createAssistantMessage(
	content: AssistantMessage["content"],
	overrides: Partial<
		Pick<AssistantMessage, "stopReason" | "textPhaseAware">
	> = {},
): AssistantMessage {
	return makeMsg(content, {
		api: "openai-responses",
		provider: "openai",
		model: "gpt-4o-mini",
		...overrides,
	});
}

describe("AssistantMessageComponent", () => {
	test(
		"adds OSC 133 zone markers to " + "assistant messages without tool calls",
		() => {
			initTheme("dark");

			const component = new AssistantMessageComponent(
				createAssistantMessage([{ type: "text", text: "hello" }]),
			);
			const lines = component.render(40);

			expect(lines).not.toHaveLength(0);
			expect(lines[0]).toContain(OSC133_ZONE_START);
			expect(lines[lines.length - 1]).toContain(
				OSC133_ZONE_END + OSC133_ZONE_FINAL,
			);
		},
	);

	test("hides DeepSeek tool-call wrapper tags from text and thinking", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{ type: "thinking", thinking: "reasoning\n</|DSML|parameter>" },
				{
					type: "text",
					text: '{"claims":[]}\n</|DSML|invoke>\n</|DSML|tool_calls>',
				},
			]),
			false,
		);
		const rendered = stripAnsi(component.render(100).join("\n"));

		expect(rendered).toContain("reasoning");
		expect(rendered).toContain('"claims"');
		expect(rendered).not.toContain("DSML");
	});

	test(
		"strips leaked reasoning wrappers " + "but keeps their thinking content",
		() => {
			initTheme("dark");

			const component = new AssistantMessageComponent(
				createAssistantMessage([
					{
						type: "text",
						text: "<thinking>Checking the answer</thinking>\nThe answer.",
					},
					{
						type: "thinking",
						thinking:
							"<thinking>Private label</thinking>\nActual reasoning.",
					},
				]),
				false,
			);
			const rendered = stripAnsi(component.render(80).join("\n"));

			expect(rendered).not.toContain("<thinking>");
			expect(rendered).not.toContain("Checking the answer");
			expect(rendered).toContain("Private label");
			expect(rendered).toContain("Actual reasoning.");
			expect(rendered).toContain("The answer.");
			expect(rendered.indexOf("Actual reasoning.")).toBeLessThan(
				rendered.indexOf("The answer."),
			);
		},
	);

	test(
		"hides unphased text in a phase-aware " + "stream until the block ends",
		() => {
			initTheme("dark");

			const partial = createAssistantMessage(
				[{ type: "text", text: "Maybe commentary" }],
				{
					stopReason: "pending",
					textPhaseAware: true,
				},
			);
			const component = new AssistantMessageComponent(
				undefined,
				false,
				undefined,
				"Thinking",
				1,
				[],
				undefined,
				undefined,
				false,
				"textOnly",
			);
			component.updateContent(partial, true);

			expect(stripAnsi(component.render(80).join("\n"))).not.toContain(
				"Maybe commentary",
			);

			component.updateContent(partial, false);
			expect(stripAnsi(component.render(80).join("\n"))).toContain(
				"Maybe commentary",
			);
		},
	);

	test("hides commentary-phase text from the chat component", () => {
		initTheme("dark");

		const message = createAssistantMessage([
			{
				type: "text",
				text:
					"Let me look at the package.json to understand what project " +
					"this is",
				textSignature: JSON.stringify({
					v: 1,
					id: "msg_1",
					phase: "commentary",
				}),
			},
		]);
		const component = new AssistantMessageComponent(
			undefined,
			false,
			undefined,
			"Thinking",
			1,
			[],
			undefined,
			undefined,
			false,
			"textOnly",
		);
		component.updateContent(message, true);
		const rendered = stripAnsi(component.render(80).join("\n"));

		expect(hasVisibleAssistantText(message)).toBe(false);
		expect(rendered).not.toContain("Let me look at the package.json");

		const finalMessage = createAssistantMessage([
			{
				type: "text",
				text: "Here is the answer.",
				textSignature: JSON.stringify({ v: 1, id: "msg_2", phase: "done" }),
			},
		]);
		component.updateContent(finalMessage, true);

		expect(hasVisibleAssistantText(finalMessage)).toBe(true);
		expect(stripAnsi(component.render(80).join("\n"))).toContain(
			"Here is the answer.",
		);
	});

	test("hides streamed reasoning while its wrapper is still unclosed", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			undefined,
			false,
			undefined,
			"Thinking",
			1,
			[],
			undefined,
			undefined,
			false,
			"textOnly",
		);
		component.updateContent(
			createAssistantMessage([
				{
					type: "text",
					text:
						"<thinking>Let me look at the package.json to understand " +
						"what project this is",
				},
			]),
			true,
		);
		const rendered = stripAnsi(component.render(80).join("\n"));

		expect(rendered).not.toContain("Let me look at the package.json");
		expect(rendered).not.toContain("<thinking>");
	});

	test(
		"does not add OSC 133 zone markers when assistant message contains " +
			"tool calls",
		() => {
			initTheme("dark");

			const component = new AssistantMessageComponent(
				createAssistantMessage([
					{ type: "text", text: "calling tool" },
					{
						type: "toolCall",
						id: "tool-1",
						name: "read",
						arguments: { path: "file.txt" },
					},
				]),
			);
			const rendered = component.render(60).join("\n");

			expect(rendered.includes(OSC133_ZONE_START)).toBe(false);
			expect(rendered.includes(OSC133_ZONE_END)).toBe(false);
			expect(rendered.includes(OSC133_ZONE_FINAL)).toBe(false);
		},
	);

	test("renders length stops with neutral truncation wording", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			createAssistantMessage(
				[{ type: "thinking", thinking: "private reasoning" }],
				{
					stopReason: "length",
				},
			),
			true,
		);
		const rendered = component.render(80).join("\n");

		expect(rendered).toContain("Thought");
		expect(rendered).not.toContain("Thinking...");
		expect(rendered).toContain("Response truncated");
	});

	test(
		"coalesces adjacent thinking blocks " + "into one hidden thinking label",
		() => {
			initTheme("dark");

			const component = new AssistantMessageComponent(
				createAssistantMessage([
					{ type: "thinking", thinking: "first thought" },
					{ type: "thinking", thinking: "" },
					{ type: "thinking", thinking: "second thought" },
					{ type: "text", text: "answer" },
				]),
				true,
			);
			const rendered = stripAnsi(component.render(80).join("\n"));

			expect(rendered.match(/Thought/g)).toHaveLength(1);
			expect(rendered).toContain("answer");
		},
	);

	test(
		"toggles every thinking run through " + "the shared visibility callback",
		() => {
			initTheme("dark");
			let hidden = false;
			let component: AssistantMessageComponent;
			const onToggle = vi.fn(() => {
				hidden = !hidden;
				component.setHideThinkingBlock(hidden);
			});
			component = new AssistantMessageComponent(
				createAssistantMessage([
					{ type: "thinking", thinking: "first reasoning" },
					{ type: "text", text: "answer" },
					{ type: "thinking", thinking: "second reasoning" },
				]),
				false,
				undefined,
				"Thinking",
				1,
				[],
				undefined,
				onToggle,
			);
			const width = 80;
			const lines = component.render(width);
			const firstThinkingRow = lines.findIndex((line) =>
				stripAnsi(line).includes("first reasoning"),
			);
			expect(firstThinkingRow).toBeGreaterThanOrEqual(0);
			const click = (row: number, x: number): TuiMouseEvent => ({
				type: "click",
				button: "left",
				x,
				y: row,
				screenX: x,
				screenY: row,
				width,
				height: lines.length,
				shift: false,
				alt: false,
				ctrl: false,
				clickCount: 1,
			});

			expect(
				component.handleMouse(click(firstThinkingRow, 3))?.handled,
			).toBe(true);
			expect(onToggle).toHaveBeenCalledTimes(1);

			const collapsed = stripAnsi(component.render(width).join("\n"));
			expect(collapsed).not.toContain("first reasoning");
			expect(collapsed).not.toContain("second reasoning");
			expect(collapsed.match(/Thought/g)).toHaveLength(2);

			const collapsedLines = component.render(width);
			const thoughtRow = collapsedLines.findIndex((line) =>
				stripAnsi(line).includes("Thought"),
			);
			expect(component.handleMouse(click(thoughtRow, 3))?.handled).toBe(
				true,
			);
			expect(onToggle).toHaveBeenCalledTimes(2);

			const expanded = stripAnsi(component.render(width).join("\n"));
			expect(expanded).toContain("first reasoning");
			expect(expanded).toContain("second reasoning");
		},
	);

	test("uses configured output padding for text and thinking", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{ type: "text", text: "hello" },
				{ type: "thinking", thinking: "reasoning" },
			]),
			false,
			undefined,
			"Thinking...",
			1,
		);
		const lines = component
			.render(80)
			.map((line) => stripAnsi(line).trimEnd());
		expect(lines).toContain(" hello");
		expect(lines).toContain("   reasoning");
		expect(lines.indexOf("   reasoning")).toBeGreaterThan(
			lines.indexOf(" Thought") + 1,
		);

		component.setOutputPad(0);
		const updatedLines = component
			.render(80)
			.map((line) => stripAnsi(line).trimEnd());
		expect(updatedLines).toContain("hello");
		expect(updatedLines).toContain("  reasoning");
		expect(updatedLines.every((line) => visibleWidth(line) <= 80)).toBe(true);
	});

	test("renders prose and code blocks at full width", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{
					type: "text",
					text:
						"Here is a short line.\n\n```js\n" +
						"const someVariable = computeSomething(initialValue, " +
						"second);\n" +
						"const another = computeSomething(initialValue, second, " +
						"third);\n```\n\n" +
						"After the code block.",
				},
			]),
		);
		const width = 80;
		const lines = component.render(width).map((line) => stripAnsi(line));
		const proseLines = lines.filter((line) =>
			line.trimEnd().endsWith("Here is a short line."),
		);
		expect(proseLines).toHaveLength(1);
		expect(proseLines[0].trimEnd()).toBe(" Here is a short line.");

		expect(lines.some((line) => line.trim().startsWith("```"))).toBe(false);
		const codeStart = lines.findIndex((line) =>
			line.includes("const someVariable"),
		);
		const codeEnd = lines.findIndex(
			(line, index) => index > codeStart && line.includes("const another"),
		);
		expect(codeStart).toBeGreaterThan(0);
		expect(codeEnd).toBeGreaterThan(codeStart);
		const codeLines = lines
			.slice(codeStart, codeEnd + 1)
			.filter((line) => line.trim().length > 0);
		expect(codeLines.length).toBeGreaterThan(0);
		expect(codeLines.some((line) => line.trim().startsWith("const "))).toBe(
			true,
		);
		expect(codeLines.some((line) => line.includes("computeSomething"))).toBe(
			true,
		);
		for (const codeLine of codeLines) {
			expect(codeLine.search(/\S/)).toBeGreaterThanOrEqual(1);
		}
		expect(lines.some((line) => line.includes("After the code block."))).toBe(
			true,
		);
		const afterLine = lines.find((line) =>
			line.includes("After the code block."),
		)!;
		expect(afterLine.trimEnd().endsWith("After the code block.")).toBe(true);
		expect(afterLine.trimEnd()).toBe(" After the code block.");
		expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
	});

	test("renders code-only replies at full width", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{ type: "text", text: "```js\nconst x = 1;\n```" },
			]),
		);
		const lines = component.render(80).map((line) => stripAnsi(line));

		expect(lines.some((line) => line.trim().startsWith("```"))).toBe(false);
		const codeLine = lines.find((line) =>
			line.trimEnd().endsWith("const x = 1;"),
		);
		expect(codeLine).toBeDefined();
		expect(codeLine!.search(/\S/)).toBeGreaterThanOrEqual(1);
		for (const line of lines) {
			if (line.trim()) expect(line.search(/\S/)).toBeGreaterThanOrEqual(1);
			expect(visibleWidth(line)).toBeLessThanOrEqual(80);
		}
	});

	test("renders headings and lists without raw Markdown markers", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{
					type: "text",
					text: "### Findings\n\n- first item\n- second item",
				},
			]),
		);
		const text = component.render(80).map(stripAnsi).join("\n");

		expect(text).not.toContain("###");
		expect(text).not.toContain("- first item");
		expect(text).toContain("Findings");
		expect(text).toContain("• first item");
	});

	test("keeps OSC 133 markers when prose reply contains code blocks", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{ type: "text", text: "look:\n\n```js\nconst x = 1;\n```\n\ndone" },
			]),
		);
		const lines = component.render(80);

		expect(lines[0]).toContain(OSC133_ZONE_START);
		expect(
			lines[lines.length - 1].startsWith(
				OSC133_ZONE_END + OSC133_ZONE_FINAL,
			),
		).toBe(true);
	});

	test("keeps prose of tool-call messages at full width", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{ type: "text", text: "Reading the file now." },
				{
					type: "toolCall",
					id: "tool-1",
					name: "read",
					arguments: { path: "file.txt" },
				},
			]),
		);
		const width = 80;
		const lines = component.render(width).map((line) => stripAnsi(line));

		const proseLine = lines.find((line) =>
			line.includes("Reading the file now."),
		);
		expect(proseLine).toBeDefined();
		expect(proseLine!.trimEnd()).toBe(" Reading the file now.");

		const rendered = lines.join("\n");
		expect(rendered.includes(OSC133_ZONE_START)).toBe(false);
	});

	test("shows Aborted on an aborted message that also has tool calls", () => {
		initTheme("dark");

		const component = new AssistantMessageComponent(
			createAssistantMessage(
				[
					{ type: "text", text: "Reading the file now." },
					{
						type: "toolCall",
						id: "tool-1",
						name: "read",
						arguments: { path: "file.txt" },
					},
				],
				{ stopReason: "aborted" },
			),
		);
		const rendered = component.render(80).map(stripAnsi).join("\n");

		expect(rendered).toContain("Aborted");
	});

	test(
		"streams prose and thinking at full width without reflowing on " +
			"completion",
		() => {
			initTheme("dark");
			const component = new AssistantMessageComponent();
			const prefixes = [
				"S",
				"Streaming",
				"Streaming text continues past the width of a single line and wraps " +
					"onto another line.",
			];

			for (const text of prefixes) {
				component.updateContent(
					createAssistantMessage([
						{ type: "thinking", thinking: "Checking the answer" },
						{ type: "text", text },
					]),
					true,
				);
				const lines = component.render(32).map(stripAnsi);
				const fragment = text.slice(0, Math.min(5, text.length));
				expect(
					lines
						.find((line) => line.includes("Checking"))
						?.indexOf("Checking"),
				).toBe(3);
				expect(lines.find((line) => line.includes("Checking"))).toContain(
					"answer",
				);
				expect(
					lines.find((line) => line.includes(fragment))?.indexOf(fragment),
				).toBe(1);
			}

			component.updateContent(
				createAssistantMessage([{ type: "text", text: prefixes.at(-1)! }]),
				false,
			);
			expect(
				component
					.render(32)
					.map(stripAnsi)
					.find((line) => line.includes("Stream"))
					?.indexOf("Stream"),
			).toBe(1);

			const hidden = new AssistantMessageComponent(undefined, true);
			hidden.updateContent(
				createAssistantMessage([
					{ type: "thinking", thinking: "Checking the answer" },
				]),
				true,
			);
			expect(
				hidden
					.render(32)
					.map(stripAnsi)
					.find((line) => line.includes("Thinking"))
					?.indexOf("Thinking"),
			).toBe(2);
		},
	);

	test("renders a capital Thinking card while the model is thinking", () => {
		initTheme("dark");
		const component = new AssistantMessageComponent(
			undefined,
			true,
			undefined,
			"Thinking",
		);
		component.updateContent(
			createAssistantMessage([
				{ type: "thinking", thinking: "private reasoning" },
			]),
			true,
		);
		const lines = component.render(80);
		const card = lines.map(stripAnsi).join("\n");

		expect(card).toContain("Thinking 1s");
		expect(card).not.toContain("Thinking...");
		expect(
			lines.find((line) => stripAnsi(line).includes("Thinking")),
		).toContain(theme.getBgAnsi("userMessageBg"));
	});

	test(
		"starts a pending thinking card " +
			"before GPT reasoning summary arrives",
		() => {
			initTheme("dark");
			vi.useFakeTimers();

			try {
				const requestRender = vi.fn();
				const component = new AssistantMessageComponent(
					undefined,
					true,
					undefined,
					"Thinking",
					1,
					[],
					requestRender,
					undefined,
					true,
				);

				component.updateContent(createAssistantMessage([]), true);
				const pending = stripAnsi(component.render(80).join("\n"));
				expect(pending).toContain("Thinking 1s");

				vi.advanceTimersByTime(2600);
				expect(requestRender).toHaveBeenCalled();
				expect(stripAnsi(component.render(80).join("\n"))).toContain(
					"Thinking 3s",
				);

				component.updateContent(
					createAssistantMessage([
						{ type: "thinking", thinking: "Finished summary" },
					]),
					true,
				);
				expect(stripAnsi(component.render(80).join("\n"))).toContain(
					"Thinking 3s",
				);

				component.updateContent(
					createAssistantMessage([
						{ type: "thinking", thinking: "Finished summary" },
						{ type: "text", text: "Answer" },
					]),
					true,
				);
				expect(stripAnsi(component.render(80).join("\n"))).toContain(
					"Thought 3s",
				);
				component.dispose();
			} finally {
				vi.useRealTimers();
			}
		},
	);

	test(
		"does not show a pending thinking " + "card when the answer starts first",
		() => {
			initTheme("dark");

			const component = new AssistantMessageComponent(
				undefined,
				true,
				undefined,
				"Thinking",
				1,
				[],
				undefined,
				undefined,
				true,
			);
			component.updateContent(
				createAssistantMessage([{ type: "text", text: "Direct answer" }]),
				true,
			);

			expect(stripAnsi(component.render(80).join("\n"))).not.toContain(
				"Thinking",
			);
		},
	);

	test(
		"does not leave a pending thinking " +
			"card after a silent thinking turn",
		() => {
			initTheme("dark");

			const component = new AssistantMessageComponent(
				undefined,
				true,
				undefined,
				"Thinking",
				1,
				[],
				undefined,
				undefined,
				true,
			);
			component.updateContent(createAssistantMessage([]), true);
			expect(stripAnsi(component.render(80).join("\n"))).toContain(
				"Thinking",
			);

			component.updateContent(createAssistantMessage([]), false);
			expect(stripAnsi(component.render(80).join("\n"))).not.toContain(
				"Thinking",
			);
		},
	);

	test(
		"keeps a blank line between a trailing thought and earlier response " +
			"text",
		() => {
			initTheme("dark");

			const component = new AssistantMessageComponent(
				createAssistantMessage([
					{ type: "text", text: "Answer" },
					{ type: "thinking", thinking: "Summary" },
				]),
				false,
			);
			const lines = stripAnsi(component.render(80).join("\n")).split("\n");
			const thoughtRow = lines.findIndex((line) => line.includes("Thought"));
			const summaryRow = lines.findIndex((line) => line.includes("Summary"));
			const answerRow = lines.findIndex((line) => line.includes("Answer"));

			expect(thoughtRow).toBeGreaterThanOrEqual(0);
			expect(summaryRow).toBeGreaterThan(thoughtRow);
			expect(answerRow - summaryRow).toBeGreaterThanOrEqual(2);
		},
	);

	test("counts thinking seconds and resolves to a duration", () => {
		initTheme("dark");
		vi.useFakeTimers();

		try {
			const requestRender = vi.fn();
			const message = createAssistantMessage([
				{ type: "thinking", thinking: "private reasoning" },
			]);
			const component = new AssistantMessageComponent(
				undefined,
				true,
				undefined,
				"Thinking",
				1,
				[],
				requestRender,
			);
			component.updateContent(message, true);

			vi.advanceTimersByTime(2600);
			const live = component.render(80).map(stripAnsi).join("\n");
			expect(live).toContain("Thinking 3s");
			expect(requestRender).toHaveBeenCalled();

			component.updateContent(message, false);
			vi.advanceTimersByTime(5000);
			const done = component.render(80).map(stripAnsi).join("\n");
			expect(done).toContain("Thought 3s");
			expect(done).not.toContain("Thinking");
			component.dispose();
		} finally {
			vi.useRealTimers();
		}
	});

	test("ends the thinking timer when the answer starts streaming", () => {
		initTheme("dark");
		vi.useFakeTimers();

		try {
			const component = new AssistantMessageComponent(undefined, true);
			component.updateContent(
				createAssistantMessage([
					{ type: "thinking", thinking: "private reasoning" },
				]),
				true,
			);
			vi.advanceTimersByTime(2100);
			component.updateContent(
				createAssistantMessage([
					{ type: "thinking", thinking: "private reasoning" },
					{ type: "text", text: "Here is the answer." },
				]),
				true,
			);
			vi.advanceTimersByTime(4000);

			const card = stripAnsi(component.render(80).join("\n"));
			expect(card).toContain("Thought 3s");
			expect(card).not.toContain("Thinking 7s");
			component.dispose();
		} finally {
			vi.useRealTimers();
		}
	});

	test("times a late summary from the response start", () => {
		initTheme("dark");
		vi.useFakeTimers();

		try {
			const component = new AssistantMessageComponent(
				undefined,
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
			component.updateContent(
				createAssistantMessage([{ type: "text", text: "working" }]),
				true,
			);
			vi.advanceTimersByTime(3000);

			const streaming = createAssistantMessage([
				{ type: "text", text: "working" },
				{ type: "thinking", thinking: "summary lines" },
			]);
			component.updateContent(streaming, true);
			let rendered = stripAnsi(component.render(80).join("\n"));
			expect(rendered).toContain("Thinking 3s");

			vi.advanceTimersByTime(1000);
			component.updateContent(streaming, false);
			rendered = stripAnsi(component.render(80).join("\n"));
			expect(rendered).toContain("Thought 4s");
			expect(rendered).not.toContain("Thought 1s");
			component.dispose();
		} finally {
			vi.useRealTimers();
		}
	});

	test(
		"restarts a frozen placeholder " + "timer when the summary lands late",
		() => {
			initTheme("dark");
			vi.useFakeTimers();

			try {
				const component = new AssistantMessageComponent(
					undefined,
					true,
					undefined,
					"Thinking",
					1,
					[],
					undefined,
					undefined,
					true,
					"thinkingOnly",
				);
				component.updateContent(createAssistantMessage([]), true);
				expect(stripAnsi(component.render(80).join("\n"))).toContain(
					"Thinking 1s",
				);

				vi.advanceTimersByTime(2000);
				component.updateContent(
					createAssistantMessage([{ type: "text", text: "working" }]),
					true,
				);

				vi.advanceTimersByTime(1000);
				const streaming = createAssistantMessage([
					{ type: "text", text: "working" },
					{ type: "thinking", thinking: "summary lines" },
				]);
				component.updateContent(streaming, true);
				expect(stripAnsi(component.render(80).join("\n"))).toContain(
					"Thinking 3s",
				);

				vi.advanceTimersByTime(1000);
				component.updateContent(streaming, false);
				expect(stripAnsi(component.render(80).join("\n"))).toContain(
					"Thought 4s",
				);
				component.dispose();
			} finally {
				vi.useRealTimers();
			}
		},
	);

	test("keeps the early summary timer for GPT-order thinking", () => {
		initTheme("dark");
		vi.useFakeTimers();

		try {
			const component = new AssistantMessageComponent(
				undefined,
				true,
				undefined,
				"Thinking",
				1,
				[],
				undefined,
				undefined,
				true,
				"thinkingOnly",
			);
			component.updateContent(
				createAssistantMessage([{ type: "thinking", thinking: "summary" }]),
				true,
			);

			vi.advanceTimersByTime(2000);
			component.updateContent(
				createAssistantMessage([
					{ type: "thinking", thinking: "summary" },
					{ type: "text", text: "hi" },
				]),
				true,
			);
			expect(stripAnsi(component.render(80).join("\n"))).toContain(
				"Thought 2s",
			);
			component.dispose();
		} finally {
			vi.useRealTimers();
		}
	});

	test("does not italicize the thinking card", () => {
		initTheme("dark");
		const component = new AssistantMessageComponent(
			createAssistantMessage([
				{ type: "thinking", thinking: "private reasoning" },
			]),
			true,
		);
		const labelLine = component
			.render(80)
			.find((line) => stripAnsi(line).includes("Thought"));

		expect(labelLine).toBeDefined();
		expect(labelLine).not.toContain("\x1b[3m");
	});

	test("preserves a custom thinking card label", () => {
		initTheme("dark");
		const component = new AssistantMessageComponent(
			undefined,
			true,
			undefined,
			"Pondering",
		);
		component.updateContent(
			createAssistantMessage([
				{ type: "thinking", thinking: "private reasoning" },
			]),
			true,
		);

		expect(stripAnsi(component.render(80).join("\n"))).toContain("Pondering");

		component.setHiddenThinkingLabel("Musing");
		const updated = stripAnsi(component.render(80).join("\n"));
		expect(updated).toContain("Musing");
		expect(updated).not.toContain("Pondering");
	});

	test(
		"keeps user prompts and streaming assistant replies in " +
			"the same centered column",
		() => {
			initTheme("dark");
			const column = new CenteredColumn(100);
			const user = new UserMessageComponent("question");
			column.addChild(user);
			const assistant = new AssistantMessageComponent();
			assistant.updateContent(
				createAssistantMessage([{ type: "text", text: "answer" }]),
				true,
			);
			column.addChild(assistant);

			const lines = column.render(160).map(stripAnsi);
			expect(
				lines
					.find((line) => line.includes("question"))
					?.indexOf("question"),
			).toBe(31);
			expect(
				lines.find((line) => line.includes("answer"))?.indexOf("answer"),
			).toBe(31);
		},
	);

	test(
		"uses the full width when the terminal " +
			"is too narrow for two columns",
		() => {
			initTheme("dark");
			const component = new AssistantMessageComponent(
				createAssistantMessage([{ type: "text", text: "answer" }]),
			);
			const lines = component.render(18).map(stripAnsi);
			expect(
				lines.find((line) => line.includes("answer"))?.indexOf("answer"),
			).toBe(1);
			expect(lines.every((line) => visibleWidth(line) <= 18)).toBe(true);
		},
	);

	test("chains Markdown transformers in registration order", () => {
		initTheme("dark");
		const calls: string[] = [];
		const message = createAssistantMessage([
			{ type: "text", text: "The result is $x^2$." },
		]);
		const component = new AssistantMessageComponent(
			message,
			false,
			undefined,
			"Thinking...",
			1,
			[
				(markdown, context) => {
					calls.push("formula");
					expect(context).toEqual({
						messageType: "assistant",
						isStreaming: false,
						availableWidth: 78,
					});
					return markdown.replace("$x^2$", "x²");
				},
				(markdown) => {
					calls.push("suffix");
					return `${markdown} Done.`;
				},
			],
		);

		expect(stripAnsi(component.render(80).join("\n"))).toContain(
			"The result is x². Done.",
		);
		expect(calls).toEqual(["formula", "suffix"]);
	});

	test("identifies partial assistant Markdown as streaming", () => {
		initTheme("dark");
		const streamingStates: boolean[] = [];
		const message = createAssistantMessage([
			{ type: "text", text: "partial" },
		]);
		const component = new AssistantMessageComponent(
			undefined,
			false,
			undefined,
			"Thinking...",
			1,
			[
				(markdown, context) => {
					streamingStates.push(context.isStreaming);
					return context.isStreaming
						? markdown
						: `${markdown} transformed`;
				},
			],
		);

		component.updateContent(message, true);
		expect(stripAnsi(component.render(80).join("\n"))).not.toContain(
			"transformed",
		);

		component.updateContent(message, false);
		expect(stripAnsi(component.render(80).join("\n"))).toContain(
			"partial transformed",
		);
		expect(streamingStates).toEqual([true, false]);
	});

	test("reapplies Markdown transformers when available width changes", () => {
		initTheme("dark");
		const availableWidths: number[] = [];
		const component = new AssistantMessageComponent(
			createAssistantMessage([{ type: "text", text: "answer" }]),
			false,
			undefined,
			"Thinking...",
			1,
			[
				(markdown, context) => {
					availableWidths.push(context.availableWidth);
					return `${markdown} (${context.availableWidth})`;
				},
			],
		);

		expect(stripAnsi(component.render(80).join("\n"))).toContain(
			"answer (78)",
		);
		component.render(80);
		expect(stripAnsi(component.render(60).join("\n"))).toContain(
			"answer (58)",
		);
		expect(availableWidths).toEqual([78, 58]);
	});

	test(
		"continues the Markdown transformer " + "chain when a transformer throws",
		() => {
			initTheme("dark");
			const calls: string[] = [];
			const component = new AssistantMessageComponent(
				createAssistantMessage([{ type: "text", text: "still visible" }]),
				false,
				undefined,
				"Thinking...",
				1,
				[
					(markdown) => {
						calls.push("first");
						return markdown.replace("still", "remains");
					},
					() => {
						calls.push("throw");
						throw new Error("broken transformer");
					},
					(markdown) => {
						calls.push("last");
						return `${markdown} after error`;
					},
				],
			);

			expect(stripAnsi(component.render(80).join("\n"))).toContain(
				"remains visible after error",
			);
			expect(calls).toEqual(["first", "throw", "last"]);
		},
	);

	test(
		"transforms text and thinking Markdown without mutating the original " +
			"message",
		() => {
			initTheme("dark");
			const message = createAssistantMessage([
				{ type: "text", text: "answer" },
				{ type: "thinking", thinking: "reasoning" },
			]);
			const component = new AssistantMessageComponent(
				message,
				false,
				undefined,
				"Thinking...",
				1,
				[
					(markdown, { messageType }) => {
						return `${messageType}:${markdown}`;
					},
				],
			);

			const rendered = stripAnsi(component.render(80).join("\n"));
			expect(rendered).toContain("assistant:answer");
			expect(rendered).toContain("assistant-thinking:reasoning");
			expect(message.content).toEqual([
				{ type: "text", text: "answer" },
				{ type: "thinking", thinking: "reasoning" },
			]);
		},
	);

	test("uses configured output padding for user messages", () => {
		initTheme("dark");

		const paddedComponent = new UserMessageComponent("hello", 1);
		const paddedLines = paddedComponent
			.render(40)
			.map((line) => stripAnsi(line).trimEnd());
		expect(paddedLines.some((line) => line.startsWith(" hello"))).toBe(true);

		const unpaddedComponent = new UserMessageComponent("hello", 0);
		const unpaddedLines = unpaddedComponent
			.render(40)
			.map((line) => stripAnsi(line).trimEnd());
		expect(unpaddedLines.some((line) => line.startsWith("hello"))).toBe(true);
	});

	test("renders prompts at the full width without a card frame", () => {
		initTheme("dark");

		const component = new UserMessageComponent("get deep context");
		const lines = component.render(80).map(stripAnsi);

		expect(lines.some((line) => line.includes("get deep context"))).toBe(
			true,
		);
		expect(lines.some((line) => line.includes("qui"))).toBe(false);
		expect(lines.every((line) => visibleWidth(line) === 80)).toBe(true);
	});

	test("renders every line of a multi-line prompt at the full width", () => {
		initTheme("dark");

		const component = new UserMessageComponent("first line\n\nsecond line");
		const lines = component.render(60).map(stripAnsi);

		expect(lines.some((line) => line.includes("first line"))).toBe(true);
		expect(lines.some((line) => line.includes("second line"))).toBe(true);
		expect(lines.every((line) => visibleWidth(line) === 60)).toBe(true);
	});
});
