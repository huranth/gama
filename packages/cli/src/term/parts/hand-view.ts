// HAND VIEW -------------------------------------------------------------------

import {
	type Component,
	Container,
	type MarkdownTheme,
	Spacer,
	Text,
	type TUI,
} from "@huranth/gama-tui";
import type { MarkdownTransformer } from "../../core/ext/types.ts";
import { formatHandError } from "../../core/hand-failure.ts";
import type {
	HandSnapshot,
	HandToolItem,
	HandTranscriptItem,
} from "../../core/hands.ts";
import {
	ANSWER_PACER_TICK_MS,
	type AnswerPacer,
	createAnswerPacer,
	INSTANT_REVEAL_CHARS,
} from "../answer-pacer.ts";
import { commitAnswerText, finalAnswerPreview } from "../final.ts";
import { getMarkdownTheme, theme } from "../theme/theme.ts";
import { ActionsBlockComponent } from "./actions.ts";
import { ActivityLineComponent, type ActivityRecord } from "./activity.ts";
import {
	AssistantMessageComponent,
	hasVisibleAssistantText,
} from "./assistant-message.ts";
import { UserMessageComponent } from "./user-message.ts";

// TYPES -----------------------------------------------------------------------

export interface HandViewOptions {
	cwd?: () => string;
	hiddenThinkingLabel?: string;
	hideThinkingBlock?: boolean;
	onToggleThinking?: () => void;
	requestRender?: () => void;
	toolOutputExpanded?: boolean;
}

// VIEW ------------------------------------------------------------------------

export class HandViewComponent extends Container {
	private snapshot: HandSnapshot;
	private readonly markdownTheme: MarkdownTheme;
	private readonly outputPad: number;
	private readonly markdownTransformers: readonly MarkdownTransformer[];
	private readonly cwd: () => string;
	private hiddenThinkingLabel: string;
	private toolOutputExpanded: boolean;
	private readonly requestRender?: () => void;
	private readonly activityUi: TUI;
	private actions?: ActionsBlockComponent;
	private readonly toolLines = new Map<string, ActivityLineComponent>();
	private readonly assistantBlocks = new Map<
		string,
		AssistantMessageComponent
	>();
	private readonly userBlocks = new Map<
		string,
		{ component: UserMessageComponent; text: string }
	>();
	private thinkingExpanded = true;
	private revealPacer?: AnswerPacer;
	private revealTimer?: ReturnType<typeof setInterval>;
	private revealItemId?: string;

	constructor(
		snapshot: HandSnapshot,
		markdownTheme: MarkdownTheme = getMarkdownTheme(),
		outputPad = 1,
		markdownTransformers: readonly MarkdownTransformer[] = [],
		options: HandViewOptions = {},
	) {
		super();
		this.snapshot = snapshot;
		this.markdownTheme = markdownTheme;
		this.outputPad = outputPad;
		this.markdownTransformers = markdownTransformers;
		this.cwd = options.cwd ?? (() => process.cwd());
		this.hiddenThinkingLabel = options.hiddenThinkingLabel ?? "Thinking";
		this.requestRender = options.requestRender;
		this.activityUi = { requestRender: () => this.requestRender?.() } as TUI;
		this.toolOutputExpanded = options.toolOutputExpanded ?? false;
		this.thinkingExpanded = !(options.hideThinkingBlock ?? false);
		this.updateDisplay();
	}

	// writer ---------------------------------------------------------------------

	setHiddenThinkingLabel(label: string): void {
		this.hiddenThinkingLabel = label;
		this.updateDisplay();
	}

	setToolOutputExpanded(expanded: boolean): void {
		this.toolOutputExpanded = expanded;
		this.actions?.setExpanded(expanded);
		this.requestRender?.();
	}

	// ----------------------------------------------------------------------------
	// WRITERS
	// ----------------------------------------------------------------------------

	setHideThinkingBlock(hide: boolean): void {
		const expanded = !hide;
		if (this.thinkingExpanded === expanded) return;
		this.thinkingExpanded = expanded;
		this.updateDisplay();
		this.requestRender?.();
	}

