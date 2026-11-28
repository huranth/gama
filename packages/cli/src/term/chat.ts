// CHAT ------------------------------------------------------------------------

import type { AgentMessage } from "@huranth/gama-agent-core";
import type { AssistantMessage, Message, Usage } from "@huranth/gama-ai/compat";
import { type Component, type MarkdownTheme, Spacer } from "@huranth/gama-tui";
import type { MarkdownTransformer } from "../core/ext/index.ts";
import { formatNotice } from "../core/notices.ts";
import { parseSkillBlock } from "../core/session/session.ts";
import {
	type SessionEntry,
	sessionEntryToContextMessages,
} from "../core/sessions.ts";
import type { TruncationResult } from "../core/tools/truncate.ts";
import { COST_DISPLAY_THRESHOLD, formatCost } from "../utils/cost.ts";
import {
	ANSWER_PACER_TICK_MS,
	createAnswerPacer,
	INSTANT_REVEAL_CHARS,
} from "./answer-pacer.ts";
import type { TermApp } from "./app.ts";
import {
	commitAnswerText,
	finalAnswerPreview,
	stripUnsettledDraft,
} from "./final.ts";
import { ActionsBlockComponent } from "./parts/actions.ts";
import {
	ActivityLineComponent,
	type ActivityRecord,
	activityKind,
} from "./parts/activity.ts";
import {
	type AssistantContentMode,
	AssistantMessageComponent,
	hasVisibleNarration,
	hasVisibleThinking,
} from "./parts/assistant-message.ts";
import { BashExecutionComponent } from "./parts/bash-execution.ts";
import { BranchSummaryMessageComponent } from "./parts/branch-summary-message.ts";
import { CustomEntryComponent } from "./parts/custom-entry.ts";
import { CustomMessageComponent } from "./parts/custom-message.ts";
import { formatTokens } from "./parts/footer.ts";
import { SkillInvocationMessageComponent } from "./parts/skill-invocation-message.ts";
import { ThemedText } from "./parts/themed-text.ts";
import { UserMessageComponent } from "./parts/user-message.ts";
import { getMarkdownTheme, theme } from "./theme/theme.ts";

// TYPES -----------------------------------------------------------------------

export type CompactionCostNotice = {
	type: "compaction_cost";
	kind: "compaction" | "branch_summary";
	usage: Usage;
};

// session item

export type RenderSessionItem =
	| AgentMessage
	| Extract<SessionEntry, { type: "custom" }>
	| CompactionCostNotice;

// CONSTANTS -------------------------------------------------------------------

const PROMPT_SUMMARY_CACHE_MAX = 50;

// chat options

export interface AddMessageToChatOptions {
	populateHistory?: boolean;
	assistantContentMode?: AssistantContentMode;
	intoActions?: boolean;
}

// expandable

interface Expandable {
	setExpanded(expanded: boolean): void;
}

// API -------------------------------------------------------------------------

export function assistantStopText(
	message: AssistantMessage,
	retryAttempt = 0,
): string | undefined {
	if (message.stopReason === "aborted") {
		return retryAttempt > 0 ? `Aborted: ${retryAttempt}` : "Aborted";
	}

	if (message.stopReason === "error")
		return formatNotice(message.errorMessage || "Error");

	return undefined;
}

// GUARDS ----------------------------------------------------------------------

export function isExpandable(obj: unknown): obj is Expandable {
	return (
		typeof obj === "object" &&
		obj !== null &&
		"setExpanded" in obj &&
		typeof obj.setExpanded === "function"
	);
}

// CLASSES ---------------------------------------------------------------------

export class ExpandableText extends ThemedText implements Expandable {
	private readonly state: { expanded: boolean };

	constructor(
		getCollapsedText: () => string,
		getExpandedText: () => string,
		expanded = false,
		paddingX = 0,
		paddingY = 0,
	) {
		const state = { expanded };
		super(
			() => (state.expanded ? getExpandedText() : getCollapsedText()),
			paddingX,
			paddingY,
		);
		this.state = state;
	}

