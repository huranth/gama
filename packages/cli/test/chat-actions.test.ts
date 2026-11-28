// CHAT ACTIONS ----------------------------------------------------------------

import type { AssistantMessage, Usage } from "@huranth/gama-ai";
import {
	backgroundAnsi,
	type Component,
	Container,
	colorToOklch,
	type MarkdownTheme,
	type Spacer,
	type TuiMouseEvent,
} from "@huranth/gama-tui";
import { beforeAll, describe, expect, it } from "vitest";
import type { TermApp } from "../src/term/app.ts";
import {
	addChatChild,
	addMessageToChat,
	dropChatChild,
	ensureActions,
	finishAssistantMessage,
	renderSessionItems,
	startAssistantMessage,
	tickAnswerPacer,
	trackActivity,
	updateActivity,
} from "../src/term/chat.ts";
import {
	handleAgentEnd,
	handleAgentSettled,
	handleAgentStart,
	handleMessageEnd,
	handleMessageStart,
	handleMessageUpdate,
} from "../src/term/events.ts";
import { ActionsBlockComponent } from "../src/term/parts/actions.ts";
import type {
	ActivityLineComponent,
	ActivityRecord,
} from "../src/term/parts/activity.ts";
import { AssistantMessageComponent } from "../src/term/parts/assistant-message.ts";
import { toolCardPalette } from "../src/term/parts/card.ts";
import { getMarkdownTheme, initTheme, theme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// CONSTANTS -------------------------------------------------------------------

const USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

// assistant

function assistant(
	content: AssistantMessage["content"],
	stopReason: AssistantMessage["stopReason"] = "stop",
	textPhaseAware = false,
): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "test",
		provider: "test",
		model: "test",
		usage: USAGE,
		stopReason,
		timestamp: 0,
		...(textPhaseAware ? { textPhaseAware: true } : {}),
	} as AssistantMessage;
}

// phase signature

function phaseSignature(phase: "commentary" | "done"): string {
	return JSON.stringify({ v: 1, id: `msg_${phase}`, phase });
}

// make mode

function makeMode() {
	const mode = {
		chatContainer: new Container(),
		currentActions: undefined as ActionsBlockComponent | undefined,
		currentActionsSpacer: null as Spacer | null,
		actionsHaveWork: false,
		streamingComponent: undefined as AssistantMessageComponent | undefined,
		streamingMessage: undefined as AssistantMessage | undefined,
		streamingSpacer: null as Spacer | null,
		answerComponent: undefined as AssistantMessageComponent | undefined,
		answerSpacer: null as Spacer | null,
		renderedAnswerComponent: undefined as
			| AssistantMessageComponent
			| undefined,
		renderedAnswerMessage: undefined as AssistantMessage | undefined,
		streamingInActions: false,
		agentRunAborted: false,
		clearStatusIndicator: () => {},
		showError: () => {},
		settingsManager: { getShowTerminalProgress: () => false },
		checkShutdownRequested: async () => {},
		activityByToolId: new Map<
			string,
			{ record: ActivityRecord; line?: ActivityLineComponent }
		>(),
		pendingToolCalls: new Set<string>(),
		deferredReasoning: new Set<string>(),
		toolOutputExpanded: false,
		hideThinkingBlock: false,
		hiddenThinkingLabel: "Thinking",
		outputPad: 1,
		cacheColdWarningShown: true,
		ui: { requestRender: () => {} },
		sessionManager: { getCwd: () => process.cwd() },
		footer: {
			setStreamingUsage: () => {},
			clearStreamingUsage: () => {},
			invalidate: () => {},
		},
		session: {
			thinkingLevel: "off",
			retryAttempt: 0,
			isStreaming: false,
			modelRuntime: { getModel: () => undefined },
			model: undefined,
		},
		estimateStreamingOutputTokens: () => 0,
		isSilentTool: () => true,
		settleRunningActivities: () => {},
		maybeShowThinkingDropNotice: () => {},
		maybeWarnAboutCacheCold: () => {},
		getMarkdownThemeWithSettings: () => getMarkdownTheme() as MarkdownTheme,
		getMarkdownTransformers: () => [],
		updatePendingMessagesDisplay: () => {},
		getUserMessageText: (message: { content: unknown }) =>
			typeof message.content === "string" ? message.content : "",
		configurePromptSummary: () => {},
		ensureActions: () => ensureActions(mode as unknown as TermApp),
		addChatChild: (component: Component) =>
			addChatChild(mode as unknown as TermApp, component),
		dropChatChild: (component: Component, spacer: Spacer | null) =>
			dropChatChild(mode as unknown as TermApp, component, spacer),
		addMessageToChat: (
			message: Parameters<typeof addMessageToChat>[1],
			options?: Parameters<typeof addMessageToChat>[2],
		) => addMessageToChat(mode as unknown as TermApp, message, options),
		trackActivity: (id: string, name: string, args: unknown) =>
			trackActivity(mode as unknown as TermApp, id, name, args),
		updateActivity: (id: string, update: Partial<ActivityRecord>) =>
			updateActivity(mode as unknown as TermApp, id, update),
	};
	return mode;
}

// start

function start(
	mode: ReturnType<typeof makeMode>,
	message: AssistantMessage,
): void {
	startAssistantMessage(mode as unknown as TermApp, message);
}

// finish

function finish(
	mode: ReturnType<typeof makeMode>,
	message: AssistantMessage,
): void {
	finishAssistantMessage(mode as unknown as TermApp, message);
}

// end run

function endRun(
	mode: ReturnType<typeof makeMode>,
	messages: AssistantMessage[],
): void {
	handleAgentEnd(
		mode as unknown as TermApp,
		{
			type: "agent_end",
			messages,
			willRetry: false,
		} as Parameters<typeof handleAgentEnd>[1],
	);
}

// render

function render(component: Component): string {
	return stripAnsi(component.render(80).join("\n"));
}

// click label

function clickLabel(component: Component, label: string): void {
	const lines = component.render(80);
	const row = lines.findIndex((line) => stripAnsi(line).includes(label));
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
	};
	expect(component.handleMouse?.(event)?.handled).toBe(true);
}

