// EVENTS ----------------------------------------------------------------------

import type { AssistantMessage } from "@huranth/gama-ai/compat";
import type { Component } from "@huranth/gama-tui";
import { createCustomMessage, lastAssistantMessage } from "../core/msg.ts";
import type { SessionEvent } from "../core/session/session.ts";
import type { TermApp } from "./app.ts";
import {
	assistantStopText,
	completeAnswerReveal,
	finishAnswer,
	finishAssistantMessage,
	releaseAnswer,
	settleAnswer,
	startAssistantMessage,
} from "./chat.ts";
import { stripUnsettledDraft } from "./final.ts";
import {
	hasVisibleAssistantContent,
	hasVisibleThinking,
} from "./parts/assistant-message.ts";
import { formatTokens } from "./parts/footer.ts";
import {
	BranchSummaryStatusIndicator,
	CompactionStatusIndicator,
	RetryStatusIndicator,
} from "./parts/status-indicator.ts";

// TYPES -----------------------------------------------------------------------

export type AgentEventOf<T extends SessionEvent["type"]> = Extract<
	SessionEvent,
	{ type: T }
>;

// CONSTANTS -------------------------------------------------------------------

const TURN_NOTIFY_MIN_MS = 20_000;

const CHARS_PER_TOKEN = 4;

const DEFERRED_REASONING_APIS = new Set([
	"openai-completions",
	"openai-responses",
	"azure-openai-responses",
	"openai-codex-responses",
]);

// HELPERS ---------------------------------------------------------------------

function reasoningKey(message: AssistantMessage): string {
	return `${message.provider}/${message.model}`;
}

// deferred thinking

function expectsDeferredThinking(
	mode: TermApp,
	message: AssistantMessage,
): boolean {
	if (mode.deferredReasoning.has(reasoningKey(message))) return true;
	if (mode.session.thinkingLevel === "off") return false;
	if (!DEFERRED_REASONING_APIS.has(message.api)) return false;

	const model =
		mode.session.modelRuntime.getModel(message.provider, message.model) ??
		mode.session.model;
	return model?.reasoning !== false;
}

// API -------------------------------------------------------------------------

export function handleAgentStart(mode: TermApp): void {
	mode.agentRunStartedAt ??= Date.now();
	if (mode.currentActions && mode.session.retryAttempt === 0) {
		mode.currentActions.setFinished(mode.agentRunAborted);
		mode.currentActions = undefined;
		mode.currentActionsSpacer = null;
		mode.actionsHaveWork = false;
		mode.streamingInActions = false;
	}
	mode.pendingToolCalls.clear();
	mode.clearStatusIndicator("retry");
	if (mode.retryEscapeHandler) {
		mode.defaultEditor.onEscape = mode.retryEscapeHandler;
		mode.retryEscapeHandler = undefined;
	}
}

// turn

export function handleTurnStart(mode: TermApp): void {
	if (mode.settingsManager.getShowTerminalProgress()) {
		mode.ui.terminal.setProgress(true);
	}
	if (!mode.workingVisible) {
		mode.clearStatusIndicator();
	}
	mode.ui.requestRender();
}

// queue update

export function handleQueueUpdate(mode: TermApp): void {
	mode.updatePendingMessagesDisplay();
	mode.ui.requestRender();
}

// info changed

export function handleSessionInfoChanged(mode: TermApp): void {
	mode.updateTerminalTitle();
	mode.footer.invalidate();
	mode.ui.requestRender();
}

// level changed

export function handleThinkingLevelChanged(mode: TermApp): void {
	mode.refreshModelIndicators();
}

// output tokens

export function estimateStreamingOutputTokens(
	message: AssistantMessage,
): number {
	let chars = 0;

	for (const block of message.content) {
		if (block.type === "text") chars += block.text.length;
		else if (block.type === "thinking") chars += block.thinking.length;
	}

	return Math.ceil(chars / CHARS_PER_TOKEN);
}

// cache cold

export function maybeWarnAboutCacheCold(
	mode: TermApp,
	isAssistant: boolean,
): void {
	if (!isAssistant || mode.cacheColdWarningShown) return;
	const health = mode.session.cacheHealth();
	if (health.status !== "cold" || !health.message) return;
	mode.cacheColdWarningShown = true;
	mode.showWarning(health.message);
}