	// writer ---------------------------------------------------------------------

	setExpanded(expanded: boolean): void {
		this.state.expanded = expanded;
		this.invalidate();
	}
}

// session entry

function isCustomSessionEntry(
	item: RenderSessionItem,
): item is Extract<SessionEntry, { type: "custom" }> {
	return "type" in item && item.type === "custom";
}

// cost notice

function isCompactionCostNotice(
	item: RenderSessionItem,
): item is CompactionCostNotice {
	return "type" in item && item.type === "compaction_cost";
}

// READER ----------------------------------------------------------------------

export function getMarkdownThemeWithSettings(mode: TermApp): MarkdownTheme {
	return {
		...getMarkdownTheme(),
		codeBlockIndent: mode.settingsManager.getCodeBlockIndent(),
	};
}

// markdown transformers

export function getMarkdownTransformers(mode: TermApp): MarkdownTransformer[] {
	return [
		mode.mermaidMarkdownTransformer,
		...mode.session.extensionRunner.getMarkdownTransformers(),
	];
}

// prompt summary

export function configurePromptSummary(
	mode: TermApp,
	component: UserMessageComponent,
	text: string,
): void {
	const sessionId = mode.sessionManager.getSessionId();
	if (mode.promptSummarySessionId !== sessionId) {
		mode.promptSummaries.clear();
		mode.promptSummarySessionId = sessionId;
	}
	component.setPromptSummary({
		enabled: mode.settingsManager.getPromptSummaries(),
		initialText: mode.promptSummaries.get(text),
		generate: async (signal) => {
			const summary = await mode.session.summarizePrompt(text, signal);
			if (mode.promptSummaries.size >= PROMPT_SUMMARY_CACHE_MAX) {
				const oldest = mode.promptSummaries.keys().next().value;
				if (oldest !== undefined) mode.promptSummaries.delete(oldest);
			}
			mode.promptSummaries.set(text, summary);
			return summary;
		},
		requestRender: () => mode.ui.requestRender(),
	});
}

// message text

export function getUserMessageText(message: Message): string {
	if (message.role !== "user") return "";
	const textBlocks =
		typeof message.content === "string"
			? [{ type: "text", text: message.content }]
			: message.content.filter((c: { type: string }) => c.type === "text");
	return textBlocks.map((c) => (c as { text: string }).text).join("");
}

// ACTIVITY AND NOTICES --------------------------------------------------------

export function showStatus(
	mode: TermApp,
	message: string,
	tone: "dim" | "success" | "warning" | "error" = "dim",
): void {
	const children = mode.chatContainer.children;
	const last = children.length > 0 ? children[children.length - 1] : undefined;
	const secondLast =
		children.length > 1 ? children[children.length - 2] : undefined;

	if (
		last &&
		secondLast &&
		last === mode.lastStatusText &&
		secondLast === mode.lastStatusSpacer
	) {
		mode.lastStatusMessage = message;
		mode.lastStatusTone = tone;
		mode.lastStatusText.invalidate();
		mode.ui.requestRender();
		return;
	}

	const spacer = new Spacer(1);
	mode.lastStatusMessage = message;
	mode.lastStatusTone = tone;
	const text = new ThemedText(
		() => theme.fg(mode.lastStatusTone, mode.lastStatusMessage),
		1,
		0,
	);
	mode.chatContainer.addChild(spacer);
	mode.chatContainer.addChild(text);
	mode.lastStatusSpacer = spacer;
	mode.lastStatusText = text;
	mode.ui.requestRender();
}

// show error

