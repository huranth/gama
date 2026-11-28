// RETRY ERROR -----------------------------------------------------------------

import type { AssistantMessage } from "@huranth/gama-ai";
import { Container } from "@huranth/gama-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { TermApp } from "../src/term/app.ts";
import { assistantStopText, showError } from "../src/term/chat.ts";
import {
	handleAgentEnd,
	handleAutoRetryEnd,
	handleAutoRetryStart,
	handleCompactionStart,
	handleMessageEnd,
} from "../src/term/events.ts";
import { initTheme } from "../src/term/theme/theme.ts";

// assistant

function assistant(
	stopReason: string,
	errorMessage?: string,
	content: AssistantMessage["content"] = [],
): AssistantMessage {
	return {
		role: "assistant",
		content,
		stopReason,
		errorMessage,
	} as unknown as AssistantMessage;
}

describe("retry error display", () => {
	beforeAll(() => initTheme("dark"));

	test("labels each stop reason once", () => {
		expect(assistantStopText(assistant("error", "Connection error"))).toBe(
			"Connection error",
		);
		expect(assistantStopText(assistant("aborted"), 0)).toBe("Aborted");
		expect(assistantStopText(assistant("aborted"), 2)).toBe("Aborted: 2");
		expect(assistantStopText(assistant("stop"))).toBeUndefined();
	});

	test("remembers a failed attempt until the retry starts", () => {
		const component = {
			updateContent: vi.fn(),
			setContentMode: vi.fn(),
			dispose: vi.fn(),
		};
		const spacer = { kind: "spacer" };
		const actions = {
			remove: vi.fn(),
			setFinished: vi.fn(),
			refreshSummary: vi.fn(),
		};
		const mode = {
			chatContainer: { children: [], removeChild: vi.fn() },
			streamingComponent: component,
			streamingMessage: undefined,
			streamingSpacer: spacer,
			streamingInActions: true,
			currentActions: actions,
			ensureActions: vi.fn(),
			failedAttemptComponent: undefined,
			failedAttemptActions: undefined,
			failedAttemptSpacer: null,
			session: { retryAttempt: 0 },
			deferredReasoning: new Set<string>(),
			ui: { requestRender: vi.fn() },
			footer: { clearStreamingUsage: vi.fn(), invalidate: vi.fn() },
			settleRunningActivities: vi.fn(),
			pendingToolCalls: new Set(),
			maybeWarnAboutCacheCold: vi.fn(),
			addChatChild: vi.fn(() => spacer),
		};

		handleMessageEnd(
			mode as unknown as TermApp,
			{
				type: "message_end",
				message: assistant("error", "Connection error", [
					{ type: "thinking", thinking: "failed reasoning" },
				]),
			} as never,
		);

		expect(mode.failedAttemptComponent).toBe(component);
		expect(mode.failedAttemptActions).toBe(actions);
		expect(mode.failedAttemptSpacer).toBeNull();
		expect(mode.settleRunningActivities).toHaveBeenCalledWith(
			"Connection error",
		);
	});

	test("drops the failed attempt before an overflow recovery starts", () => {
		const component = { kind: "failed" };
		const spacer = { kind: "spacer" };
		const actions = { remove: vi.fn() };
		const mode = {
			failedAttemptComponent: component,
			failedAttemptActions: actions,
			failedAttemptSpacer: spacer,
			dropChatChild: vi.fn(),
			autoCompactionEscapeHandler: undefined,
			defaultEditor: { onEscape: undefined },
			settingsManager: { getShowTerminalProgress: () => false },
			session: { abortCompaction: vi.fn() },
			showStatusIndicator: vi.fn(),
			ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
		};

		handleCompactionStart(mode as unknown as TermApp, {
			type: "compaction_start",
			reason: "overflow",
		});

		expect(actions.remove).toHaveBeenCalledWith(component);
		expect(mode.dropChatChild).toHaveBeenCalledWith(component, spacer);
		expect(mode.failedAttemptComponent).toBeUndefined();
		expect(mode.failedAttemptActions).toBeUndefined();
		expect(mode.failedAttemptSpacer).toBeNull();
	});

	test("drops the failed attempt before a retry starts", () => {
		const component = { kind: "failed" };
		const spacer = { kind: "spacer" };
		const actions = { remove: vi.fn(), resume: vi.fn() };
		const mode = {
			failedAttemptComponent: component,
			failedAttemptActions: actions,
			failedAttemptSpacer: spacer,
			currentActions: actions,
			dropChatChild: vi.fn(),
			retryEscapeHandler: undefined,
			defaultEditor: { onEscape: undefined },
			showStatusIndicator: vi.fn(),
			ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
		};

		handleAutoRetryStart(mode as unknown as TermApp, {
			type: "auto_retry_start",
			attempt: 1,
			maxAttempts: 2,
			delayMs: 0,
			errorMessage: "Connection error",
		});

		expect(actions.remove).toHaveBeenCalledWith(component);
		expect(mode.dropChatChild).toHaveBeenCalledWith(component, spacer);
		expect(actions.resume).toHaveBeenCalled();
		expect(mode.failedAttemptComponent).toBeUndefined();
		expect(mode.failedAttemptActions).toBeUndefined();
		expect(mode.failedAttemptSpacer).toBeNull();
	});

	test("keeps one Actions block open while a retry is pending", () => {
		const actions = { setFinished: vi.fn(), resume: vi.fn() };
		const mode = {
			agentRunAborted: false,
			currentActions: actions,
			currentActionsSpacer: { kind: "spacer" },
			actionsHaveWork: true,
			pendingToolCalls: new Set(["t1"]),
			streamingComponent: undefined,
			streamingMessage: undefined,
			streamingSpacer: null,
			streamingInActions: true,
			streamingResponse: undefined,
			streamingResponseSpacer: null,
			settingsManager: { getShowTerminalProgress: () => false },
			clearStatusIndicator: vi.fn(),
			settleRunningActivities: vi.fn(),
			showError: vi.fn(),
			ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
		};

		handleAgentEnd(mode as unknown as TermApp, {
			type: "agent_end",
			willRetry: true,
			messages: [assistant("error", "Connection error")],
		});

		expect(actions.setFinished).not.toHaveBeenCalled();
		expect(mode.showError).not.toHaveBeenCalled();
		expect(mode.currentActions).toBe(actions);
		expect(mode.currentActionsSpacer).not.toBeNull();
	});

	test("finds the aborted assistant before appended tool results", () => {
		const actions = { setFinished: vi.fn() };
		const mode = {
			agentRunAborted: false,
			currentActions: actions,
			currentActionsSpacer: { kind: "spacer" },
			actionsHaveWork: true,
			pendingToolCalls: new Set(["t1"]),
			streamingComponent: undefined,
			streamingMessage: undefined,
			streamingSpacer: null,
			streamingInActions: true,
			streamingResponse: undefined,
			streamingResponseSpacer: null,
			settingsManager: { getShowTerminalProgress: () => false },
			clearStatusIndicator: vi.fn(),
			settleRunningActivities: vi.fn(),
			showError: vi.fn(),
			ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
		};

		handleAgentEnd(
			mode as unknown as TermApp,
			{
				type: "agent_end",
				willRetry: false,
				messages: [
					assistant("aborted"),
					{
						role: "toolResult",
						toolCallId: "t1",
						toolName: "read",
						content: [{ type: "text", text: "The run was aborted" }],
						isError: true,
						timestamp: 1,
					},
				],
			} as never,
		);

		expect(mode.agentRunAborted).toBe(true);
		expect(actions.setFinished).toHaveBeenCalledWith(true, undefined, false);
		expect(mode.currentActions).toBeUndefined();
	});

	test("stops the Actions block once on the final failure", () => {
		const actions = { setFinished: vi.fn() };
		const mode = {
			agentRunAborted: false,
			currentActions: actions,
			currentActionsSpacer: { kind: "spacer" },
			actionsHaveWork: true,
			pendingToolCalls: new Set(["t1"]),
			streamingComponent: undefined,
			streamingMessage: undefined,
			streamingSpacer: null,
			streamingInActions: true,
			streamingResponse: undefined,
			streamingResponseSpacer: null,
			settingsManager: { getShowTerminalProgress: () => false },
			clearStatusIndicator: vi.fn(),
			settleRunningActivities: vi.fn(),
			showError: vi.fn(),
			ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
		};

		handleAgentEnd(mode as unknown as TermApp, {
			type: "agent_end",
			willRetry: false,
			messages: [assistant("error", "Connection error")],
		});

		expect(actions.setFinished).toHaveBeenCalledWith(true, undefined, true);
		expect(mode.currentActions).toBeUndefined();
		expect(mode.showError).toHaveBeenCalledWith("Connection error");
	});

	test("stops the Actions block when a retry is cancelled", () => {
		const actions = { setFinished: vi.fn() };
		const mode = {
			currentActions: actions,
			currentActionsSpacer: { kind: "spacer" },
			actionsHaveWork: true,
			retryEscapeHandler: undefined,
			defaultEditor: { onEscape: undefined },
			clearStatusIndicator: vi.fn(),
			showStatus: vi.fn(),
			ui: { requestRender: vi.fn() },
		};

		handleAutoRetryEnd(mode as unknown as TermApp, {
			type: "auto_retry_end",
			success: false,
			attempt: 1,
			finalError: "Retry cancelled",
		});

		expect(actions.setFinished).toHaveBeenCalledWith(true);
		expect(mode.currentActions).toBeUndefined();
	});

	test("prints the same consecutive error once", () => {
		const mode = {
			chatContainer: new Container(),
			lastErrorSpacer: undefined,
			lastErrorText: undefined,
			lastErrorMessage: "",
			outputPad: 1,
			ui: { requestRender: vi.fn() },
		};

		showError(mode as unknown as TermApp, "Connection error");
		showError(mode as unknown as TermApp, "Connection error");
		expect(mode.chatContainer.children).toHaveLength(2);

		showError(mode as unknown as TermApp, "Different error");
		expect(mode.chatContainer.children).toHaveLength(4);
	});
});