// failed attempt

function clearFailedAttempt(mode: TermApp): void {
	if (!mode.failedAttemptComponent && !mode.failedAttemptAnswerComponent)
		return;

	if (mode.failedAttemptComponent) {
		mode.failedAttemptActions?.remove(mode.failedAttemptComponent);
		mode.dropChatChild(mode.failedAttemptComponent, mode.failedAttemptSpacer);
	}
	if (mode.failedAttemptAnswerComponent) {
		mode.dropChatChild(
			mode.failedAttemptAnswerComponent,
			mode.failedAttemptAnswerSpacer,
		);
	}
	mode.failedAttemptComponent = undefined;
	mode.failedAttemptActions = undefined;
	mode.failedAttemptSpacer = null;
	mode.failedAttemptAnswerComponent = undefined;
	mode.failedAttemptAnswerSpacer = null;
}

// message

export function handleMessageStart(
	mode: TermApp,
	event: AgentEventOf<"message_start">,
): void {
	if (event.message.role === "custom") {
		mode.addMessageToChat(event.message);
		mode.ui.requestRender();
	} else if (event.message.role === "user") {
		mode.addMessageToChat(event.message);
		mode.updatePendingMessagesDisplay();
		mode.ui.requestRender();
	} else if (event.message.role === "assistant") {
		completeAnswerReveal(mode);
		releaseAnswer(mode);
		if (mode.session.retryAttempt > 0) clearFailedAttempt(mode);
		startAssistantMessage(
			mode,
			event.message,
			expectsDeferredThinking(mode, event.message),
			{
				deferActions: true,
			},
		);
		mode.footer.setStreamingUsage(
			event.message.usage,
			mode.estimateStreamingOutputTokens(event.message),
		);
		mode.ui.requestRender();
	}
}

// message update

export function handleMessageUpdate(
	mode: TermApp,
	event: AgentEventOf<"message_update">,
): void {
	if (event.message.role !== "assistant") return;

	if (mode.streamingComponent) mode.ensureActions();
	mode.streamingMessage = event.message;
	mode.footer.setStreamingUsage(
		event.message.usage,
		mode.estimateStreamingOutputTokens(event.message),
	);
	mode.streamingComponent?.updateContent(event.message, true);
	mode.currentActions?.refreshSummary();
	for (const content of event.message.content) {
		if (content.type === "toolCall") {
			if (!mode.activityByToolId.has(content.id)) {
				mode.trackActivity(content.id, content.name, content.arguments);
			} else {
				mode.updateActivity(content.id, { args: content.arguments });
			}
			if (!mode.isSilentTool(content.name))
				mode.pendingToolCalls.add(content.id);
		}
	}
	mode.ui.requestRender();
}

// message end

export function handleMessageEnd(
	mode: TermApp,
	event: AgentEventOf<"message_end">,
): void {
	if (event.message.role === "user") return;
	if (event.message.role !== "assistant") {
		mode.ui.requestRender();
		return;
	}

	const message = event.message;
	const failed =
		message.stopReason === "aborted" || message.stopReason === "error";
	const failedBeforeStart =
		message.content.length === 0 &&
		(message.stopReason === "error" || message.stopReason === "aborted");
	if (!failedBeforeStart) mode.ensureActions();
	const settled = failed ? stripUnsettledDraft(message) : message;
	if (mode.streamingComponent) {
		if (hasVisibleThinking(message))
			mode.deferredReasoning.add(reasoningKey(message));
		mode.streamingMessage = message;
		const stopText = assistantStopText(message, mode.session.retryAttempt);
		if (message.stopReason === "aborted" && stopText) {
			message.errorMessage = stopText;
		}
		mode.streamingComponent.updateContent(settled, false);
		mode.currentActions?.refreshSummary();
		const finished = finishAssistantMessage(mode, settled);

		if (message.stopReason === "aborted" || message.stopReason === "error") {
			if (message.stopReason === "aborted") {
				mode.settleRunningActivities(stopText ?? "Aborted", true);
			} else {
				mode.settleRunningActivities(stopText ?? "Error");
			}
			mode.pendingToolCalls.clear();
			if (message.stopReason === "error" && finished) {
				mode.failedAttemptComponent = finished.component;
				mode.failedAttemptSpacer = finished.spacer;
				mode.failedAttemptActions = mode.currentActions;
			}
		} else {
			mode.maybeShowThinkingDropNotice(message);
		}
	}

	const settledAnswer = finishAnswer(mode, settled);
	if (message.stopReason === "error") {
		mode.failedAttemptAnswerComponent = settledAnswer?.component;
		mode.failedAttemptAnswerSpacer = settledAnswer?.spacer ?? null;
	}
	mode.footer.clearStreamingUsage();
	mode.footer.invalidate();
	mode.maybeWarnAboutCacheCold(true);
	mode.ui.requestRender();
}