export function showError(mode: TermApp, errorMessage: string): void {
	const children = mode.chatContainer.children;
	const last = children.length > 0 ? children[children.length - 1] : undefined;
	const secondLast =
		children.length > 1 ? children[children.length - 2] : undefined;

	if (
		last &&
		secondLast &&
		last === mode.lastErrorText &&
		secondLast === mode.lastErrorSpacer &&
		errorMessage === mode.lastErrorMessage
	) {
		return;
	}

	const spacer = new Spacer(1);
	const text = new ThemedText(
		() => theme.fg("error", `Error: ${formatNotice(errorMessage)}`),
		mode.outputPad,
		0,
	);
	mode.chatContainer.addChild(spacer);
	mode.chatContainer.addChild(text);
	mode.lastErrorSpacer = spacer;
	mode.lastErrorText = text;
	mode.lastErrorMessage = errorMessage;
	mode.ui.requestRender();
}

// show warning

export function showWarning(mode: TermApp, warningMessage: string): void {
	mode.chatContainer.addChild(new Spacer(1));
	mode.chatContainer.addChild(
		new ThemedText(
			() => theme.fg("warning", `Warning: ${formatNotice(warningMessage)}`),
			1,
			0,
		),
	);
	mode.ui.requestRender();
}

// entry chat

export function addCustomEntryToChat(
	mode: TermApp,
	entry: Extract<SessionEntry, { type: "custom" }>,
): void {
	const renderer = mode.session.extensionRunner.getEntryRenderer(
		entry.customType,
	);
	if (!renderer) {
		return;
	}
	const component = new CustomEntryComponent(entry, renderer);
	component.setExpanded(mode.toolOutputExpanded);
	if (!component.hasContent()) {
		return;
	}

	if (mode.streamingComponent) {
		const streamingIndex = mode.chatContainer.children.indexOf(
			mode.streamingComponent,
		);
		if (streamingIndex >= 0) {
			mode.chatContainer.children.splice(streamingIndex, 0, component);
			return;
		}
	}

	mode.chatContainer.addChild(component);
}

// silent tool

export function isSilentTool(toolName: string): boolean {
	if (toolName === "fetch") return false;
	const kind = activityKind(toolName);
	return kind === "reading" || kind === "running";
}

// reset activity

export function resetActivity(mode: TermApp): void {
	for (const activity of mode.activityByToolId.values()) {
		activity.line?.dispose();
	}
	mode.currentActions = undefined;
	mode.currentActionsSpacer = null;
	mode.actionsHaveWork = false;
	mode.streamingComponent = undefined;
	mode.streamingMessage = undefined;
	mode.streamingSpacer = null;
	mode.streamingInActions = false;
	resetAnswer(mode);
	mode.activityByToolId.clear();
}

// ACTIVITY --------------------------------------------------------------------

export function trackActivity(
	mode: TermApp,
	toolCallId: string,
	name: string,
	args: unknown,
	timestamp = Date.now(),
): void {
	if (mode.activityByToolId.has(toolCallId)) return;
	const record: ActivityRecord = {
		toolCallId,
		name,
		args,
		status: "pending",
		timestamp,
	};

	mode.ensureActions();
	mode.actionsHaveWork = true;
	const line = new ActivityLineComponent({
		record,
		cwd: () => mode.sessionManager.getCwd(),
		ui: mode.ui,
	});
	mode.currentActions?.add(line);
	mode.activityByToolId.set(toolCallId, { record, line });
}

// chat child

export function addChatChild(
	mode: TermApp,
	component: Component,
): Spacer | null {
	const children = mode.chatContainer.children;
	let spacer: Spacer | null = null;
	if (
		children.length > 0 &&
		!(children[children.length - 1] instanceof Spacer)
	) {
		spacer = new Spacer(1);
		mode.chatContainer.addChild(spacer);
	}
	mode.chatContainer.addChild(component);
	return spacer;
}

// chat child

export function dropChatChild(
	mode: TermApp,
	component: Component,
	spacer: Spacer | null,
): void {
	mode.chatContainer.removeChild(component);
	(component as { dispose?: () => void }).dispose?.();
	if (spacer) mode.chatContainer.removeChild(spacer);
}

// answer component