describe("assistant response visibility", () => {
	beforeAll(() => initTheme("dark"));

	it("creates Actions for every message and keeps raw thinking and narration behind Show more", () => {
		const mode = makeMode();
		const message = assistant([
			{ type: "thinking", thinking: "map the wrapper first" },
			{ type: "text", text: "looking at the wrapper" },
			{
				type: "toolCall",
				id: "t1",
				name: "read",
				arguments: { path: "a.ts" },
			},
		]);

		start(mode, message);
		expect(mode.currentActions).toBeDefined();
		expect(render(mode.chatContainer)).toContain("Actions");
		expect(render(mode.chatContainer)).not.toContain(
			"looking at the wrapper",
		);
		expect(render(mode.chatContainer)).not.toContain("map the wrapper first");

		clickLabel(mode.currentActions!, "Actions");
		const summary = render(mode.currentActions!);
		expect(summary).toContain("Thought 1");
		expect(summary).toContain("Show more");
		expect(summary).not.toContain("map the wrapper first");
		expect(summary).not.toContain("looking at the wrapper");

		clickLabel(mode.currentActions!, "Show more");
		const details = render(mode.currentActions!);
		expect(details).toContain("map the wrapper first");
		expect(details).toContain("looking at the wrapper");
		expect(details).not.toContain("Thought");
	});

	it("waits for model output before showing Actions on a live message", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([], "pending"),
		} as Start);
		expect(mode.currentActions).toBeUndefined();
		expect(render(mode.chatContainer)).not.toContain("Actions");

		handleMessageUpdate(term, {
			type: "message_update",
			message: assistant([{ type: "text", text: "hi" }], "pending"),
		} as Update);
		expect(mode.currentActions).toBeDefined();
		expect(render(mode.chatContainer)).toContain("Actions");
	});

	it("does not show Actions for an empty failed attempt", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const failed = assistant([], "error");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([], "pending"),
		} as Start);
		handleMessageEnd(term, { type: "message_end", message: failed } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [failed],
			willRetry: true,
		} as AgentEnd);

		expect(mode.currentActions).toBeUndefined();
		expect(render(mode.chatContainer)).not.toContain("Actions");
	});

	it("still shows Actions for an empty successful message", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([], "pending"),
		} as Start);
		expect(mode.currentActions).toBeUndefined();
		handleMessageEnd(term, {
			type: "message_end",
			message: assistant([]),
		} as End);

		expect(mode.currentActions).toBeDefined();
		expect(render(mode.chatContainer)).toContain("Actions");
	});

	it("paints the Actions heading darker than its body", () => {
		const mode = makeMode();
		const message = assistant([
			{
				type: "toolCall",
				id: "t1",
				name: "read",
				arguments: { path: "a.ts" },
			},
		]);

		start(mode, message);
		clickLabel(mode.currentActions!, "Actions");
		const lines = mode.currentActions!.render(80);
		const header = lines.find((line) => stripAnsi(line).includes("Actions"));
		const body = lines.find((line) =>
			stripAnsi(line).includes("No tools yet"),
		);
		const palette = toolCardPalette();
		const heading = colorToOklch(palette.heading);
		const content = colorToOklch(palette.body);
		const base = colorToOklch(theme.colors.toolPendingBg);

		expect(heading.l).toBeLessThan(base.l);
		expect(content.l).toBeGreaterThan(base.l);
		expect(heading.h).toBeCloseTo(content.h, 0);
		expect(heading.c).toBeGreaterThan(0.01);
		expect(header).toContain(
			backgroundAnsi(palette.heading, theme.getColorMode()),
		);
		expect(body).toContain(
			backgroundAnsi(palette.body, theme.getColorMode()),
		);
	});

	it("shows a casual answer when its message ends", () => {
		const mode = makeMode();
		const message = assistant([
			{ type: "thinking", thinking: "just answer casually" },
			{ type: "text", text: "Doing good." },
		]);

		start(mode, message);
		const actions = mode.currentActions;
		expect(actions).toBeDefined();
		expect(render(mode.chatContainer)).toContain("Actions");
		expect(render(mode.chatContainer)).not.toContain("Doing good.");
		expect(render(mode.chatContainer)).not.toContain("just answer casually");

		finish(mode, message);
		expect(render(mode.chatContainer)).toContain("Doing good.");
		expect(render(mode.chatContainer)).not.toContain("just answer casually");
		expect(render(mode.chatContainer)).not.toContain("Thought");
		actions!.setExpanded(true);
		expect(render(actions!)).toContain("just answer casually");
	});

	it("keeps tool cards when the final answer has no visible content", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const work = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		start(mode, work);
		trackActivity(term, "t1", "read", { path: "a.ts" });
		updateActivity(term, "t1", {
			status: "success",
			result: { content: [] },
		});
		finish(mode, work);

		const empty = assistant([]);
		start(mode, empty);
		finish(mode, empty);
		const actions = mode.currentActions;
		endRun(mode, [empty]);

		expect(actions).toBeDefined();
		expect(render(mode.chatContainer)).toContain("Worked");
		actions!.setExpanded(true);
		expect(render(actions!)).toContain("read a.ts");
	});

	it("keeps thinking and tool-loop text in Actions", () => {
		const mode = makeMode();
		const args = { path: "a.ts" };
		const message = assistant(
			[
				{ type: "thinking", thinking: "planning thought" },
				{ type: "text", text: "response prose" },
				{ type: "toolCall", id: "t1", name: "read", arguments: args },
			],
			"toolUse",
		);
		const term = mode as unknown as TermApp;

		start(mode, message);
		trackActivity(term, "t1", "read", args);
		updateActivity(term, "t1", {
			status: "success",
			result: { content: [] },
		});
		finish(mode, message);

		expect(render(mode.chatContainer)).not.toContain("planning thought");
		expect(render(mode.chatContainer)).not.toContain("response prose");
		mode.currentActions!.setExpanded(true);
		const actions = render(mode.currentActions!);
		expect(actions).toContain("planning thought");
		expect(actions).toContain("response prose");
		expect(render(mode.currentActions!)).toContain("read a.ts");
		expect(render(mode.currentActions!)).not.toContain("Thought");
	});

	it("keeps every tool-loop thought and commentary in Actions", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant(
			[
				{ type: "thinking", thinking: "first raw thought" },
				{ type: "text", text: "first commentary" },
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);
		const second = assistant(
			[
				{ type: "thinking", thinking: "second raw thought" },
				{ type: "text", text: "second commentary" },
				{
					type: "toolCall",
					id: "t2",
					name: "read",
					arguments: { path: "b.ts" },
				},
			],
			"toolUse",
		);

		start(mode, first);
		trackActivity(term, "t1", "read", { path: "a.ts" });
		finish(mode, first);
		start(mode, second);
		trackActivity(term, "t2", "read", { path: "b.ts" });
		finish(mode, second);

		const chat = render(mode.chatContainer);
		expect(chat).not.toContain("first raw thought");
		expect(chat).not.toContain("second raw thought");
		expect(chat).not.toContain("first commentary");
		expect(chat).not.toContain("second commentary");
		expect(chat).not.toContain("Thought");

		mode.currentActions!.setExpanded(true);
		const actions = render(mode.currentActions!);
		expect(actions).toContain("first raw thought");
		expect(actions).toContain("second raw thought");
		expect(actions).toContain("first commentary");
		expect(actions).toContain("second commentary");
		expect(actions).not.toContain("Thought");
	});

	it("keeps final reasoning in Actions and the answer in chat", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const work = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		start(mode, work);
		trackActivity(term, "t1", "read", { path: "a.ts" });
		finish(mode, work);

		const message = assistant([
			{ type: "thinking", thinking: "deep thought" },
			{ type: "text", text: "final answer" },
		]);
		start(mode, message);
		const actions = mode.currentActions;
		expect(render(mode.chatContainer)).not.toContain("final answer");
		expect(render(mode.chatContainer)).not.toContain("deep thought");
		finish(mode, message);

		expect(render(mode.chatContainer)).toContain("final answer");
		expect(render(mode.chatContainer)).not.toContain("deep thought");
		expect(render(mode.chatContainer)).not.toContain("Thought");
		actions!.setExpanded(true);
		expect(render(actions!)).toContain("deep thought");
		expect(render(actions!)).not.toContain("final answer");
		expect(render(actions!)).not.toContain("Thought");
	});

	it("keeps a thinking-only final answer out of chat", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const work = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		start(mode, work);
		trackActivity(term, "t1", "read", { path: "a.ts" });
		finish(mode, work);

		const thinkingOnly = assistant([
			{ type: "thinking", thinking: "final reasoning" },
		]);
		start(mode, thinkingOnly);
		finish(mode, thinkingOnly);
		const actions = mode.currentActions;
		endRun(mode, [thinkingOnly]);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("Worked");
		expect(chat).not.toContain("final reasoning");
		expect(chat).not.toContain("Thought");

		actions!.setExpanded(true);
		expect(render(actions!)).toContain("final reasoning");
	});

	it("keeps an aborted follow-up thought in Actions and out of chat", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const work = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		start(mode, work);
		trackActivity(term, "t1", "read", { path: "a.ts" });
		finish(mode, work);

		const stopped = assistant(
			[
				{ type: "thinking", thinking: "still working" },
				{ type: "text", text: "draft answer" },
			],
			"aborted",
		);
		start(mode, stopped);
		finish(mode, stopped);
		const workActions = mode.currentActions;
		endRun(mode, [stopped]);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("Stopped");
		expect(chat).not.toContain("still working");
		expect(chat).not.toContain("draft answer");
		expect(chat).not.toContain("Thought");

		workActions!.setExpanded(true);
		const actions = render(workActions!);
		expect(actions).toContain("still working");
		expect(actions).not.toContain("draft answer");
		expect(actions).not.toContain("Aborted");
		expect(actions).not.toContain("Thought");
	});

	it("keeps aborted thinking and text in Actions", () => {
		const mode = makeMode();
		const message = assistant(
			[
				{ type: "thinking", thinking: "stopped thought" },
				{ type: "text", text: "stopped here" },
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"aborted",
		);

		start(mode, message);
		finish(mode, message);
		const actions = mode.currentActions;
		endRun(mode, [message]);

		expect(render(mode.chatContainer)).toContain("Stopped");
		expect(render(mode.chatContainer)).not.toContain("stopped thought");
		expect(render(mode.chatContainer)).not.toContain("stopped here");
		actions!.setExpanded(true);
		expect(render(actions!)).toContain("stopped thought");
		expect(render(actions!)).toContain("stopped here");
		expect(render(actions!)).not.toContain("Aborted");
		expect(render(actions!)).not.toContain("Thought");
	});

	it("keeps an intermediate reply out of chat through the event path", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const args = { path: "a.ts" };
		const started = assistant([]);
		const partial = assistant(
			[
				{
					type: "text",
					text: "leaked?",
					textSignature: phaseSignature("commentary"),
				},
			],
			"pending",
		);
		const updated = assistant(
			[
				{
					type: "text",
					text: "leaked?",
					textSignature: phaseSignature("commentary"),
				},
				{ type: "toolCall", id: "t1", name: "read", arguments: args },
			],
			"toolUse",
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		expect(render(mode.chatContainer)).not.toContain("leaked?");
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("leaked?");
		handleMessageUpdate(term, {
			type: "message_update",
			message: updated,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("leaked?");
		handleMessageEnd(term, { type: "message_end", message: updated } as End);

		expect(render(mode.chatContainer)).not.toContain("leaked?");
		mode.currentActions!.setExpanded(true);
		expect(render(mode.currentActions!)).toContain("leaked?");
	});

	it("commits a final-phase block when its tool message ends", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const started = assistant([], "pending", true);
		const partial = assistant(
			[
				{
					type: "text",
					text: "streamed answer",
					textSignature: phaseSignature("done"),
				},
			],
			"stop",
			true,
		);
		const updated = assistant(
			[
				{
					type: "text",
					text: "streamed answer",
					textSignature: phaseSignature("done"),
				},
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("streamed answer");

		handleMessageUpdate(term, {
			type: "message_update",
			message: updated,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("streamed answer");

		mode.currentActions!.setExpanded(true);
		const actions = render(mode.currentActions!);
		expect(actions).not.toContain("streamed answer");
		mode.currentActions!.setExpanded(false);

		handleMessageEnd(term, { type: "message_end", message: updated } as End);
		expect(render(mode.chatContainer)).toContain("streamed answer");
	});

	it("completes an in-flight reveal when a new message starts", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const longFinal =
			"The settled answer streams head first while the tail still waits behind the pacer reveal.";
		const pending = assistant([{ type: "text", text: longFinal }], "pending");
		const complete = assistant([{ type: "text", text: longFinal }], "stop");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: pending,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("settled answer");

		handleMessageEnd(term, { type: "message_end", message: complete } as End);
		expect(render(mode.chatContainer)).toContain("The settled answer");
		expect(render(mode.chatContainer)).not.toContain("pacer reveal");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		const chat = render(mode.chatContainer);
		expect(chat).toContain("The settled answer");
		expect(chat).toContain("pacer reveal");
	});

	it("keeps a completed phase-less answer when another message starts", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const message = assistant(
			[{ type: "text", text: "Checking the wrappers" }],
			"stop",
		);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, { type: "message_update", message } as Update);
		handleMessageEnd(term, { type: "message_end", message } as End);
		expect(render(mode.chatContainer)).toContain("Checking the wrappers");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		expect(render(mode.chatContainer)).toContain("Checking the wrappers");
	});

	it("keeps a completed intermediate answer in chat when work follows", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const narration = assistant([
			{ type: "text", text: "intermediate answer" },
		]);
		const work = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: narration,
		} as Update);
		handleMessageEnd(term, {
			type: "message_end",
			message: narration,
		} as End);
		expect(render(mode.chatContainer)).toContain("intermediate answer");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: work,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: work } as End);
		const actions = mode.currentActions;
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [work],
			willRetry: false,
		} as AgentEnd);

		expect(render(mode.chatContainer)).toContain("intermediate answer");
		actions!.setExpanded(true);
		expect(render(actions!)).not.toContain("intermediate answer");
	});

	it("keeps intermediate thinking in Actions and text in chat", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const narration = assistant([
			{ type: "thinking", thinking: "checking first" },
			{ type: "text", text: "intermediate note" },
		]);
		const work = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);
		const final = assistant([{ type: "text", text: "final answer" }]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: narration,
		} as Update);
		handleMessageEnd(term, {
			type: "message_end",
			message: narration,
		} as End);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: work,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: work } as End);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: final,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: final } as End);
		const actions = mode.currentActions;
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [final],
			willRetry: false,
		} as AgentEnd);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("final answer");
		expect(chat).toContain("intermediate note");
		expect(chat).not.toContain("checking first");
		actions!.setExpanded(true);
		const details = render(actions!);
		expect(details).not.toContain("intermediate note");
		expect(details).toContain("checking first");
	});

	it("keeps a settled final answer when the next turn starts", async () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant([{ type: "text", text: "first final" }]);
		const second = assistant([{ type: "text", text: "second final" }]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageEnd(term, { type: "message_end", message: first } as End);
		expect(render(mode.chatContainer)).toContain("first final");
		await handleAgentSettled(term);

		handleMessageStart(term, {
			type: "message_start",
			message: { role: "user", content: "next turn", timestamp: 0 },
		} as Start);
		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		expect(render(mode.chatContainer)).toContain("first final");

		handleMessageEnd(term, { type: "message_end", message: second } as End);
		const chat = render(mode.chatContainer);
		expect(chat).toContain("first final");
		expect(chat).toContain("second final");
	});

	it("keeps a completed final answer when a steering message starts before settle", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant([{ type: "text", text: "first final" }]);
		const second = assistant([{ type: "text", text: "second final" }]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageEnd(term, { type: "message_end", message: first } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first],
			willRetry: false,
		} as AgentEnd);
		expect(render(mode.chatContainer)).toContain("first final");

		handleMessageStart(term, {
			type: "message_start",
			message: { role: "user", content: "steering", timestamp: 0 },
		} as Start);
		expect(render(mode.chatContainer)).toContain("first final");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: second,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: second } as End);
		const chat = render(mode.chatContainer);
		expect(chat).toContain("first final");
		expect(chat).toContain("second final");
	});

	it("keeps a completed final answer when a later run ends without one", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant([{ type: "text", text: "first final" }]);
		const work = assistant(
			[
				{
					type: "text",
					text: "Checking the file",
					textSignature: phaseSignature("commentary"),
				},
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageEnd(term, { type: "message_end", message: first } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first],
			willRetry: false,
		} as AgentEnd);
		expect(render(mode.chatContainer)).toContain("first final");

		handleMessageStart(term, {
			type: "message_start",
			message: { role: "user", content: "continue", timestamp: 0 },
		} as Start);
		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: work,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: work } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [work],
			willRetry: false,
		} as AgentEnd);
		expect(render(mode.chatContainer)).toContain("first final");
	});

	it("does not duplicate a settled final answer when agent_end repeats", async () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant([{ type: "text", text: "first final" }]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageEnd(term, { type: "message_end", message: first } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first],
			willRetry: false,
		} as AgentEnd);
		await handleAgentSettled(term);

		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first],
			willRetry: false,
		} as AgentEnd);
		const chat = render(mode.chatContainer);
		expect(chat.match(/first final/g)).toHaveLength(1);
	});

	it("replaces a final answer when a retry follows a failed message", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant([{ type: "text", text: "first final" }]);
		const failed = assistant(
			[{ type: "text", text: "trying again" }],
			"error",
		);
		const retried = assistant([{ type: "text", text: "retry final" }]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageEnd(term, { type: "message_end", message: first } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first],
			willRetry: false,
		} as AgentEnd);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: failed,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: failed } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first, failed],
			willRetry: true,
		} as AgentEnd);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: retried,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: retried } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first, failed, retried],
			willRetry: false,
		} as AgentEnd);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("retry final");
		expect(chat).toContain("first final");
	});

	it("mounts the settled answer once and keeps it through agent end", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const partial = assistant(
			[
				{
					type: "text",
					text: "streaming",
					textSignature: phaseSignature("done"),
				},
			],
			"pending",
			true,
		);
		const complete = assistant(
			[
				{
					type: "text",
					text: "streaming answer",
					textSignature: phaseSignature("done"),
				},
			],
			"stop",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([], "pending", true),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		expect(mode.answerComponent).toBeUndefined();
		expect(render(mode.chatContainer)).not.toContain("streaming");

		handleMessageUpdate(term, {
			type: "message_update",
			message: complete,
		} as Update);
		expect(mode.answerComponent).toBeUndefined();
		expect(render(mode.chatContainer)).not.toContain("streaming");

		handleMessageEnd(term, { type: "message_end", message: complete } as End);
		const component = mode.renderedAnswerComponent;
		expect(component).toBeDefined();
		expect(render(mode.chatContainer)).toContain("streaming answer");
		expect(
			mode.chatContainer.children.filter((child) => child === component),
		).toHaveLength(1);

		handleAgentEnd(term, {
			type: "agent_end",
			messages: [complete],
			willRetry: false,
		} as AgentEnd);
		expect(
			mode.chatContainer.children.filter((child) => child === component),
		).toHaveLength(1);
		expect(
			render(mode.chatContainer).match(/streaming answer/g),
		).toHaveLength(1);
	});

	it("shows final-answer text that already has a tool call", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const started = assistant([], "pending", true);
		const updated = assistant(
			[
				{
					type: "text",
					text: "Checking the wrappers",
					textSignature: phaseSignature("done"),
				},
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: updated,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("Checking the wrappers");

		handleMessageEnd(term, { type: "message_end", message: updated } as End);
		expect(render(mode.chatContainer)).toContain("Checking the wrappers");
	});

	it("streams the settled final through the pacer instead of pasting it", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const started = assistant(
			[{ type: "thinking", thinking: "reasoning privately" }],
			"pending",
			true,
		);
		const partial = assistant(
			[
				{ type: "thinking", thinking: "reasoning privately" },
				{
					type: "text",
					text: "the answer is",
					textSignature: phaseSignature("done"),
				},
			],
			"pending",
			true,
		);
		const complete = assistant(
			[
				{ type: "thinking", thinking: "reasoning privately" },
				{
					type: "text",
					text: "the answer is 42 and here is the whole story behind it, told slowly head first",
					textSignature: phaseSignature("done"),
				},
			],
			"stop",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		let chat = render(mode.chatContainer);
		expect(chat).not.toContain("the answer is");
		expect(chat).not.toContain("reasoning privately");

		handleMessageEnd(term, { type: "message_end", message: complete } as End);
		chat = render(mode.chatContainer);
		expect(chat).toContain("the answer is 42");
		expect(chat).not.toContain("told slowly head first");
		expect(chat).not.toContain("reasoning privately");

		for (let i = 0; i < 12; i++) tickAnswerPacer(term);
		chat = render(mode.chatContainer);
		expect(chat).toContain("told slowly head first");
		expect(chat.match(/the answer is 42/g)).toHaveLength(1);
		expect(chat).not.toContain("reasoning privately");

		endRun(mode, [complete]);
		chat = render(mode.chatContainer);
		expect(chat).toContain("told slowly head first");
		expect(chat.match(/the answer is 42/g)).toHaveLength(1);
	});

	it("keeps an inline DSML call block out of the chat", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const markup = [
			"<| | DSLM | | calls>",
			'<| | DSLM | | invoke name="bash">',
			'<| | DSLM | | parameter name="command" string="true">ls -1</ | | DSLM | | parameter>',
			"</ | | DSLM | | invoke>",
			"</ | | DSLM | | calls>",
		].join("\n");
		const started = assistant([], "pending");
		const leaking = assistant(
			[{ type: "text", text: `The plan is ready.\n${markup}` }],
			"stop",
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: leaking,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("The plan is ready");

		handleMessageEnd(term, { type: "message_end", message: leaking } as End);
		const chat = render(mode.chatContainer);
		expect(chat).toContain("The plan is ready");
		expect(chat).not.toContain("DSLM");
		expect(chat).not.toContain("invoke");
	});

	it("reveals the done phase at settle, never the commentary", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const started = assistant(
			[{ type: "thinking", thinking: "reasoning privately" }],
			"pending",
			true,
		);
		const partial = assistant(
			[
				{ type: "thinking", thinking: "reasoning privately" },
				{
					type: "text",
					text: "Let me check.",
					textSignature: phaseSignature("commentary"),
				},
				{
					type: "text",
					text: "The answer is ",
					textSignature: phaseSignature("done"),
				},
			],
			"pending",
			true,
		);
		const complete = assistant(
			[
				{ type: "thinking", thinking: "reasoning privately" },
				{
					type: "text",
					text: "Let me check.",
					textSignature: phaseSignature("commentary"),
				},
				{
					type: "text",
					text: "The answer is 42, with the full working shown step by step head first",
					textSignature: phaseSignature("done"),
				},
			],
			"stop",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		let chat = render(mode.chatContainer);
		expect(chat).not.toContain("The answer is");
		expect(chat).not.toContain("Let me check.");

		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		chat = render(mode.chatContainer);
		expect(chat).not.toContain("The answer is");
		expect(chat).not.toContain("Let me check.");

		handleMessageUpdate(term, {
			type: "message_update",
			message: complete,
		} as Update);
		chat = render(mode.chatContainer);
		expect(chat).not.toContain("The answer is 42");
		expect(chat).not.toContain("Let me check.");

		handleMessageEnd(term, { type: "message_end", message: complete } as End);
		chat = render(mode.chatContainer);
		expect(chat).toContain("The answer is 42");
		expect(chat).not.toContain("step by step head first");
		expect(chat).not.toContain("Let me check.");
		expect(chat).not.toContain("reasoning privately");

		for (let i = 0; i < 12; i++) tickAnswerPacer(term);
		chat = render(mode.chatContainer);
		expect(chat).toContain("step by step head first");

		const actions = mode.currentActions;
		endRun(mode, [complete]);
		chat = render(mode.chatContainer);
		expect(chat).toContain("The answer is 42");
		expect(chat.match(/The answer is/g)).toHaveLength(1);
		expect(chat).not.toContain("Let me check.");
		expect(chat).not.toContain("reasoning privately");

		actions!.setExpanded(true);
		const renderedActions = render(actions!);
		expect(renderedActions).toContain("reasoning privately");
		expect(renderedActions).toContain("Let me check.");
		expect(renderedActions).not.toContain("The answer is");
	});

	it("reveals a tagged final progressively at settle instead of pasting it", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const started = assistant(
			[{ type: "thinking", thinking: "reasoning privately" }],
			"pending",
			true,
		);
		const partial = assistant(
			[
				{ type: "thinking", thinking: "reasoning privately" },
				{ type: "text", text: "The answer is " },
			],
			"pending",
			true,
		);
		const complete = assistant(
			[
				{ type: "thinking", thinking: "reasoning privately" },
				{
					type: "text",
					text: "The answer is 42, revealed head first with the tail catching up behind",
					textSignature: phaseSignature("done"),
				},
			],
			"stop",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		expect(render(mode.chatContainer)).not.toContain("The answer is");

		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("The answer is");

		handleMessageUpdate(term, {
			type: "message_update",
			message: complete,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("The answer is");

		handleMessageEnd(term, { type: "message_end", message: complete } as End);
		expect(render(mode.chatContainer)).toContain("The answer is 42");
		expect(render(mode.chatContainer)).not.toContain("catching up behind");

		for (let i = 0; i < 12; i++) tickAnswerPacer(term);
		endRun(mode, [complete]);
		expect(render(mode.chatContainer)).toContain("catching up behind");
		expect(
			render(mode.chatContainer).match(/The answer is 42/g),
		).toHaveLength(1);
	});

	it("keeps tool-loop narration out of the chat and reveals the settled answer", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const args = { path: "a.ts" };
		const commentary = assistant(
			[{ type: "text", text: "Let me check the codebase first." }],
			"pending",
			true,
		);
		const work = assistant(
			[
				{ type: "text", text: "Let me check the codebase first." },
				{ type: "toolCall", id: "t1", name: "read", arguments: args },
			],
			"toolUse",
			true,
		);
		const answer = assistant(
			[{ type: "text", text: "Found it: the wrapper caches." }],
			"stop",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: commentary,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("Let me check");
		handleMessageUpdate(term, {
			type: "message_update",
			message: work,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("Let me check");
		mode.currentActions!.setExpanded(true);
		expect(render(mode.currentActions!)).toContain("Let me check");
		handleMessageEnd(term, { type: "message_end", message: work } as End);
		mode.currentActions!.setExpanded(false);
		expect(render(mode.chatContainer)).not.toContain("Let me check");
		mode.currentActions!.setExpanded(true);
		expect(render(mode.currentActions!)).toContain("Let me check");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: answer,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("Found it");
		handleMessageEnd(term, { type: "message_end", message: answer } as End);
		mode.currentActions!.setExpanded(false);
		const chat = render(mode.chatContainer);
		expect(chat).toContain("Found it: the wrapper caches.");
		expect(chat).not.toContain("Let me check");
	});

	it("never shows phaseless tool-loop narration in the chat", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const args = { command: "ls", timeout: 60 };
		const first = assistant(
			[
				{ type: "text", text: "Listing the crates first." },
				{ type: "toolCall", id: "t1", name: "bash", arguments: args },
			],
			"toolUse",
		);
		const narration = assistant(
			[
				{
					type: "text",
					text: "More crates than listed: let me look at the root myself.",
				},
			],
			"pending",
		);
		const work = assistant(
			[
				{
					type: "text",
					text: "More crates than listed: let me look at the root myself.",
				},
				{ type: "toolCall", id: "t2", name: "bash", arguments: args },
			],
			"toolUse",
		);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageEnd(term, { type: "message_end", message: first } as End);
		expect(render(mode.chatContainer)).not.toContain("Listing the crates");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: narration,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("More crates");
		handleMessageUpdate(term, {
			type: "message_update",
			message: work,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("More crates");
		mode.currentActions!.setExpanded(true);
		expect(render(mode.currentActions!)).toContain("More crates");
		handleMessageEnd(term, { type: "message_end", message: work } as End);
		mode.currentActions!.setExpanded(false);
		expect(render(mode.chatContainer)).not.toContain("More crates");
		mode.currentActions!.setExpanded(true);
		expect(render(mode.currentActions!)).toContain("More crates");
	});

	it("mounts a short untagged final whole once its message ends", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const started = assistant([], "pending");
		const partial = assistant(
			[{ type: "text", text: "The answer is " }],
			"pending",
		);
		const complete = assistant(
			[{ type: "text", text: "The answer is 42" }],
			"stop",
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("The answer is");

		handleMessageEnd(term, { type: "message_end", message: complete } as End);
		expect(render(mode.chatContainer)).toContain("The answer is 42");

		handleAgentEnd(term, {
			type: "agent_end",
			messages: [complete],
			willRetry: false,
		} as AgentEnd);
		const chat = render(mode.chatContainer);
		expect(chat).toContain("The answer is 42");
		expect(chat.match(/The answer is/g)).toHaveLength(1);
	});

	it("mounts a short unphased final whole once its message ends", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const started = assistant([], "pending", true);
		const partial = assistant(
			[{ type: "text", text: "The answer is " }],
			"pending",
			true,
		);
		const complete = assistant(
			[{ type: "text", text: "The answer is 42" }],
			"stop",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("The answer is");

		handleMessageEnd(term, { type: "message_end", message: complete } as End);
		expect(render(mode.chatContainer)).toContain("The answer is 42");

		handleAgentEnd(term, {
			type: "agent_end",
			messages: [complete],
			willRetry: false,
		} as AgentEnd);
		const chat = render(mode.chatContainer);
		expect(chat).toContain("The answer is 42");
		expect(chat.match(/The answer is/g)).toHaveLength(1);
	});

	it("keeps unphased text in chat when tagged commentary is present", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const message = assistant(
			[
				{
					type: "text",
					text: "Let me check.",
					textSignature: phaseSignature("commentary"),
				},
				{ type: "text", text: "The answer is 42" },
			],
			"stop",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([], "pending", true),
		} as Start);
		expect(render(mode.chatContainer)).not.toContain("Let me check.");

		handleMessageEnd(term, { type: "message_end", message } as End);
		const chat = render(mode.chatContainer);
		expect(chat).not.toContain("Let me check.");
		expect(chat).toContain("The answer is 42");
	});

	it("hands narration to the card when a tool call follows", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const args = { path: "a.ts" };
		const started = assistant([], "pending");
		const partial = assistant(
			[
				{ type: "thinking", thinking: "mapping the project" },
				{ type: "text", text: "Let me look." },
			],
			"pending",
		);
		const work = assistant(
			[
				{ type: "thinking", thinking: "mapping the project" },
				{ type: "text", text: "Let me look." },
				{ type: "toolCall", id: "t1", name: "read", arguments: args },
			],
			"toolUse",
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		let chat = render(mode.chatContainer);
		expect(chat).not.toContain("Let me look.");
		expect(chat).not.toContain("mapping the project");

		handleMessageUpdate(term, {
			type: "message_update",
			message: work,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("Let me look.");
		mode.currentActions!.setExpanded(true);
		expect(render(mode.currentActions!)).toContain("Let me look.");

		handleMessageEnd(term, { type: "message_end", message: work } as End);
		mode.currentActions!.setExpanded(false);
		chat = render(mode.chatContainer);
		expect(chat).not.toContain("Let me look.");
		expect(chat).not.toContain("mapping the project");
		mode.currentActions!.setExpanded(true);
		const actions = render(mode.currentActions!);
		expect(actions).toContain("mapping the project");
		expect(actions).toContain("Let me look.");
	});

	it("commits the done phase at settle, never the commentary", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const started = assistant([], "pending", true);
		const partial = assistant(
			[{ type: "text", text: "Let me check." }],
			"pending",
			true,
		);
		const complete = assistant(
			[
				{
					type: "text",
					text: "Let me check.",
					textSignature: phaseSignature("commentary"),
				},
				{
					type: "text",
					text: "The answer is 42",
					textSignature: phaseSignature("done"),
				},
			],
			"stop",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: started,
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		let chat = render(mode.chatContainer);
		expect(chat).not.toContain("The answer is");
		expect(chat).not.toContain("Let me check.");

		handleMessageUpdate(term, {
			type: "message_update",
			message: complete,
		} as Update);
		chat = render(mode.chatContainer);
		expect(chat).not.toContain("The answer is 42");
		expect(chat).not.toContain("Let me check.");

		handleMessageEnd(term, { type: "message_end", message: complete } as End);
		chat = render(mode.chatContainer);
		expect(chat).toContain("The answer is 42");

		const actions = mode.currentActions;
		endRun(mode, [complete]);
		chat = render(mode.chatContainer);
		expect(chat).toContain("The answer is 42");
		expect(chat.match(/The answer is/g)).toHaveLength(1);
		expect(chat).not.toContain("Let me check.");

		actions!.setExpanded(true);
		expect(render(actions!)).toContain("Let me check.");
	});

	it("shows a casual answer as soon as its message ends", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const message = assistant([
			{ type: "thinking", thinking: "private thought" },
			{ type: "text", text: "final words" },
		]);

		handleMessageStart(term, { type: "message_start", message } as Start);
		const actions = mode.currentActions;
		expect(actions).toBeDefined();
		expect(render(mode.chatContainer)).toContain("Actions");
		expect(render(mode.chatContainer)).not.toContain("final words");
		expect(render(mode.chatContainer)).not.toContain("private thought");

		handleMessageEnd(term, { type: "message_end", message } as End);
		expect(render(mode.chatContainer)).toContain("final words");
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [message],
			willRetry: false,
		} as AgentEnd);
		expect(render(mode.chatContainer)).toContain("final words");
		expect(render(mode.chatContainer)).not.toContain("private thought");
		expect(render(mode.chatContainer)).not.toContain("Thought");
		expect(actions).toBeDefined();
	});

	it("keeps the final answer visible and keeps the next prompt usable", async () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const text =
			"The complete final answer arrives after the run and stays visible.";
		const partial = assistant([
			{ type: "text", text: "The complete final answer arrives" },
		]);
		const message = assistant([{ type: "text", text }]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("The complete final");
		handleMessageEnd(term, { type: "message_end", message } as End);
		let chat = render(mode.chatContainer);
		expect(chat).toContain("The complete");
		expect(chat).not.toContain("stays visible.");

		for (let i = 0; i < 12; i++) tickAnswerPacer(term);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [message],
			willRetry: false,
		} as AgentEnd);
		chat = render(mode.chatContainer);
		expect(chat).toContain(text);
		expect(chat.match(/The complete final answer arrives/g)).toHaveLength(1);
		await handleAgentSettled(term);

		handleMessageStart(term, {
			type: "message_start",
			message: { role: "user", content: "use hands", timestamp: 0 },
		} as Start);
		chat = render(mode.chatContainer);
		expect(chat).toContain("use hands");
		expect(chat.match(/The complete final answer arrives/g)).toHaveLength(1);
	});

	it("shows only the last final after multiple internal runs in one turn", () => {
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant([
			{ type: "text", text: "provisional hand wake answer" },
		]);
		const last = assistant([{ type: "text", text: "the one final answer" }]);

		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first],
			willRetry: false,
		} as AgentEnd);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [last],
			willRetry: false,
		} as AgentEnd);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("the one final answer");
		expect(chat).not.toContain("provisional hand wake answer");
	});

	it("replaces a final answer when an empty run ends between finals", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant([{ type: "text", text: "first final" }]);
		const last = assistant([{ type: "text", text: "the one final answer" }]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageEnd(term, { type: "message_end", message: first } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first],
			willRetry: false,
		} as AgentEnd);

		handleAgentEnd(term, {
			type: "agent_end",
			messages: [],
			willRetry: false,
		} as AgentEnd);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: last,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: last } as End);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("the one final answer");
		expect(chat).toContain("first final");
	});

	it("keeps a completed final when another assistant message starts", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const message = assistant(
			[
				{
					type: "text",
					text: "completed answer",
					textSignature: phaseSignature("done"),
				},
			],
			"stop",
			true,
		);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, { type: "message_update", message } as Update);
		handleMessageEnd(term, { type: "message_end", message } as End);
		expect(render(mode.chatContainer)).toContain("completed answer");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		expect(render(mode.chatContainer)).toContain("completed answer");
	});

	it("replays assistant text while the run is active", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		mode.session.isStreaming = true;
		const message = assistant([{ type: "text", text: "history narration" }]);

		renderSessionItems(term, [message]);

		expect(render(mode.chatContainer)).toContain("history narration");
	});

	it("renders a plain final history answer without an Actions block", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const final = assistant([{ type: "text", text: "final answer" }]);

		renderSessionItems(term, [final]);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("final answer");
		expect(chat).not.toMatch(/Actions|Worked/);
	});

	it("keeps history thinking in Actions while the final answer stays in chat", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const final = assistant([
			{ type: "thinking", thinking: "private reasoning" },
			{ type: "text", text: "final answer" },
		]);

		renderSessionItems(term, [final]);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("final answer");
		expect(chat).not.toContain("private reasoning");
		const actions = mode.chatContainer.children.find(
			(child): child is ActionsBlockComponent =>
				child instanceof ActionsBlockComponent,
		);
		expect(actions).toBeDefined();
		actions!.setExpanded(true);
		expect(render(actions!)).toContain("private reasoning");
	});

	it("keeps text that accompanies a history tool call in Actions", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const work = assistant(
			[
				{ type: "text", text: "checking the file" },
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);
		const final = assistant([{ type: "text", text: "final answer" }]);

		renderSessionItems(term, [work, final]);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("final answer");
		expect(chat).not.toContain("checking the file");
		const actions = mode.chatContainer.children.find(
			(child): child is ActionsBlockComponent =>
				child instanceof ActionsBlockComponent,
		);
		expect(actions).toBeDefined();
		actions!.setExpanded(true);
		expect(render(actions!)).toContain("checking the file");
	});

	it("keeps final history text in chat", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const narration = assistant([
			{ type: "text", text: "history narration" },
		]);
		const work = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		renderSessionItems(term, [narration, work]);

		expect(render(mode.chatContainer)).toContain("history narration");
		const actions = mode.chatContainer.children.find(
			(child): child is ActionsBlockComponent =>
				child instanceof ActionsBlockComponent,
		);
		expect(actions).toBeDefined();
		actions!.setExpanded(true);
		expect(render(actions!)).not.toContain("history narration");
	});

	it("puts raw hands thinking and commentary in Actions", () => {
		const mode = makeMode();
		const args = {
			action: "start",
			hands: [{ kind: "scout" }, { kind: "digger" }],
		};
		const message = assistant(
			[
				{ type: "thinking", thinking: "fan out plan" },
				{ type: "text", text: "response commentary" },
				{ type: "toolCall", id: "h1", name: "hands", arguments: args },
			],
			"toolUse",
		);

		start(mode, message);
		trackActivity(mode as unknown as TermApp, "h1", "hands", args);
		finish(mode, message);

		expect(render(mode.chatContainer)).not.toContain("hands started");
		expect(render(mode.chatContainer)).not.toContain("response commentary");
		expect(render(mode.chatContainer)).not.toContain("fan out plan");

		mode.currentActions!.setExpanded(true);
		expect(render(mode.currentActions!)).toContain("fan out plan");
		expect(render(mode.currentActions!)).toContain("response commentary");
		expect(render(mode.currentActions!)).toContain("hands started");
		expect(render(mode.currentActions!)).not.toContain("Thought");
	});

	it("shows only tool counts on the first click and work after Show more", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const message = assistant(
			[
				{ type: "text", text: "working" },
				{
					type: "toolCall",
					id: "r1",
					name: "read",
					arguments: { path: "a.ts" },
				},
				{
					type: "toolCall",
					id: "r2",
					name: "read",
					arguments: { path: "b.ts" },
				},
				{
					type: "toolCall",
					id: "w1",
					name: "write",
					arguments: { path: "c.ts" },
				},
				{
					type: "toolCall",
					id: "h1",
					name: "hands",
					arguments: {
						action: "start",
						hands: [{ kind: "scout" }, { kind: "digger" }],
					},
				},
			],
			"toolUse",
		);

		start(mode, message);
		trackActivity(term, "r1", "read", { path: "a.ts" });
		trackActivity(term, "r2", "read", { path: "b.ts" });
		trackActivity(term, "w1", "write", { path: "c.ts" });
		trackActivity(term, "h1", "hands", {
			action: "start",
			hands: [{ kind: "scout" }, { kind: "digger" }],
		});
		for (const id of ["r1", "r2", "w1"]) {
			updateActivity(term, id, {
				status: "success",
				result: { content: [] },
			});
		}
		finish(mode, message);

		clickLabel(mode.currentActions!, "Actions");
		let text = render(mode.currentActions!);
		expect(text).toContain("Show more");
		expect(text).toContain("Read 2");
		expect(text).toContain("Write 1");
		expect(text).toContain("Hands 2");
		expect(text).not.toContain("a.ts");
		expect(text).not.toContain("hands started");

		clickLabel(mode.currentActions!, "Show more");
		text = render(mode.currentActions!);
		expect(text).toContain("read a.ts");
		expect(text).toContain("hands started");
	});

	it("updates an open tool summary live", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const args = { path: "a.ts" };
		const message = assistant(
			[
				{ type: "text", text: "working" },
				{ type: "toolCall", id: "r1", name: "read", arguments: args },
			],
			"toolUse",
		);

		start(mode, message);
		trackActivity(term, "r1", "read", args);
		finish(mode, message);
		clickLabel(mode.currentActions!, "Actions");
		expect(render(mode.currentActions!)).toContain("Read 1");

		trackActivity(term, "r2", "read", { path: "b.ts" });
		expect(render(mode.currentActions!)).toContain("Read 2");
	});

	it("turns the finished header into the work time", () => {
		const mode = makeMode();
		const message = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		start(mode, message);
		trackActivity(mode as unknown as TermApp, "t1", "read", { path: "a.ts" });
		finish(mode, message);
		mode.currentActions!.setFinished();

		expect(render(mode.currentActions!)).toMatch(/Worked \d+s/);
	});

	it("does not carry an open Actions block into the next prompt", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant(
			[
				{
					type: "toolCall",
					id: "r1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		start(mode, first);
		trackActivity(term, "r1", "read", { path: "a.ts" });
		finish(mode, first);
		const previous = mode.currentActions!;
		expect(render(previous)).toContain("Actions");

		handleMessageStart(term, {
			type: "message_start",
			message: { role: "user", content: "next", timestamp: 0 },
		} as Parameters<typeof handleMessageStart>[1]);
		expect(mode.currentActions).toBeUndefined();
		expect(render(previous)).toMatch(/Worked \d+s/);

		handleAgentStart(term);
		const second = assistant(
			[
				{
					type: "toolCall",
					id: "w1",
					name: "write",
					arguments: { path: "b.ts" },
				},
			],
			"toolUse",
		);
		start(mode, second);
		trackActivity(term, "w1", "write", { path: "b.ts" });

		expect(mode.currentActions).not.toBe(previous);
		previous.setExpanded(true);
		expect(render(previous)).toContain("reading a.ts");
		expect(render(previous)).not.toContain("writing b.ts");
		mode.currentActions!.setExpanded(true);
		expect(render(mode.currentActions!)).toContain("writing b.ts");
	});

	it("never appends to a finished Actions block", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant(
			[
				{
					type: "toolCall",
					id: "r1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		start(mode, first);
		trackActivity(term, "r1", "read", { path: "a.ts" });
		finish(mode, first);
		const previous = mode.currentActions!;
		previous.setFinished(true);
		mode.session.retryAttempt = 1;
		handleAgentStart(term);
		expect(mode.currentActions).toBe(previous);

		const second = assistant(
			[
				{
					type: "toolCall",
					id: "w1",
					name: "write",
					arguments: { path: "b.ts" },
				},
			],
			"toolUse",
		);
		start(mode, second);
		trackActivity(term, "w1", "write", { path: "b.ts" });

		expect(mode.currentActions).not.toBe(previous);
		expect(render(previous)).toMatch(/Stopped \d+s/);
		previous.setExpanded(true);
		expect(render(previous)).not.toContain("writing b.ts");
		expect(render(previous)).not.toContain("Write 1");
		mode.currentActions!.setExpanded(true);
		expect(render(mode.currentActions!)).toContain("writing b.ts");
	});

	it("finishes a leftover Actions block at agent start", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const message = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		start(mode, message);
		trackActivity(term, "t1", "read", { path: "a.ts" });
		finish(mode, message);
		const previous = mode.currentActions!;

		handleAgentStart(term);

		expect(mode.currentActions).toBeUndefined();
		expect(render(previous)).toMatch(/Worked \d+s/);
	});

	it("keeps the open Actions block through a retry", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const message = assistant(
			[
				{
					type: "toolCall",
					id: "t1",
					name: "read",
					arguments: { path: "a.ts" },
				},
			],
			"toolUse",
		);

		start(mode, message);
		trackActivity(term, "t1", "read", { path: "a.ts" });
		finish(mode, message);
		const previous = mode.currentActions!;
		mode.session.retryAttempt = 1;

		handleAgentStart(term);

		expect(mode.currentActions).toBe(previous);
		expect(render(previous)).toContain("Actions");
	});

	it("settles a live stream when agent_end arrives without message_end", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const partial = assistant([
			{ type: "text", text: "Working on it, almost done" },
		]);
		const holdsAssistant = (root: Component): boolean => {
			if (root instanceof AssistantMessageComponent) return true;
			const children = (root as { children?: Component[] }).children ?? [];
			return children.some((child) => holdsAssistant(child));
		};

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		expect(mode.streamingComponent).toBeDefined();
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [partial],
			willRetry: false,
		} as AgentEnd);

		expect(mode.streamingComponent).toBeUndefined();
		expect(mode.currentActions).toBeUndefined();

		const blocks = mode.chatContainer.children.filter(
			(child) => child instanceof ActionsBlockComponent,
		);
		expect(blocks).toHaveLength(1);
		for (const block of blocks)
			(block as ActionsBlockComponent).setExpanded(true);
		const chat = render(mode.chatContainer);
		expect(chat).not.toContain("Working on it, almost done");
		expect(blocks.some((block) => holdsAssistant(block))).toBe(false);
	});

	it("drops a failed attempt from chat when its retry starts", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const first = assistant([{ type: "text", text: "first final" }]);
		const failed = assistant(
			[{ type: "text", text: "trying again" }],
			"error",
		);
		const retried = assistant([{ type: "text", text: "retry final" }]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageEnd(term, { type: "message_end", message: first } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first],
			willRetry: false,
		} as AgentEnd);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: failed,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: failed } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first, failed],
			willRetry: true,
		} as AgentEnd);

		(term.session as unknown as { retryAttempt: number }).retryAttempt = 1;
		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: retried,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: retried } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [first, failed, retried],
			willRetry: false,
		} as AgentEnd);

		const chat = render(mode.chatContainer);
		expect(chat).toContain("first final");
		expect(chat).toContain("retry final");
		expect(chat).not.toContain("trying again");
	});

	it("keeps a single live Actions block when a steering message arrives mid-stream", () => {
		type Start = Parameters<typeof handleMessageStart>[1];
		type Update = Parameters<typeof handleMessageUpdate>[1];
		type End = Parameters<typeof handleMessageEnd>[1];
		type AgentEnd = Parameters<typeof handleAgentEnd>[1];
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const partial = assistant([{ type: "text", text: "partial" }]);
		const full = assistant([{ type: "text", text: "partial plus final" }]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		handleMessageStart(term, {
			type: "message_start",
			message: { role: "user", content: "steer more", timestamp: 0 },
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: full,
		} as Update);
		handleMessageEnd(term, { type: "message_end", message: full } as End);
		handleAgentEnd(term, {
			type: "agent_end",
			messages: [full],
			willRetry: false,
		} as AgentEnd);

		expect(mode.streamingComponent).toBeUndefined();
		expect(mode.currentActions).toBeUndefined();
		const blocks = mode.chatContainer.children.filter(
			(child) => child instanceof ActionsBlockComponent,
		);
		expect(blocks).toHaveLength(1);
		for (const block of blocks)
			(block as ActionsBlockComponent).setExpanded(true);
		const chat = render(mode.chatContainer);
		expect(chat.match(/partial plus final/g)).toHaveLength(1);
		expect(chat).toMatch(/Worked \d+s/);
	});
});

