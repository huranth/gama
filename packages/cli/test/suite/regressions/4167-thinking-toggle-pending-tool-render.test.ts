// 4167 THINKING ---------------------------------------------------------------

import type { AgentMessage } from "@huranth/gama-agent-core";
import type {
	AssistantMessage,
	ToolResultMessage,
	Usage,
} from "@huranth/gama-ai";
import { Container, Text, type TUI } from "@huranth/gama-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { SessionEvent } from "../../../src/core/session/session.ts";
import type { SessionEntry } from "../../../src/core/sessions.ts";
import { TermApp } from "../../../src/term/app.ts";
import type { ActivityRecord } from "../../../src/term/parts/activity.ts";
import { initTheme } from "../../../src/term/theme/theme.ts";
import { stripAnsi } from "../../../src/utils/ansi.ts";

// CONSTANTS -------------------------------------------------------------------

const TOOL_CALL_ID = "tool-4167";
const TOOL_NAME = "slow_tool";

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

type RenderSessionItems = (
	this: RenderSessionContextThis,
	items: AgentMessage[],
	options?: { updateFooter?: boolean; populateHistory?: boolean },
) => void;

// context this

type RenderSessionContextThis = {
	pendingToolCalls: Set<string>;
	chatContainer: Container;
	footer: { invalidate(): void };
	ui: TUI;
	activityByToolId: Map<string, { record: ActivityRecord; line?: unknown }>;
	currentActions?: { add(component: unknown): void };
	getMarkdownThemeWithSettings(): unknown;
	getMarkdownTransformers(): unknown[];
	hiddenThinkingLabel: string;
	outputPad: number;
	trackActivity(
		toolCallId: string,
		name: string,
		args: unknown,
		timestamp?: number,
	): void;
	addChatChild(component: unknown): unknown;
	ensureActions(): void;
	isSilentTool(toolName: string): boolean;
	updateActivity(toolCallId: string, update: Partial<ActivityRecord>): void;
	toolActivation(
		toolName: string,
		toolCallId: string,
	): (() => void) | undefined;
	settingsManager: {
		getShowImages(): boolean;
		getImageWidthCells(): number;
	};
	sessionManager: { getCwd(): string; getEntries(): SessionEntry[] };
	session: {
		retryAttempt: number;
		modelRegistry: { find(provider: string, modelId: string): undefined };
	};
	toolOutputExpanded: boolean;
	isInitialized: boolean;
	updateEditorBorderColor(): void;
	maybeShowAssistantDiagnostics(message: AssistantMessage): void;
	addMessageToChat(
		message: AgentMessage,
		options?: { populateHistory?: boolean },
	): void;
	renderSessionItems: RenderSessionItems;
	handleToolExecutionEnd(event: SessionEvent): void;
};

// session entries

type RenderSessionEntries = (
	this: RenderSessionContextThis,
	entries: SessionEntry[],
	options?: { updateFooter?: boolean; populateHistory?: boolean },
) => void;

// handle event

type HandleEvent = (
	this: RenderSessionContextThis,
	event: SessionEvent,
) => Promise<void>;

// mode this

function createFakeInteractiveModeThis(): RenderSessionContextThis {
	const chatContainer = new Container();
	return {
		pendingToolCalls: new Set<string>(),
		chatContainer,
		footer: { invalidate: vi.fn() },
		ui: { requestRender: vi.fn() } as unknown as TUI,
		activityByToolId: new Map<
			string,
			{ record: ActivityRecord; line?: unknown }
		>(),
		hiddenThinkingLabel: "Thinking",
		outputPad: 1,
		getMarkdownThemeWithSettings: () => ({}),
		getMarkdownTransformers: () => [],
		trackActivity: (
			TermApp.prototype as unknown as {
				trackActivity: RenderSessionContextThis["trackActivity"];
			}
		).trackActivity,
		updateActivity: (
			TermApp.prototype as unknown as {
				updateActivity: RenderSessionContextThis["updateActivity"];
			}
		).updateActivity,
		addChatChild: (
			TermApp.prototype as unknown as {
				addChatChild: RenderSessionContextThis["addChatChild"];
			}
		).addChatChild,
		ensureActions: (
			TermApp.prototype as unknown as {
				ensureActions: () => void;
			}
		).ensureActions,
		isSilentTool: (
			TermApp.prototype as unknown as {
				isSilentTool: RenderSessionContextThis["isSilentTool"];
			}
		).isSilentTool,
		toolActivation: (
			TermApp.prototype as unknown as {
				toolActivation: RenderSessionContextThis["toolActivation"];
			}
		).toolActivation,
		settingsManager: {
			getShowImages: () => false,
			getImageWidthCells: () => 60,
		},
		sessionManager: { getCwd: () => process.cwd(), getEntries: () => [] },
		session: { retryAttempt: 0, modelRegistry: { find: () => undefined } },
		toolOutputExpanded: false,
		isInitialized: true,
		updateEditorBorderColor: vi.fn(),
		maybeShowAssistantDiagnostics: vi.fn(),
		renderSessionItems: (
			TermApp.prototype as unknown as {
				renderSessionItems: RenderSessionItems;
			}
		).renderSessionItems,
		addMessageToChat(message: AgentMessage) {
			chatContainer.addChild(new Text(message.role, 0, 0));
		},
		handleToolExecutionEnd: (
			TermApp.prototype as unknown as {
				handleToolExecutionEnd: RenderSessionContextThis["handleToolExecutionEnd"];
			}
		).handleToolExecutionEnd,
	};
}