function ensureAnswerComponent(mode: TermApp): AssistantMessageComponent {
	if (!mode.answerComponent) {
		mode.answerComponent = createAssistantComponent(
			mode,
			undefined,
			"textOnly",
		);
		mode.answerSpacer = mode.addChatChild(mode.answerComponent);
	}
	return mode.answerComponent;
}

// release answer

export function releaseAnswer(mode: TermApp): void {
	stopAnswerPacer(mode);
	mode.answerPacer?.reset();
	mode.answerPacerMessage = undefined;
	mode.answerComponent = undefined;
	mode.answerSpacer = null;
}

// answer pacer

export function tickAnswerPacer(mode: TermApp): boolean {
	const pacer = mode.answerPacer;
	const message = mode.answerPacerMessage;
	const component = mode.answerComponent;
	if (!pacer || !message || !component) {
		stopAnswerPacer(mode);
		return false;
	}
	if (!pacer.tick()) {
		stopAnswerPacer(mode);
		return false;
	}
	component.updateContent(
		finalAnswerPreview(message, pacer.revealed),
		!pacer.done,
	);
	mode.ui.requestRender();
	if (pacer.done) {
		stopAnswerPacer(mode);
		mode.answerComponent = undefined;
		mode.answerSpacer = null;
	}
	return true;
}

// answer pacer

export function stopAnswerPacer(mode: TermApp): void {
	if (mode.answerPacerTimer) {
		clearInterval(mode.answerPacerTimer);
		mode.answerPacerTimer = undefined;
	}
}

// reset answer

export function resetAnswer(mode: TermApp): void {
	releaseAnswer(mode);
	mode.renderedAnswerComponent = undefined;
	mode.renderedAnswerMessage = undefined;
}

// reveal answer

function revealAnswer(
	mode: TermApp,
	message: AssistantMessage,
	text: string,
): { component: AssistantMessageComponent; spacer: Spacer | null } {
	const component =
		mode.answerComponent ??
		mode.renderedAnswerComponent ??
		ensureAnswerComponent(mode);
	const spacer = mode.answerSpacer;
	if (!mode.answerPacer) mode.answerPacer = createAnswerPacer();
	const pacer = mode.answerPacer;
	if (pacer.sourceText !== text) pacer.reset();
	mode.answerPacerMessage = message;
	pacer.push(text);
	if (text.length <= INSTANT_REVEAL_CHARS) pacer.flush();
	else pacer.tick();
	component.updateContent(
		finalAnswerPreview(message, pacer.revealed),
		!pacer.done,
	);
	mode.renderedAnswerComponent = component;
	mode.renderedAnswerMessage = message;
	if (pacer.done) {
		mode.answerComponent = undefined;
		mode.answerSpacer = null;
	}
	if (mode.answerPacerTimer === undefined && !pacer.done) {
		mode.answerPacerTimer = setInterval(() => {
			tickAnswerPacer(mode);
		}, ANSWER_PACER_TICK_MS);
	}
	mode.ui.requestRender();
	return { component, spacer };
}

// unmount answer

function unmountAnswer(mode: TermApp, message: AssistantMessage): void {
	if (mode.answerComponent) {
		dropChatChild(mode, mode.answerComponent, mode.answerSpacer);
	} else if (
		mode.renderedAnswerComponent &&
		mode.renderedAnswerMessage === message
	) {
		dropChatChild(mode, mode.renderedAnswerComponent, null);
	}
	resetAnswer(mode);
}

// finish answer

export function finishAnswer(
	mode: TermApp,
	message: AssistantMessage,
): { component: AssistantMessageComponent; spacer: Spacer | null } | undefined {
	const text = commitAnswerText(message);
	if (!text) {
		unmountAnswer(mode, message);
		return undefined;
	}

	if (!mode.answerComponent && message === mode.renderedAnswerMessage) {
		return mode.renderedAnswerComponent
			? { component: mode.renderedAnswerComponent, spacer: null }
			: undefined;
	}

	return revealAnswer(mode, message, text);
}

// settle answer