// entry appended

export function handleEntryAppended(
	mode: TermApp,
	event: AgentEventOf<"entry_appended">,
): void {
	if (event.entry.type === "compaction") return;
	if (mode.entriesRenderedByBoundaryCompaction.delete(event.entry.id)) return;
	if (event.entry.type === "custom") {
		mode.addCustomEntryToChat(event.entry);
		mode.ui.requestRender();
	} else if (event.entry.type === "custom_message" && event.entry.display) {
		mode.addMessageToChat(
			createCustomMessage(
				event.entry.customType,
				event.entry.content,
				event.entry.display,
				event.entry.details,
				event.entry.timestamp,
			),
		);
		mode.ui.requestRender();
	}
}

// tool execution

export function handleToolExecutionStart(
	mode: TermApp,
	event: AgentEventOf<"tool_execution_start">,
): void {
	if (event.parentToolCallId) return;
	if (!mode.activityByToolId.has(event.toolCallId)) {
		mode.trackActivity(event.toolCallId, event.toolName, event.args);
	}
	if (!mode.isSilentTool(event.toolName))
		mode.pendingToolCalls.add(event.toolCallId);
	mode.updateActivity(event.toolCallId, {
		status: "running",
		args: event.args,
	});
	mode.ui.requestRender();
}

// execution update

export function handleToolExecutionUpdate(
	mode: TermApp,
	event: AgentEventOf<"tool_execution_update">,
): void {
	if (event.parentToolCallId) return;
	mode.updateActivity(event.toolCallId, {
		status: "running",
		result: { content: event.partialResult.content ?? [] },
	});
	mode.ui.requestRender();
}

// PUBLIC API ------------------------------------------------------------------

export function handleToolExecutionEnd(
	mode: TermApp,
	event: AgentEventOf<"tool_execution_end">,
): void {
	if (event.parentToolCallId) return;
	const failed = event.isError === true || event.result.isError === true;
	const aborted =
		typeof event.result.details === "object" &&
		event.result.details !== null &&
		(event.result.details as { aborted?: unknown }).aborted === true;
	mode.updateActivity(event.toolCallId, {
		status: failed ? "error" : "success",
		...(aborted ? { aborted: true } : {}),
		result: {
			content: event.result.content ?? [],
			details: event.result.details,
		},
	});
	mode.pendingToolCalls.delete(event.toolCallId);
	mode.ui.requestRender();
}

// agent end

export function handleAgentEnd(
	mode: TermApp,
	event: AgentEventOf<"agent_end">,
): void {
	const last = lastAssistantMessage(event.messages);
	mode.agentRunAborted = last?.stopReason === "aborted";
	if (mode.settingsManager.getShowTerminalProgress()) {
		mode.ui.terminal.setProgress(false);
	}
	mode.clearStatusIndicator("working");
	let settledLiveStream = false;
	if (mode.streamingComponent) {
		const streaming = mode.streamingMessage;
		if (streaming) {
			const settled = stripUnsettledDraft(streaming);
			mode.streamingComponent.updateContent(settled, false);
			mode.currentActions?.refreshSummary();
			finishAssistantMessage(mode, settled);
			finishAnswer(mode, settled);
			settledLiveStream = true;
		} else {
			mode.streamingComponent.dispose();
			mode.streamingComponent = undefined;
			mode.streamingMessage = undefined;
			mode.streamingSpacer = null;
		}
	}
	mode.streamingInActions = false;
	mode.settleRunningActivities("Tool call skipped", mode.agentRunAborted);
	mode.pendingToolCalls.clear();

	if (!event.willRetry) {
		const stopped = mode.agentRunAborted || last?.stopReason === "error";
		mode.currentActions?.setFinished(
			stopped,
			undefined,
			last?.stopReason === "error",
		);
		mode.currentActions = undefined;
		mode.currentActionsSpacer = null;
		mode.actionsHaveWork = false;

		if (last && !settledLiveStream) settleAnswer(mode, last);
		else if (!last) releaseAnswer(mode);

		if (
			last?.stopReason === "error" &&
			(!last.content || !hasVisibleAssistantContent(last))
		) {
			mode.showError(last.errorMessage || "The model run failed");
		}
	} else {
		releaseAnswer(mode);
	}

	mode.ui.requestRender();
}

