// ASSISTANT MESSAGE -----------------------------------------------------------

import { ABORTED_MESSAGE, type AssistantMessage } from "@huranth/gama-ai";
import {
	Container,
	Markdown,
	type MarkdownTheme,
	MouseRegion,
	Spacer,
	Text,
} from "@huranth/gama-tui";
import type { MarkdownTransformer } from "../../core/ext/types.ts";
import { formatNotice } from "../../core/notices.ts";
import {
	stripReasoningMarkup,
	stripToolCallMarkup,
} from "../../utils/tool-markup.ts";
import { getMarkdownTheme, theme } from "../theme/theme.ts";
import { createMarkdownTransform } from "./markdown-transform.ts";
import {
	OSC133_ZONE_END,
	OSC133_ZONE_FINAL,
	OSC133_ZONE_START,
} from "./osc.ts";
import { ThinkingBlockComponent } from "./thinking-block.ts";

// CONSTANTS -------------------------------------------------------------------

const THINKING_TIMER_MS = 1000;

// HELPERS ---------------------------------------------------------------------

function visibleText(text: string): string {
	return stripReasoningMarkup(stripToolCallMarkup(text)).trim();
}

// text phase

export function textPhase(
	textSignature: string | undefined,
): string | undefined {
	if (!textSignature?.startsWith("{")) return undefined;

	try {
		const parsed = JSON.parse(textSignature) as {
			v?: unknown;
			phase?: unknown;
		};
		return parsed.v === 1 && typeof parsed.phase === "string"
			? parsed.phase
			: undefined;
	} catch {
		// bad json
		return undefined;
	}
}

// text block

function visibleTextBlock(
	block: { text: string; textSignature?: string },
	allowUnphased = true,
): string {
	const phase = textPhase(block.textSignature);
	if (phase === "commentary") return "";
	if (!allowUnphased && phase === undefined) return "";
	return visibleText(block.text);
}

// visible thinking

function visibleThinking(text: string): string {
	return stripToolCallMarkup(text)
		.replace(/<\/?\s*(?:thinking|reasoning|thought)\s*>/gi, "")
		.trim();
}

// VISIBILITY ------------------------------------------------------------------

export function hasVisibleAssistantContent(
	message: AssistantMessage,
	streaming = false,
): boolean {
	return message.content.some(
		(block) =>
			(block.type === "text" &&
				visibleTextBlock(block, !streaming).length > 0) ||
			(block.type === "thinking" &&
				visibleThinking(block.thinking).length > 0),
	);
}

// assistant text

export function hasVisibleAssistantText(
	message: AssistantMessage,
	streaming = false,
): boolean {
	return message.content.some(
		(block) =>
			block.type === "text" &&
			visibleTextBlock(block, !streaming).length > 0,
	);
}

// final text

export function assistantFinalText(
	message: AssistantMessage,
	includeUnphased = false,
): string {
	return message.content
		.filter(
			(
				block,
			): block is Extract<
				AssistantMessage["content"][number],
				{ type: "text" }
			> => {
				return (
					block.type === "text" &&
					visibleTextBlock(block, includeUnphased).length > 0
				);
			},
		)
		.map((block) => visibleTextBlock(block, includeUnphased))
		.join("\n\n")
		.trim();
}

// tool calls

export function messageHasToolCalls(message: AssistantMessage): boolean {
	return message.content.some((block) => block.type === "toolCall");
}

// narration text

export function assistantNarrationText(message: AssistantMessage): string {
	const hasToolCalls = messageHasToolCalls(message);

	return message.content
		.filter(
			(
				block,
			): block is Extract<
				AssistantMessage["content"][number],
				{ type: "text" }
			> => {
				if (block.type !== "text") return false;
				const phase = textPhase(block.textSignature);
				if (phase === "done") return false;
				if (phase === undefined && !hasToolCalls) return false;
				return visibleText(block.text).length > 0;
			},
		)
		.map((block) => visibleText(block.text))
		.join("\n\n")
		.trim();
}

// content mode
// TYPES -----------------------------------------------------------------------

export type AssistantContentMode =
	| "full"
	| "textOnly"
	| "thinkingOnly"
	| "thinkingRaw";

// GUARDS ----------------------------------------------------------------------

export function hasVisibleThinking(message: AssistantMessage): boolean {
	return message.content.some(
		(block) =>
			block.type === "thinking" &&
			visibleThinking(block.thinking).length > 0,
	);
}