export function settleAnswer(mode: TermApp, message: AssistantMessage): void {
	const settled =
		message.stopReason === "aborted" || message.stopReason === "error"
			? stripUnsettledDraft(message)
			: message;
	if (
		settled === message &&
		message === mode.renderedAnswerMessage &&
		!mode.answerComponent
	)
		return;

	const text = commitAnswerText(settled);
	if (!text) {
		unmountAnswer(mode, message);
		return;
	}

	if (mode.renderedAnswerComponent) {
		revealAnswer(mode, settled, text);
		return;
	}

	finishAnswer(mode, settled);
}

// finished actions

function dropFinishedActions(mode: TermApp): void {
	if (!mode.currentActions?.isFinished()) return;

	mode.currentActions = undefined;
	mode.currentActionsSpacer = null;
	mode.actionsHaveWork = false;
	mode.streamingInActions = false;
}

// ensure actions

export function ensureActions(mode: TermApp, startedAt?: number): void {
	dropFinishedActions(mode);
	if (!mode.currentActions) {
		const block = new ActionsBlockComponent(
			mode.ui,
			mode.toolOutputExpanded,
			startedAt,
		);
		mode.currentActions = block;
		mode.currentActionsSpacer = mode.addChatChild(block);
		mode.actionsHaveWork = false;
	}

	const assistant = mode.streamingComponent;
	if (!assistant || mode.streamingInActions) return;

	if (mode.chatContainer.children.includes(assistant)) {
		mode.chatContainer.removeChild(assistant);
	}
	if (mode.streamingSpacer) {
		mode.chatContainer.removeChild(mode.streamingSpacer);
		mode.streamingSpacer = null;
	}
	assistant.setContentMode("thinkingRaw");
	mode.currentActions?.add(assistant);
	mode.streamingInActions = true;
}

// running activities

export function settleRunningActivities(
	mode: TermApp,
	message: string,
	aborted = false,
): void {
	for (const [toolCallId, activity] of mode.activityByToolId) {
		if (
			activity.record.status !== "running" &&
			activity.record.status !== "pending"
		) {
			continue;
		}
		mode.updateActivity(toolCallId, {
			status: "error",
			...(aborted ? { aborted: true } : {}),
			result: { content: [{ type: "text", text: message }] },
		});
	}
}

// SETUP -----------------------------------------------------------------------

function createAssistantComponent(
	mode: TermApp,
	message: AssistantMessage | undefined,
	contentMode: AssistantContentMode,
	thinkingPending = false,
): AssistantMessageComponent {
	return new AssistantMessageComponent(
		message,
		mode.hideThinkingBlock,
		mode.getMarkdownThemeWithSettings(),
		mode.hiddenThinkingLabel,
		mode.outputPad,
		mode.getMarkdownTransformers(),
		() => mode.ui.requestRender(),
		() => mode.toggleThinkingBlockVisibility(),
		thinkingPending,
		contentMode,
	);
}

// answer reveal

export function completeAnswerReveal(mode: TermApp): void {
	if (mode.answerComponent && mode.answerPacer && !mode.answerPacer.done) {
		const doneMessage = mode.answerPacerMessage;
		if (doneMessage) {
			mode.answerComponent.updateContent(
				finalAnswerPreview(doneMessage, mode.answerPacer.flush()),
				false,
			);
		}
	}
}

// assistant message

export function startAssistantMessage(
	mode: TermApp,
	message: AssistantMessage,
	thinkingPending = false,
	options: { deferActions?: boolean } = {},
): void {
	const deferActions = options.deferActions === true;
	dropFinishedActions(mode);
	if (!deferActions || message.content.length > 0) mode.ensureActions();
	releaseAnswer(mode);
	mode.renderedAnswerComponent = undefined;
	mode.renderedAnswerMessage = undefined;
	if (mode.streamingComponent) {
		mode.currentActions?.remove(mode.streamingComponent);
		mode.streamingComponent.dispose();
	}

	const component = createAssistantComponent(
		mode,
		undefined,
		"thinkingRaw",
		thinkingPending,
	);
	mode.streamingComponent = component;
	mode.streamingMessage = message;
	mode.streamingSpacer = null;
	if (mode.currentActions) {
		mode.currentActions.add(component);
		mode.streamingInActions = true;
	} else {
		mode.streamingInActions = false;
	}

	component.updateContent(message, true);
	mode.currentActions?.refreshSummary();
}