// editor focus

function restoreEditorFocus(mode: TermApp): void {
	if (mode.handViewId) return;
	const renderer = mode.renderer as
		| { getFocusedComponent?: () => Component | null }
		| undefined;
	if (typeof renderer?.getFocusedComponent !== "function") return;

	const focused = renderer.getFocusedComponent();
	if (
		focused &&
		("focused" in focused || typeof focused.handleInput === "function")
	) {
		return;
	}
	if (typeof mode.ui.setFocus === "function") mode.ui.setFocus(mode.editor);
}

// agent settled

export async function handleAgentSettled(mode: TermApp): Promise<void> {
	restoreEditorFocus(mode);
	if (
		mode.agentRunStartedAt !== undefined &&
		!mode.agentRunAborted &&
		Date.now() - mode.agentRunStartedAt >= TURN_NOTIFY_MIN_MS &&
		mode.settingsManager.getNotifyOnTurnEnd()
	) {
		mode.ui.terminal.write("\x07");
	}
	mode.agentRunStartedAt = undefined;
	mode.agentRunAborted = false;
	await mode.checkShutdownRequested();
}

// limit reached

export function handleContextLimitReached(
	mode: TermApp,
	event: AgentEventOf<"context_limit_reached">,
): void {
	mode.showWarning(
		`Context limit reached (${formatTokens(event.limitTokens)}), run /compact`,
	);
	mode.ui.requestRender();
}

// compaction

export function handleCompactionStart(
	mode: TermApp,
	event: AgentEventOf<"compaction_start">,
): void {
	const manual = event.reason === "manual";
	if (event.reason === "overflow") {
		clearFailedAttempt(mode);
	}
	if (manual && mode.settingsManager.getShowTerminalProgress()) {
		mode.ui.terminal.setProgress(true);
	}
	mode.autoCompactionEscapeHandler = mode.defaultEditor.onEscape;
	mode.defaultEditor.onEscape = () => {
		mode.session.abortCompaction();
	};
}

// compaction end

export function handleCompactionEnd(
	mode: TermApp,
	event: AgentEventOf<"compaction_end">,
): void {
	if (
		event.reason === "manual" &&
		mode.settingsManager.getShowTerminalProgress()
	) {
		mode.ui.terminal.setProgress(false);
	}
	if (mode.autoCompactionEscapeHandler) {
		mode.defaultEditor.onEscape = mode.autoCompactionEscapeHandler;
		mode.autoCompactionEscapeHandler = undefined;
	}
	mode.clearStatusIndicator("compaction");
	if (event.result) mode.footer.invalidate();
	void mode.flushCompactionQueue({ willRetry: event.willRetry });
	mode.ui.requestRender();
}

// STATUS AND RETRIES ----------------------------------------------------------

export function handleAutoRetryStart(
	mode: TermApp,
	event: AgentEventOf<"auto_retry_start">,
): void {
	clearFailedAttempt(mode);
	mode.currentActions?.resume();
	mode.retryEscapeHandler = mode.defaultEditor.onEscape;
	mode.defaultEditor.onEscape = () => {
		mode.session.abortRetry();
	};
	mode.showStatusIndicator(
		new RetryStatusIndicator(mode.ui, event.attempt, event.maxAttempts),
	);
	mode.ui.requestRender();
}

// retry end

