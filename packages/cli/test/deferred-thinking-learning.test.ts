// DEFERRED THINKING -----------------------------------------------------------

import type { AssistantMessage, Usage } from "@huranth/gama-ai";
import { Container, type TUI } from "@huranth/gama-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { TermApp } from "../src/term/app.ts";
import { getMarkdownTheme, initTheme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

// CONSTANTS -------------------------------------------------------------------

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

interface StreamingComponent {
	setContentMode(contentMode: "thinkingOnly"): void;
	render(width: number): string[];
}

// fake term

interface FakeTerm {
	chatContainer: Container;
	ui: TUI;
	footer: {
		invalidate: ReturnType<typeof vi.fn>;
		setStreamingUsage: ReturnType<typeof vi.fn>;
		clearStreamingUsage: ReturnType<typeof vi.fn>;
	};
	deferredReasoning: Set<string>;
	pendingToolCalls: Set<string>;
	activityByToolId: Map<string, unknown>;
	currentActions?: unknown;
	streamingComponent?: unknown;
	streamingMessage?: unknown;
	streamingSpacer: unknown;
	session: {
		thinkingLevel: string;
		retryAttempt: number;
		cacheHealth(): { status: string };
	};
	hideThinkingBlock: boolean;
	hiddenThinkingLabel: string;
	outputPad: number;
	getMarkdownThemeWithSettings(): unknown;
	getMarkdownTransformers(): unknown[];
	toggleThinkingBlockVisibility: ReturnType<typeof vi.fn>;
	toolOutputExpanded: boolean;
	cacheColdWarningShown: boolean;
	addChatChild(component: unknown): unknown;
	dropChatChild(component: unknown, spacer: unknown): void;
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
	maybeShowThinkingDropNotice(message: AssistantMessage): void;
}

// fake term

function createFakeTerm(): FakeTerm {
	const prototype = TermApp.prototype as unknown as FakeTerm;
	return {
		addChatChild: prototype.addChatChild,
		dropChatChild: prototype.dropChatChild,
		ensureActions: prototype.ensureActions,
		trackActivity: prototype.trackActivity,
		updateActivity: prototype.updateActivity,
		isSilentTool: prototype.isSilentTool,
		settleRunningActivities: prototype.settleRunningActivities,
		estimateStreamingOutputTokens: prototype.estimateStreamingOutputTokens,
		maybeWarnAboutCacheCold: prototype.maybeWarnAboutCacheCold,
		maybeShowThinkingDropNotice: prototype.maybeShowThinkingDropNotice,
		chatContainer: new Container(),
		ui: { requestRender: vi.fn() } as unknown as TUI,
		footer: {
			invalidate: vi.fn(),
			setStreamingUsage: vi.fn(),
			clearStreamingUsage: vi.fn(),
		},
		deferredReasoning: new Set<string>(),
		pendingToolCalls: new Set<string>(),
		activityByToolId: new Map<string, unknown>(),
		streamingSpacer: null,
		session: {
			thinkingLevel: "off",
			retryAttempt: 0,
			cacheHealth: () => ({ status: "hot" }),
		},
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

function proto(name: "handleMessageStart" | "handleMessageEnd") {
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
): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "prov",
		model: "model-a",
		usage: EMPTY_USAGE,
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

// learn model

function learnModel(fake: FakeTerm): void {
	const message = assistantMessage([
		{ type: "text", text: "answer" },
		{ type: "thinking", thinking: "summary" },
	]);
	proto("handleMessageStart").call(fake, { type: "message_start", message });
	proto("handleMessageEnd").call(fake, { type: "message_end", message });
}

describe("deferred thinking learning", () => {
	beforeAll(() => initTheme("dark"));

	test("learns models that send thinking", () => {
		const fake = createFakeTerm();
		learnModel(fake);

		expect(fake.deferredReasoning.has("prov/model-a")).toBe(true);
	});

	test("shows the thinking card early for a learned model even with thinking off", () => {
		const control = createFakeTerm();
		proto("handleMessageStart").call(control, {
			type: "message_start",
			message: assistantMessage([]),
		});
		const controlComponent = control.streamingComponent as StreamingComponent;
		controlComponent.setContentMode("thinkingOnly");
		expect(stripAnsi(controlComponent.render(80).join("\n"))).not.toContain(
			"Thinking",
		);

		const fake = createFakeTerm();
		learnModel(fake);
		expect(fake.deferredReasoning.has("prov/model-a")).toBe(true);

		proto("handleMessageStart").call(fake, {
			type: "message_start",
			message: assistantMessage([]),
		});
		const component = fake.streamingComponent as StreamingComponent;
		component.setContentMode("thinkingOnly");
		expect(stripAnsi(component.render(80).join("\n"))).toContain("Thinking");
	});
});
