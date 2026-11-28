// ABORTED TURN ----------------------------------------------------------------

import type { AssistantMessage, Usage } from "@huranth/gama-ai";
import { Container, type TUI } from "@huranth/gama-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { TermApp } from "../../../src/term/app.ts";
import { getMarkdownTheme, initTheme } from "../../../src/term/theme/theme.ts";
import { stripAnsi } from "../../../src/utils/ansi.ts";

// CONSTANTS -------------------------------------------------------------------

const THINKING = "deep thought";
const DRAFT = "Let me check the agent config";

const EMPTY_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		total: 0,
	},
};

// TYPES -----------------------------------------------------------------------

interface FakeTerm {
	chatContainer: Container;
	ui: TUI;
	footer: {
		invalidate: ReturnType<typeof vi.fn>;
		setStreamingUsage: ReturnType<typeof vi.fn>;
		clearStreamingUsage: ReturnType<typeof vi.fn>;
	};
	pendingToolCalls: Set<string>;
	deferredReasoning: Set<string>;
	activityByToolId: Map<string, unknown>;
	currentActions?: {
		setExpanded(expanded: boolean): void;
		render(width: number): string[];
	};
	streamingComponent?: unknown;
	streamingMessage?: unknown;
	streamingSpacer: unknown;
	session: {
		thinkingLevel: string;
		retryAttempt: number;
		cacheHealth(): { status: string };
	};
	sessionManager: { getCwd(): string };
	hideThinkingBlock: boolean;
	hiddenThinkingLabel: string;
	outputPad: number;
	getMarkdownThemeWithSettings(): unknown;
	getMarkdownTransformers(): unknown[];
	toggleThinkingBlockVisibility: ReturnType<typeof vi.fn>;
	toolOutputExpanded: boolean;
	cacheColdWarningShown: boolean;
	failedAttemptComponent?: unknown;
	failedAttemptSpacer?: unknown;
	addChatChild(component: unknown): unknown;
	ensureActions(): void;
	trackActivity(
		toolCallId: string,
		name: string,
		args: unknown,
		timestamp?: number,
	): void;
	updateActivity(toolCallId: string, update: unknown): void;
	isSilentTool(toolName: string): boolean;
	settleRunningActivities(message: string, aborted?: boolean): void;
	estimateStreamingOutputTokens(message: AssistantMessage): number;
	maybeWarnAboutCacheCold(isAssistant: boolean): void;
}

// fake term

function createFakeTerm(): FakeTerm {
	const prototype = TermApp.prototype as unknown as FakeTerm;
	return {
		addChatChild: prototype.addChatChild,
		ensureActions: prototype.ensureActions,
		trackActivity: prototype.trackActivity,
		updateActivity: prototype.updateActivity,
		isSilentTool: prototype.isSilentTool,
		settleRunningActivities: prototype.settleRunningActivities,
		estimateStreamingOutputTokens: prototype.estimateStreamingOutputTokens,
		maybeWarnAboutCacheCold: prototype.maybeWarnAboutCacheCold,
		chatContainer: new Container(),
		ui: { requestRender: vi.fn() } as unknown as TUI,
		footer: {
			invalidate: vi.fn(),
			setStreamingUsage: vi.fn(),
			clearStreamingUsage: vi.fn(),
		},
		pendingToolCalls: new Set<string>(),
		deferredReasoning: new Set<string>(),
		activityByToolId: new Map<string, unknown>(),
		streamingSpacer: null,
		session: {
			thinkingLevel: "off",
			retryAttempt: 0,
			cacheHealth: () => ({ status: "hot" }),
		},
		sessionManager: { getCwd: () => process.cwd() },
		hideThinkingBlock: false,
		hiddenThinkingLabel: "Thinking",
		outputPad: 1,
		getMarkdownThemeWithSettings: () => ({
			...getMarkdownTheme(),
			codeBlockIndent: 2,
		}),
		getMarkdownTransformers: () => [],
		toggleThinkingBlockVisibility: vi.fn(),
		toolOutputExpanded: false,
		cacheColdWarningShown: false,
	};
}