// visible narration

export function hasVisibleNarration(message: AssistantMessage): boolean {
	return assistantNarrationText(message).length > 0;
}

// DISPLAY ---------------------------------------------------------------------

export class AssistantMessageComponent extends Container {
	private contentContainer: Container;
	private hideThinkingBlock: boolean;
	private markdownTheme: MarkdownTheme;
	private hiddenThinkingLabel: string;
	private outputPad: number;
	private markdownTransformers: readonly MarkdownTransformer[];
	private lastMessage?: AssistantMessage;
	private hasToolCalls = false;
	private isStreaming = false;
	private thinkingRunCount = 0;
	private readonly thinkingTimings = new Map<
		number,
		{ startedAt: number; endedAt?: number }
	>();
	private readonly requestRender?: () => void;
	private onToggleThinkingVisibility?: () => void;
	private readonly thinkingPending: boolean;
	private contentMode: AssistantContentMode;
	private pendingThinkingStartedAt?: number;
	private thinkingTimer?: ReturnType<typeof setInterval>;

	constructor(
		message?: AssistantMessage,
		hideThinkingBlock = false,
		markdownTheme: MarkdownTheme = getMarkdownTheme(),
		hiddenThinkingLabel = "Thinking",
		outputPad = 1,
		markdownTransformers: readonly MarkdownTransformer[] = [],
		requestRender?: () => void,
		onToggleThinkingVisibility?: () => void,
		thinkingPending = false,
		contentMode: AssistantContentMode = "full",
	) {
		super();

		this.hideThinkingBlock = hideThinkingBlock;
		this.markdownTheme = markdownTheme;
		this.hiddenThinkingLabel = hiddenThinkingLabel;
		this.outputPad = outputPad;
		this.markdownTransformers = markdownTransformers;
		this.requestRender = requestRender;
		this.onToggleThinkingVisibility = onToggleThinkingVisibility;
		this.thinkingPending = thinkingPending;
		this.contentMode = contentMode;
		this.contentContainer = new Container();

		this.addChild(this.contentContainer);

		if (message) {
			this.updateContent(message);
		}
	}

	override invalidate(): void {
		super.invalidate();

		if (this.lastMessage) {
			this.updateContent(this.lastMessage);
		}
	}

	dispose(): void {
		this.clearThinkingTimer();
	}

	setOnToggleThinkingVisibility(callback?: () => void): void {
		this.onToggleThinkingVisibility = callback;
	}

	getThinkingCount(): number {
		return this.thinkingRunCount;
	}

	// writer ---------------------------------------------------------------------

	setContentMode(contentMode: AssistantContentMode): void {
		if (this.contentMode === contentMode) return;
		this.contentMode = contentMode;
		if (this.lastMessage) this.updateContent(this.lastMessage);
	}

	setHideThinkingBlock(hide: boolean): void {
		this.hideThinkingBlock = hide;

		if (this.lastMessage) {
			this.updateContent(this.lastMessage);
		}
	}

	setHiddenThinkingLabel(label: string): void {
		this.hiddenThinkingLabel = label;

		if (this.lastMessage) {
			this.updateContent(this.lastMessage);
		}
	}

	setOutputPad(padding: number): void {
		this.outputPad = padding;

		if (this.lastMessage) {
			this.updateContent(this.lastMessage);
		}
	}

	// ----------------------------------------------------------------------------
	// RENDERING
	// ----------------------------------------------------------------------------

	override render(width: number): string[] {
		const lines = super.render(width);
		if (lines.length === 0) return lines;

		if (this.contentMode === "thinkingRaw") return lines;
		if (this.hasToolCalls) return lines;

		if (lines.length === 1) {
			lines[0] =
				OSC133_ZONE_START + lines[0] + OSC133_ZONE_END + OSC133_ZONE_FINAL;
			return lines;
		}

		lines[0] = OSC133_ZONE_START + lines[0];
		lines[lines.length - 1] =
			OSC133_ZONE_END + OSC133_ZONE_FINAL + lines[lines.length - 1];

		return lines;
	}