	setSnapshot(snapshot: HandSnapshot): void {
		this.snapshot = snapshot;
		this.updateDisplay();
	}

	// helpers --------------------------------------------------------------------

	override invalidate(): void {
		super.invalidate();
		this.updateDisplay();
	}

	private updateDisplay(): void {
		const items = this.items();
		if (this.snapshot.status === "running") this.clearReveal();
		const finalId = this.finalAssistantId(items);
		const actions = this.actionsBlock();
		const actionsItems: Component[] = [];
		const blocks: Component[] = [];
		const seen = new Set<string>();
		let actionsAdded = false;

		for (const item of items) {
			if (item.role === "user") {
				blocks.push(this.userBlock(item));
				seen.add(item.id);
				if (!actionsAdded) {
					blocks.push(actions);
					actionsAdded = true;
				}
				continue;
			}

			if (item.role === "tool") {
				actionsItems.push(this.toolLine(item));
				continue;
			}

			if (item.id !== finalId) continue;
			const streaming =
				item.streaming === true && this.snapshot.status === "running";
			if (streaming) continue;
			const text = this.settledText(item);
			if (text) {
				blocks.push(this.assistant(item, text, this.isRevealing(item.id)));
				seen.add(item.id);
			}
		}

		this.pruneBlocks(seen);

		if (!actionsAdded) blocks.unshift(actions);
		actions.setItems(actionsItems);
		if (this.snapshot.toolCounts) {
			actions.seedToolCounts(
				new Map(Object.entries(this.snapshot.toolCounts)),
			);
		}
		if (this.snapshot.status !== "running") {
			actions.setFinished(
				this.snapshot.status === "failed" ||
					this.snapshot.status === "cancelled",
				this.snapshot.finishedAt,
			);
		}

		this.clear();
		const content = new Container();
		for (const [index, block] of blocks.entries()) {
			if (index > 0) content.addChild(new Spacer(1));
			content.addChild(block);
		}

		if (this.snapshot.status === "failed" && this.snapshot.error) {
			content.addChild(new Spacer(1));
			content.addChild(
				new Text(
					theme.fg("error", formatHandError(this.snapshot.error)),
					this.outputPad,
					0,
				),
			);
		}

		if (this.snapshot.status === "cancelled" && !this.showsAbortedMessage()) {
			content.addChild(new Spacer(1));
			content.addChild(
				new Text(theme.fg("error", "Aborted"), this.outputPad, 0),
			);
		}

		this.addChild(content);
	}

	private userBlock(
		item: Extract<HandTranscriptItem, { role: "user" }>,
	): UserMessageComponent {
		const cached = this.userBlocks.get(item.id);
		if (cached && cached.text === item.text) return cached.component;

		const component = new UserMessageComponent(
			item.text,
			this.outputPad,
			this.markdownTransformers,
		);
		this.userBlocks.set(item.id, { component, text: item.text });
		return component;
	}

	private assistant(
		item: Extract<HandTranscriptItem, { role: "assistant" }>,
		text: string,
		streaming: boolean,
	): AssistantMessageComponent {
		const cached = this.assistantBlocks.get(item.id);
		if (cached) {
			cached.updateContent(
				finalAnswerPreview(item.message, text),
				streaming,
				item.thinking,
			);
			return cached;
		}

		const component = new AssistantMessageComponent(
			undefined,
			true,
			this.markdownTheme,
			this.hiddenThinkingLabel,
			this.outputPad,
			this.markdownTransformers,
			undefined,
			undefined,
			false,
			"textOnly",
		);
		component.updateContent(
			finalAnswerPreview(item.message, text),
			streaming,
			item.thinking,
		);
		this.assistantBlocks.set(item.id, component);
		return component;
	}

	private pruneBlocks(seen: ReadonlySet<string>): void {
		for (const [id, component] of this.assistantBlocks) {
			if (seen.has(id)) continue;

			component.dispose();
			this.assistantBlocks.delete(id);
		}
		for (const id of [...this.userBlocks.keys()]) {
			if (!seen.has(id)) this.userBlocks.delete(id);
		}
	}