describe("paced final-answer streaming", () => {
	beforeAll(() => initTheme("dark"));

	type Start = Parameters<typeof handleMessageStart>[1];
	type Update = Parameters<typeof handleMessageUpdate>[1];
	type End = Parameters<typeof handleMessageEnd>[1];

	const STREAMING_FINAL =
		"Hello brave new world, this answer streams live into the chat one steady slice at a time for all to see!";

	it("streams unphased final text live instead of popping it in at the end", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const partial = assistant([
			{ type: "text", text: STREAMING_FINAL.slice(0, 80) },
		]);

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: partial,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("Hello brave new");

		const done = assistant(
			[
				{
					type: "text",
					text: STREAMING_FINAL,
					textSignature: phaseSignature("done"),
				},
			],
			"stop",
		);
		handleMessageEnd(term, { type: "message_end", message: done } as End);
		expect(render(mode.chatContainer)).toContain("Hello brave new");
		expect(render(mode.chatContainer)).not.toContain("steady slice");

		for (let i = 0; i < 12; i++) tickAnswerPacer(term);
		const settled = render(mode.chatContainer);
		expect(settled).toContain("Hello brave new world");
		expect(settled).toContain("for all to see!");
	});

	it("leaves nothing mounted when the run aborts without final text", () => {
		const mode = makeMode();
		const term = mode as unknown as TermApp;
		const draft = assistant([
			{
				type: "text",
				text: "Let me check the agent config and read every file very slowly now",
			},
		]);
		const aborted = assistant(draft.content, "aborted");

		handleMessageStart(term, {
			type: "message_start",
			message: assistant([]),
		} as Start);
		handleMessageUpdate(term, {
			type: "message_update",
			message: draft,
		} as Update);
		expect(render(mode.chatContainer)).not.toContain("Let me");

		handleMessageEnd(term, { type: "message_end", message: aborted } as End);
		const chat = render(mode.chatContainer);
		expect(chat).toContain("Stopped");
		expect(chat).not.toContain("Let me");
		expect(mode.answerComponent).toBeUndefined();
	});
});