	updateContent(
		message: AssistantMessage,
		isStreaming = this.isStreaming,
		timings?: readonly { startedAt: number; endedAt?: number }[],
	): void {
		this.lastMessage = message;
		this.isStreaming = isStreaming;

		this.contentContainer.clear();
		const rawThinking = this.contentMode === "thinkingRaw";
		const allowUnphased = !isStreaming || !message.textPhaseAware;
		const hasToolCalls = messageHasToolCalls(message);

		if (isStreaming && this.pendingThinkingStartedAt === undefined) {
			this.pendingThinkingStartedAt = Date.now();
		}

		const thinkingRuns: Array<{ text: string; end: number }> = [];

		for (
			let index = 0;
			this.contentMode !== "textOnly" && index < message.content.length;
			index++
		) {
			if (message.content[index]!.type !== "thinking") continue;

			const thinkingBlocks: string[] = [];

			while (index < message.content.length) {
				const candidate = message.content[index]!;
				if (candidate.type !== "thinking") break;

				const thinking = visibleThinking(candidate.thinking);
				if (thinking) thinkingBlocks.push(thinking);

				index++;
			}

			index--;

			const hasFollowingContent = message.content
				.slice(index + 1)
				.some(
					(block) =>
						(block.type === "text" &&
							visibleTextBlock(block, allowUnphased).length > 0) ||
						block.type === "toolCall",
				);

			if (
				thinkingBlocks.length > 0 ||
				(isStreaming && !hasFollowingContent)
			) {
				thinkingRuns.push({
					text: thinkingBlocks.join("\n\n"),
					end: index,
				});
			}
		}

		if (
			this.contentMode !== "textOnly" &&
			!rawThinking &&
			this.thinkingPending &&
			isStreaming &&
			!message.content.some((block) => block.type === "thinking")
		) {
			const hasStartedContent = message.content.some(
				(block) =>
					(block.type === "text" &&
						visibleTextBlock(block, allowUnphased).length > 0) ||
					block.type === "toolCall",
			);

			if (!hasStartedContent) {
				thinkingRuns.push({ text: "", end: -1 });
			}
		}

		this.thinkingRunCount = thinkingRuns.filter(
			(run) => run.text.length > 0,
		).length;

		const hasVisibleText = message.content.some(
			(block) =>
				block.type === "text" &&
				visibleTextBlock(block, allowUnphased).length > 0,
		);

		let renderedRawThinking = false;
		thinkingRuns.forEach((run, runIndex) => {
			const hasVisibleContentAfter = message.content
				.slice(run.end + 1)
				.some(
					(block) =>
						(block.type === "text" &&
							visibleTextBlock(block, allowUnphased).length > 0) ||
						(block.type === "thinking" &&
							visibleThinking(block.thinking).length > 0),
				);

			const hidden = this.hideThinkingBlock;
			const hasFollowingContent = message.content
				.slice(run.end + 1)
				.some(
					(block) =>
						(block.type === "text" &&
							visibleTextBlock(block, allowUnphased).length > 0) ||
						block.type === "toolCall",
				);
			const thinkingLive = isStreaming && !hasFollowingContent;

			let timing = this.thinkingTimings.get(runIndex);

			if (!timing && timings?.[runIndex]) {
				timing = { ...timings[runIndex] };
				this.thinkingTimings.set(runIndex, timing);
			}

			if (isStreaming && !timing) {
				timing = { startedAt: this.pendingThinkingStartedAt ?? Date.now() };
				this.thinkingTimings.set(runIndex, timing);
			}

			if (
				timing &&
				isStreaming &&
				run.text.length > 0 &&
				timing.endedAt !== undefined
			) {
				timing.startedAt =
					this.pendingThinkingStartedAt ?? timing.startedAt;
				timing.endedAt = undefined;
			}

			if (run.text.length > 0) this.pendingThinkingStartedAt = undefined;
			if (timing && !thinkingLive && timing.endedAt === undefined) {
				timing.endedAt = Date.now();
			}

			if (rawThinking) {
				if (run.text.length === 0) return;
				if (renderedRawThinking)
					this.contentContainer.addChild(new Spacer(1));
				renderedRawThinking = true;
				this.contentContainer.addChild(
					this.createThinkingTextBlock(run.text, thinkingLive),
				);
				return;
			}

			const component = new ThinkingBlockComponent({
				text: run.text,
				expanded: !hidden,
				streaming: thinkingLive,
				startedAt: timing?.startedAt,
				endedAt: timing?.endedAt,
				label: this.hiddenThinkingLabel,
				outputPad: this.outputPad,
				markdownTheme: this.markdownTheme,
				markdownTransformers: this.markdownTransformers,
			});

			this.contentContainer.addChild(
				new MouseRegion(component, (event) => {
					if (event.type !== "click" || event.button !== "left")
						return undefined;

					if (this.onToggleThinkingVisibility) {
						this.onToggleThinkingVisibility();
					} else {
						this.hideThinkingBlock = !this.hideThinkingBlock;
						if (this.lastMessage) this.updateContent(this.lastMessage);
					}

					return { handled: true };
				}),
			);

			const isLastThinkingRun = runIndex === thinkingRuns.length - 1;
			if (hasVisibleContentAfter || (isLastThinkingRun && hasVisibleText)) {
				this.contentContainer.addChild(new Spacer(1));
			}
		});

		if (rawThinking) {
			for (const content of message.content) {
				if (content.type !== "text") continue;

				const phase = textPhase(content.textSignature);
				if (phase === "done") continue;
				if (phase === undefined && !hasToolCalls) continue;

				const text = visibleText(content.text);
				if (!text) continue;
				if (renderedRawThinking)
					this.contentContainer.addChild(new Spacer(1));
				renderedRawThinking = true;
				this.contentContainer.addChild(this.createTextBlock(text));
			}
		}

		if (this.contentMode !== "thinkingOnly" && !rawThinking) {
			for (const content of message.content) {
				if (content.type !== "text") continue;

				const text = visibleTextBlock(content, allowUnphased);
				if (text)
					this.contentContainer.addChild(this.createTextBlock(text));
			}
		}

		for (const runIndex of this.thinkingTimings.keys()) {
			if (runIndex >= thinkingRuns.length)
				this.thinkingTimings.delete(runIndex);
		}

		this.hasToolCalls = hasToolCalls;

		if (this.contentMode !== "thinkingOnly" && !rawThinking) {
			this.appendStopReason(message, hasToolCalls);
		}
		if (rawThinking) this.clearThinkingTimer();
		else this.syncThinkingTimer();
	}