export function handleAutoRetryEnd(
	mode: TermApp,
	event: AgentEventOf<"auto_retry_end">,
): void {
	if (mode.retryEscapeHandler) {
		mode.defaultEditor.onEscape = mode.retryEscapeHandler;
		mode.retryEscapeHandler = undefined;
	}
	mode.clearStatusIndicator("retry");
	if (!event.success) {
		mode.currentActions?.setFinished(true);
		mode.currentActions = undefined;
		mode.currentActionsSpacer = null;
		mode.actionsHaveWork = false;
	}
	if (!event.success && event.finalError === "Retry cancelled") {
		mode.showStatus("Retry cancelled");
	}
	mode.ui.requestRender();
}

// retry scheduled

export function handleSummarizationRetryScheduled(
	mode: TermApp,
	event: AgentEventOf<"summarization_retry_scheduled">,
): void {
	const automatic =
		event.source === "branchSummary" ||
		(event.source === "compaction" && event.reason !== "manual");
	if (!automatic) {
		mode.showError(event.errorMessage);
		mode.showStatusIndicator(
			new RetryStatusIndicator(mode.ui, event.attempt, event.maxAttempts),
		);
		mode.ui.requestRender();
	}
}

// retry attempt

export function handleSummarizationRetryAttemptStart(
	mode: TermApp,
	event: AgentEventOf<"summarization_retry_attempt_start">,
): void {
	mode.clearStatusIndicator("retry");
	if (event.source === "branchSummary") {
		mode.showStatusIndicator(new BranchSummaryStatusIndicator(mode.ui));
	} else if (event.reason === "manual") {
		mode.showStatusIndicator(
			new CompactionStatusIndicator(mode.ui, event.reason),
		);
	}
	mode.ui.requestRender();
}

// retry finished

export function handleSummarizationRetryFinished(mode: TermApp): void {
	mode.clearStatusIndicator("retry");
	mode.ui.requestRender();
}

// MESSAGE FLOW ----------------------------------------------------------------

export async function handleEvent(
	mode: TermApp,
	event: SessionEvent,
): Promise<void> {
	if (!mode.isInitialized) {
		await mode.init();
	}

	mode.footer.invalidate();

	switch (event.type) {
		case "agent_start":
			mode.handleAgentStart();
			break;

		case "turn_start":
			mode.handleTurnStart();
			break;

		case "queue_update":
			mode.handleQueueUpdate();
			break;

		case "entry_appended":
			mode.handleEntryAppended(event);
			break;

		case "session_info_changed":
			mode.handleSessionInfoChanged();
			break;

		case "thinking_level_changed":
			mode.handleThinkingLevelChanged();
			break;

		case "message_start":
			mode.handleMessageStart(event);
			break;

		case "message_update":
			mode.handleMessageUpdate(event);
			break;

		case "message_end":
			mode.handleMessageEnd(event);
			break;

		case "bash_execution_update":
			break;

		case "hands_started":
			mode.handleHandsStarted(event);
			break;

		case "hands_updated":
			mode.handleHandsUpdated(event);
			break;

		case "hands_finished":
			mode.handleHandsFinished(event);
			break;

		case "tool_execution_start":
			mode.handleToolExecutionStart(event);
			break;

		case "tool_execution_update":
			mode.handleToolExecutionUpdate(event);
			break;

		case "tool_execution_end":
			mode.handleToolExecutionEnd(event);
			break;

		case "agent_end":
			mode.handleAgentEnd(event);
			break;

		case "agent_settled":
			await mode.handleAgentSettled();
			break;

		case "context_limit_reached":
			handleContextLimitReached(mode, event);
			break;

		case "compaction_start":
			mode.handleCompactionStart(event);
			break;

		case "compaction_end":
			mode.handleCompactionEnd(event);
			break;

		case "auto_retry_start":
			mode.handleAutoRetryStart(event);
			break;

		case "auto_retry_end":
			mode.handleAutoRetryEnd(event);
			break;

		case "summarization_retry_scheduled":
			mode.handleSummarizationRetryScheduled(event);
			break;

		case "summarization_retry_attempt_start":
			mode.handleSummarizationRetryAttemptStart(event);
			break;

		case "summarization_retry_finished":
			mode.handleSummarizationRetryFinished();
			break;
	}
}