// assistant message

export function finishAssistantMessage(
	mode: TermApp,
	message: AssistantMessage,
):
	| {
			component: AssistantMessageComponent;
			spacer: Spacer | null;
			inline: boolean;
	  }
	| undefined {
	const component = mode.streamingComponent;
	if (!component) {
		finishAnswer(mode, message);
		return undefined;
	}

	const actions = mode.currentActions;
	const stopped =
		message.stopReason === "aborted" || message.stopReason === "error";
	if (stopped)
		actions?.setFinished(true, undefined, message.stopReason === "error");
	if (!hasVisibleThinking(message) && !hasVisibleNarration(message)) {
		actions?.remove(component);
		component.dispose();
	}
	actions?.refreshSummary();

	mode.streamingComponent = undefined;
	mode.streamingMessage = undefined;
	mode.streamingSpacer = null;
	mode.streamingInActions = false;
	finishAnswer(mode, message);

	return { component, spacer: null, inline: false };
}

// update activity

export function updateActivity(
	mode: TermApp,
	toolCallId: string,
	update: Partial<ActivityRecord>,
): void {
	const activity = mode.activityByToolId.get(toolCallId);
	if (!activity) return;
	Object.assign(activity.record, update);
	activity.line?.setRecord(activity.record);
}

// MESSAGES --------------------------------------------------------------------

export function addMessageToChat(
	mode: TermApp,
	message: AgentMessage,
	options?: AddMessageToChatOptions,
): void {
	switch (message.role) {
		case "bashExecution": {
			const component = new BashExecutionComponent(
				message.command,
				mode.ui,
				message.excludeFromContext,
			);
			if (message.output) {
				component.appendOutput(message.output);
			}
			component.setComplete(
				message.exitCode,
				message.cancelled,
				message.truncated
					? ({ truncated: true } as TruncationResult)
					: undefined,
				message.fullOutputPath,
			);
			mode.chatContainer.addChild(component);
			break;
		}
		case "custom": {
			if (message.display) {
				const renderer = mode.session.extensionRunner.getMessageRenderer(
					message.customType,
				);
				const component = new CustomMessageComponent(
					message,
					renderer,
					mode.getMarkdownThemeWithSettings(),
					mode.outputPad,
				);
				component.setExpanded(mode.toolOutputExpanded);
				mode.chatContainer.addChild(component);
			}
			break;
		}
		case "compactionSummary": {
			break;
		}
		case "branchSummary": {
			mode.chatContainer.addChild(new Spacer(1));
			const component = new BranchSummaryMessageComponent(
				message,
				mode.getMarkdownThemeWithSettings(),
			);
			component.setExpanded(mode.toolOutputExpanded);
			mode.chatContainer.addChild(component);
			break;
		}
		case "system":
			break;
		case "user": {
			const liveStream =
				mode.streamingComponent !== undefined ||
				mode.answerComponent !== undefined;
			if (!liveStream) {
				releaseAnswer(mode);
				mode.currentActions?.setFinished(mode.agentRunAborted);
				mode.currentActions = undefined;
				mode.currentActionsSpacer = null;
				mode.actionsHaveWork = false;
				mode.streamingInActions = false;
			}
			const textContent = mode.getUserMessageText(message);
			if (textContent) {
				const skillBlock = parseSkillBlock(textContent);
				if (skillBlock) {
					const component = new SkillInvocationMessageComponent(
						skillBlock,
						mode.getMarkdownThemeWithSettings(),
					);
					component.setExpanded(mode.toolOutputExpanded);
					mode.addChatChild(component);
					if (skillBlock.userMessage) {
						const userComponent = new UserMessageComponent(
							skillBlock.userMessage,
							mode.outputPad,
							mode.getMarkdownTransformers(),
						);
						mode.configurePromptSummary(
							userComponent,
							skillBlock.userMessage,
						);
						mode.addChatChild(userComponent);
					}
				} else {
					const userComponent = new UserMessageComponent(
						textContent,
						mode.outputPad,
						mode.getMarkdownTransformers(),
					);
					mode.configurePromptSummary(userComponent, textContent);
					mode.addChatChild(userComponent);
				}
				if (options?.populateHistory) {
					mode.editor.addToHistory?.(textContent);
				}
			}
			break;
		}
		case "assistant": {
			const intoActions = options?.intoActions === true;
			const finalText = commitAnswerText(message);
			const visible = intoActions
				? hasVisibleThinking(message) || hasVisibleNarration(message)
				: finalText.length > 0;
			if (
				!visible &&
				message.stopReason !== "aborted" &&
				message.stopReason !== "error"
			) {
				break;
			}
			const assistantComponent = createAssistantComponent(
				mode,
				intoActions ? message : finalAnswerPreview(message, finalText),
				options?.assistantContentMode ?? "textOnly",
			);
			if (intoActions) mode.currentActions?.add(assistantComponent);
			else mode.addChatChild(assistantComponent);
			break;
		}
		case "toolResult": {
			break;
		}
		default: {
			message satisfies never;
		}
	}
}