	// setup ----------------------------------------------------------------------

	private createTextBlock(text: string): Markdown {
		return new Markdown(
			text,
			this.outputPad,
			0,
			this.markdownTheme,
			undefined,
			{
				transform: createMarkdownTransform(
					"assistant",
					this.isStreaming,
					this.markdownTransformers,
				),
			},
		);
	}

	private createThinkingTextBlock(text: string, streaming: boolean): Markdown {
		return new Markdown(
			text,
			this.outputPad + 2,
			0,
			this.markdownTheme,
			{
				color: (content: string) => theme.fg("thinkingText", content),
				italic: true,
			},
			{
				transform: createMarkdownTransform(
					"assistant-thinking",
					streaming,
					this.markdownTransformers,
				),
			},
		);
	}

	private syncThinkingTimer(): void {
		const live =
			this.isStreaming &&
			[...this.thinkingTimings.values()].some(
				(timing) => timing.endedAt === undefined,
			);

		if (live && this.requestRender && !this.thinkingTimer) {
			this.thinkingTimer = setInterval(
				() => this.requestRender?.(),
				THINKING_TIMER_MS,
			);
			this.thinkingTimer.unref?.();
			return;
		}

		if (!live) this.clearThinkingTimer();
	}

	private clearThinkingTimer(): void {
		if (!this.thinkingTimer) return;
		clearInterval(this.thinkingTimer);
		this.thinkingTimer = undefined;
	}

	private appendStopReason(
		message: AssistantMessage,
		hasToolCalls: boolean,
	): void {
		if (message.stopReason === "length") {
			this.contentContainer.addChild(new Spacer(1));
			this.contentContainer.addChild(
				new Text(
					theme.fg("error", "Response truncated"),
					this.outputPad,
					0,
				),
			);
			return;
		}

		if (message.stopReason === "aborted") {
			const isDefault =
				!message.errorMessage || message.errorMessage === ABORTED_MESSAGE;
			const abortMessage = isDefault
				? "Aborted"
				: formatNotice(message.errorMessage ?? "Aborted");

			this.contentContainer.addChild(new Spacer(1));
			this.contentContainer.addChild(
				new Text(theme.fg("error", abortMessage), this.outputPad, 0),
			);
			return;
		}

		if (hasToolCalls) return;

		if (message.stopReason !== "error") return;

		const errorMessage = formatNotice(
			message.errorMessage || "Unknown error",
		);

		this.contentContainer.addChild(new Spacer(1));
		this.contentContainer.addChild(
			new Text(
				theme.fg("error", `Error: ${errorMessage}`),
				this.outputPad,
				0,
			),
		);
	}
}