	private actionsBlock(): ActionsBlockComponent {
		this.actions ??= new ActionsBlockComponent(
			this.activityUi,
			this.toolOutputExpanded,
			this.snapshot.startedAt,
		);
		return this.actions;
	}

	private toolLine(item: HandToolItem): ActivityLineComponent {
		const record = this.toolRecord(item);
		let line = this.toolLines.get(item.toolCallId);
		if (line) {
			line.setRecord(record);
		} else {
			line = new ActivityLineComponent({
				record,
				cwd: this.cwd,
				ui: this.activityUi,
			});
			this.toolLines.set(item.toolCallId, line);
		}
		return line;
	}

	private settledText(
		item: Extract<HandTranscriptItem, { role: "assistant" }>,
	): string {
		const committed = commitAnswerText(item.message);
		if (!committed) {
			this.clearReveal();
			return "";
		}
		if (this.revealItemId !== item.id) {
			this.clearReveal();
			this.revealItemId = item.id;
			this.revealPacer = createAnswerPacer();
			this.revealPacer.push(committed);
			if (committed.length <= INSTANT_REVEAL_CHARS) {
				this.revealPacer.flush();
			} else {
				this.revealPacer.tick();
				this.revealTimer = setInterval(() => {
					const pacer = this.revealPacer;
					if (!pacer || pacer.done) {
						this.stopRevealTimer();
						return;
					}
					pacer.tick();
					this.updateDisplay();
					this.requestRender?.();
				}, ANSWER_PACER_TICK_MS);
			}
		} else if (
			this.revealPacer &&
			this.revealPacer.sourceText !== committed
		) {
			this.revealPacer.push(committed);
		}
		return this.revealPacer?.revealed ?? committed;
	}

	private isRevealing(itemId: string): boolean {
		return this.revealItemId === itemId && !(this.revealPacer?.done ?? true);
	}

	private stopRevealTimer(): void {
		if (this.revealTimer) {
			clearInterval(this.revealTimer);
			this.revealTimer = undefined;
		}
	}

	private clearReveal(): void {
		this.stopRevealTimer();
		this.revealPacer = undefined;
		this.revealItemId = undefined;
	}

	private finalAssistantId(items: HandTranscriptItem[]): string | undefined {
		for (let index = items.length - 1; index >= 0; index--) {
			const item = items[index]!;
			if (item.role !== "assistant") continue;
			if (item.message.content.some((block) => block.type === "toolCall"))
				return undefined;
			if (item.streaming === true && this.snapshot.status === "running")
				continue;
			if (commitAnswerText(item.message).length > 0) return item.id;
		}
		return undefined;
	}

	private showsAbortedMessage(): boolean {
		const items = this.items();
		for (let index = items.length - 1; index >= 0; index--) {
			const item = items[index]!;
			if (item.role !== "assistant") continue;
			return (
				item.message.stopReason === "aborted" &&
				hasVisibleAssistantText(item.message) &&
				!item.message.content.some((block) => block.type === "toolCall")
			);
		}
		return false;
	}

	private items(): HandTranscriptItem[] {
		const items = this.snapshot.transcript;
		if (items.some((item) => item.role === "user")) return items;

		return [{ role: "user", id: "task", text: this.snapshot.task }, ...items];
	}

	private toolRecord(item: HandToolItem): ActivityRecord {
		return {
			toolCallId: item.toolCallId,
			name: item.name,
			args: item.args,
			status: item.status,
			result: item.result,
			timestamp: item.timestamp ?? 0,
		};
	}

	// lifecycle ------------------------------------------------------------------

	dispose(): void {
		this.clearReveal();
		for (const line of this.toolLines.values()) line.dispose();
		this.toolLines.clear();
		for (const component of this.assistantBlocks.values())
			component.dispose();
		this.assistantBlocks.clear();
		this.userBlocks.clear();
		this.actions?.dispose();
	}
}