// session items

export function renderSessionItems(
	mode: TermApp,
	items: readonly RenderSessionItem[],
	options: { updateFooter?: boolean; populateHistory?: boolean } = {},
): void {
	mode.pendingToolCalls.clear();
	const unresolvedToolCalls = new Set<string>();
	const showHistory = mode.session.isStreaming !== true;

	if (options.updateFooter) {
		mode.refreshModelIndicators();
	}

	for (const item of items) {
		if (isCustomSessionEntry(item)) {
			mode.addCustomEntryToChat(item);
			continue;
		}
		if (isCompactionCostNotice(item)) {
			mode.addCompactionCostNotice(item);
			continue;
		}

		const message = item;
		if (message.role === "assistant") {
			const stopped =
				message.stopReason === "aborted" || message.stopReason === "error";
			const settled = stopped ? stripUnsettledDraft(message) : message;
			const toolCalls = settled.content.some(
				(block) => block.type === "toolCall",
			);
			const hasFinalText = commitAnswerText(settled).length > 0;
			const hasThinking = hasVisibleThinking(settled);
			const hasNarration = hasVisibleNarration(settled);

			if (hasThinking || hasNarration || toolCalls) {
				mode.ensureActions(
					message.timestamp > 0 ? message.timestamp : undefined,
				);
			}
			if (hasThinking || hasNarration) {
				mode.addMessageToChat(settled, {
					intoActions: true,
					assistantContentMode: "thinkingRaw",
				});
			}
			if (hasFinalText) {
				mode.addMessageToChat(settled, {
					assistantContentMode: "textOnly",
				});
			}

			for (const content of settled.content) {
				if (content.type !== "toolCall") continue;

				mode.trackActivity(
					content.id,
					content.name,
					content.arguments,
					message.timestamp,
				);

				if (stopped) {
					const errorMessage =
						assistantStopText(message, mode.session.retryAttempt) ??
						"Error";
					mode.updateActivity(content.id, {
						status: "error",
						...(message.stopReason === "aborted"
							? { aborted: true }
							: {}),
						result: { content: [{ type: "text", text: errorMessage }] },
					});
				} else {
					unresolvedToolCalls.add(content.id);
				}
			}
		} else if (message.role === "toolResult") {
			if (unresolvedToolCalls.delete(message.toolCallId)) {
				const details = message.details as
					| { aborted?: unknown }
					| undefined;
				mode.updateActivity(message.toolCallId, {
					status: message.isError ? "error" : "success",
					aborted: details?.aborted === true,
					result: { content: message.content, details: message.details },
				});
			}
		} else {
			mode.addMessageToChat(message, options);
		}
	}

	for (const toolCallId of unresolvedToolCalls) {
		if (mode.session.isStreaming !== false) {
			mode.pendingToolCalls.add(toolCallId);
		} else {
			mode.updateActivity(toolCallId, {
				status: "error",
				result: {
					content: [
						{
							type: "text",
							text: "Tool call ended",
						},
					],
				},
			});
		}
	}

	if (showHistory && mode.currentActions) {
		mode.currentActions.setFinished(false, undefined, false);
		mode.currentActions = undefined;
		mode.currentActionsSpacer = null;
		mode.actionsHaveWork = false;
	}
	mode.ui.requestRender();
}