// call message

function createAssistantToolCallMessage(): AssistantMessage {
	return {
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: TOOL_CALL_ID,
				name: TOOL_NAME,
				arguments: { delayMs: 10_000 },
			},
		],
		api: "test-api",
		provider: "test-provider",
		model: "test-model",
		usage: EMPTY_USAGE,
		stopReason: "toolUse",
		timestamp: Date.now(),
	};
}

// result message

function createToolResultMessage(text: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: TOOL_CALL_ID,
		toolName: TOOL_NAME,
		content: [{ type: "text", text }],
		isError: false,
		timestamp: Date.now(),
	};
}

// session entries

function createSessionEntries(messages: AgentMessage[]): SessionEntry[] {
	let parentId: string | null = null;
	return messages.map((message, index) => {
		const entry: SessionEntry = {
			type: "message",
			id: `entry-${index}`,
			parentId,
			timestamp: new Date().toISOString(),
			message,
		};
		parentId = entry.id;
		return entry;
	});
}

// render chat

function renderChat(container: Container): string {
	return stripAnsi(container.render(120).join("\n"));
}

describe("TermApp.renderSessionEntries", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	test(
		"keeps unresolved rendered tool calls registered for live completion " +
			"events",
		async () => {
			const fakeThis = createFakeInteractiveModeThis();
			const renderSessionEntries = (
				TermApp.prototype as unknown as {
					renderSessionEntries: RenderSessionEntries;
				}
			).renderSessionEntries;
			const handleEvent = (
				TermApp.prototype as unknown as { handleEvent: HandleEvent }
			).handleEvent;

			renderSessionEntries.call(
				fakeThis,
				createSessionEntries([createAssistantToolCallMessage()]),
			);

			expect(fakeThis.pendingToolCalls.has(TOOL_CALL_ID)).toBe(true);

			await handleEvent.call(fakeThis, {
				type: "tool_execution_end",
				toolCallId: TOOL_CALL_ID,
				toolName: TOOL_NAME,
				result: {
					content: [{ type: "text", text: "FINAL_RESULT" }],
					details: undefined,
				},
				isError: false,
			});

			expect(fakeThis.pendingToolCalls.has(TOOL_CALL_ID)).toBe(false);
			expect(
				fakeThis.activityByToolId.get(TOOL_CALL_ID)?.record.result?.content,
			).toEqual([{ type: "text", text: "FINAL_RESULT" }]);
			expect(renderChat(fakeThis.chatContainer)).toMatch(/Actions|Worked/);
		},
	);

	test(
		"does not keep completed historical " +
			"tool calls registered as pending",
		() => {
			const fakeThis = createFakeInteractiveModeThis();
			const renderSessionEntries = (
				TermApp.prototype as unknown as {
					renderSessionEntries: RenderSessionEntries;
				}
			).renderSessionEntries;

			renderSessionEntries.call(
				fakeThis,
				createSessionEntries([
					createAssistantToolCallMessage(),
					createToolResultMessage("HISTORICAL_RESULT"),
				]),
			);

			expect(fakeThis.pendingToolCalls.size).toBe(0);
			expect(
				fakeThis.activityByToolId.get(TOOL_CALL_ID)?.record.result?.content,
			).toEqual([{ type: "text", text: "HISTORICAL_RESULT" }]);
			expect(renderChat(fakeThis.chatContainer)).toMatch(/Actions|Worked/);
		},
	);
});