// proto

function proto(
	name: "handleMessageStart" | "handleMessageUpdate" | "handleMessageEnd",
) {
	return (
		TermApp.prototype as unknown as Record<
			string,
			(this: FakeTerm, event: unknown) => void
		>
	)[name];
}

// assistant message

function assistantMessage(
	content: AssistantMessage["content"],
	stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "test-api",
		provider: "test-provider",
		model: "test-model",
		usage: EMPTY_USAGE,
		stopReason,
		timestamp: Date.now(),
	};
}

const STREAMING_CONTENT: AssistantMessage["content"] = [
	{ type: "thinking", thinking: THINKING },
	{ type: "text", text: DRAFT },
	{ type: "toolCall", id: "tool-1", name: "slow_tool", arguments: {} },
];

// stream turn

function streamTurn(fake: FakeTerm, message: AssistantMessage): void {
	proto("handleMessageStart").call(fake, {
		type: "message_start",
		message: assistantMessage(
			[{ type: "thinking", thinking: THINKING }],
			"stop",
		),
	});
	proto("handleMessageUpdate").call(fake, {
		type: "message_update",
		message,
		assistantMessageEvent: {
			type: "toolcall_start",
			contentIndex: 2,
			partial: message,
		},
	});
	proto("handleMessageEnd").call(fake, { type: "message_end", message });
}

// chat text

function chatText(container: Container): string {
	return stripAnsi(container.render(120).join("\n"));
}

// action text

function actionText(fake: FakeTerm): string {
	fake.currentActions?.setExpanded(true);
	return chatText({
		render: (width: number) => fake.currentActions?.render(width) ?? [],
	} as Container);
}

describe("aborted turns", () => {
	beforeAll(() => initTheme("dark"));

	test("keep aborted thinking raw in Actions, not in chat", () => {
		const fake = createFakeTerm();
		streamTurn(fake, assistantMessage(STREAMING_CONTENT, "aborted"));

		const chat = chatText(fake.chatContainer);
		expect(chat).toContain("Stopped");
		expect(chat).not.toContain(THINKING);
		expect(chat).not.toContain(DRAFT);
		expect(actionText(fake)).toContain(THINKING);
		expect(actionText(fake)).not.toContain(DRAFT);
		expect(actionText(fake)).not.toContain("Thought");
	});

	test("keep a casual aborted answer inside Stopped Actions", () => {
		const fake = createFakeTerm();
		const message = assistantMessage(
			[
				{ type: "thinking", thinking: THINKING },
				{ type: "text", text: DRAFT },
			],
			"aborted",
		);
		proto("handleMessageStart").call(fake, {
			type: "message_start",
			message,
		});
		proto("handleMessageEnd").call(fake, { type: "message_end", message });

		const chat = chatText(fake.chatContainer);
		expect(chat).toContain("Stopped");
		expect(chat).not.toContain(DRAFT);
		expect(chat).not.toContain(THINKING);
		expect(chat).not.toContain("Thought");
		expect(actionText(fake)).toContain(THINKING);
		expect(actionText(fake)).not.toContain(DRAFT);
		expect(actionText(fake)).not.toContain("Thought");
	});

	test("keep errored thinking raw in Actions, not in chat", () => {
		const fake = createFakeTerm();
		const failed = assistantMessage(STREAMING_CONTENT, "error");
		failed.errorMessage = "cache exploded";
		streamTurn(fake, failed);

		const chat = chatText(fake.chatContainer);
		expect(chat).not.toContain(THINKING);
		expect(chat).not.toContain(DRAFT);
		expect(actionText(fake)).toContain(THINKING);
		expect(actionText(fake)).not.toContain(DRAFT);
	});
});