// RENDERING -------------------------------------------------------------------

export function renderSessionEntries(
	mode: TermApp,
	entries: SessionEntry[],
	options: { updateFooter?: boolean; populateHistory?: boolean } = {},
): void {
	const items = entries.flatMap((entry): RenderSessionItem[] => {
		if (entry.type === "custom") {
			return [entry];
		}
		const messages = sessionEntryToContextMessages(entry);
		if (
			entry.type === "branch_summary" &&
			entry.usage &&
			messages.length > 0
		) {
			return [
				...messages,
				{ type: "compaction_cost", kind: entry.type, usage: entry.usage },
			];
		}
		return messages;
	});
	mode.renderSessionItems(items, options);
}

// cost notice

export function addCompactionCostNotice(
	mode: TermApp,
	notice: CompactionCostNotice,
): void {
	const { usage } = notice;
	const tokens =
		usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
	const cost =
		usage.cost.total >= COST_DISPLAY_THRESHOLD
			? ` (~$${formatCost(usage.cost.total)})`
			: "";
	const label = notice.kind === "compaction" ? "Compaction" : "Branch summary";
	mode.chatContainer.addChild(new Spacer(1));
	mode.chatContainer.addChild(
		new ThemedText(
			() =>
				theme.fg(
					"muted",
					`${label}: ${formatTokens(tokens)} tokens${cost}`,
				),
			1,
			0,
		),
	);
}

// thinking blocks

export function countDroppedThinkingBlocks(message: AssistantMessage): number {
	let count = 0;
	for (const diagnostic of message.diagnostics ?? []) {
		if (diagnostic.type !== "anthropic_input_transformations") continue;
		const transformations = diagnostic.details?.transformations;
		if (!Array.isArray(transformations)) continue;
		count += transformations.filter(
			(transformation) =>
				typeof transformation === "object" &&
				transformation !== null &&
				(transformation as Record<string, unknown>).type ===
					"thinking_dropped",
		).length;
	}
	return count;
}

// drop notice

export function maybeShowThinkingDropNotice(
	mode: TermApp,
	message: AssistantMessage,
): void {
	const droppedCount = countDroppedThinkingBlocks(message);
	if (droppedCount === 0) return;

	let previousDroppedCount = 0;
	const branch = mode.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type === "message" && entry.message.role === "assistant") {
			previousDroppedCount = countDroppedThinkingBlocks(entry.message);
			break;
		}
	}
	if (droppedCount <= previousDroppedCount) return;

	const noun = droppedCount === 1 ? "thinking block" : "thinking blocks";
	mode.chatContainer.addChild(new Spacer(1));
	mode.chatContainer.addChild(
		new ThemedText(
			() => theme.fg("warning", `Dropped: ${droppedCount} ${noun}`),
			1,
			0,
		),
	);
}

// RENDER ----------------------------------------------------------------------

export function renderInitialMessages(mode: TermApp): void {
	const entries = mode.sessionManager
		.getBranch()
		.filter((entry) => entry.type !== "compaction");
	mode.renderSessionEntries(entries, {
		updateFooter: true,
		populateHistory: true,
	});
}
