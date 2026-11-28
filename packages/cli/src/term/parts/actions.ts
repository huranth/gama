// ACTIONS ---------------------------------------------------------------------

import {
	type Component,
	Container,
	removeFrom,
	Spacer,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
	visibleWidth,
} from "@huranth/gama-tui";
import { capitalize } from "../../utils/text.ts";
import { theme } from "../theme/theme.ts";
import { type ActivityRecord, handsCountOf } from "./activity.ts";
import { AssistantMessageComponent } from "./assistant-message.ts";
import {
	cardMetrics,
	cardRow,
	HEADING_ROWS,
	placeCardLine,
	toolCardPalette,
} from "./card.ts";

// TYPES -----------------------------------------------------------------------

interface ActionCount {
	name: string;
	count: number;
}

// HELPERS ---------------------------------------------------------------------

function duration(seconds: number): string {
	if (seconds < 60) return `${seconds}s`;

	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	if (minutes < 60) return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;

	const hours = Math.floor(minutes / 60);
	const remainder = minutes % 60;
	return remainder > 0 ? `${hours}h ${remainder}m` : `${hours}h`;
}

// actions header

class ActionsHeader implements Component {
	private readonly getLabel: () => string;
	private readonly isExpanded: () => boolean;
	private readonly onClick: () => void;

	constructor(
		getLabel: () => string,
		isExpanded: () => boolean,
		onClick: () => void,
	) {
		this.getLabel = getLabel;
		this.isExpanded = isExpanded;
		this.onClick = onClick;
	}

	invalidate(): void {}

	private cardWidth(width: number): number {
		const fullWidth = cardMetrics(width).cardWidth;
		if (this.isExpanded()) return fullWidth;

		const labelWidth = visibleWidth(this.getLabel());
		return Math.min(fullWidth, labelWidth + 4);
	}

	render(width: number): string[] {
		const { margin } = cardMetrics(width);
		const cardWidth = this.cardWidth(width);
		const palette = toolCardPalette();
		const lines: string[] = [];
		const arrow = theme.style(this.isExpanded() ? "▲" : "▼", {
			fg: palette.ink,
			bold: true,
		});
		const room = Math.max(0, cardWidth - 2 - visibleWidth(arrow) - 1);
		const label = truncateToWidth(
			theme.style(this.getLabel(), { fg: palette.ink, bold: true }),
			room,
			"",
		);
		const gap = Math.max(
			1,
			cardWidth - 2 - visibleWidth(label) - visibleWidth(arrow),
		);
		const row = ` ${label}${" ".repeat(gap)}${arrow} `;

		placeCardLine(lines, "", width, cardWidth, margin, palette.heading);
		placeCardLine(lines, row, width, cardWidth, margin, palette.heading);
		placeCardLine(lines, "", width, cardWidth, margin, palette.heading);

		return lines;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left") return undefined;

		const { margin } = cardMetrics(event.width);
		const cardWidth = this.cardWidth(event.width);
		const inHeading =
			event.y >= 0 &&
			event.y < HEADING_ROWS &&
			event.x >= margin &&
			event.x < margin + cardWidth;
		if (!inHeading) return undefined;

		this.onClick();
		return { handled: true, render: true };
	}
}

// actions list

class ActionsList implements Component {
	private counts: ActionCount[] = [];
	private countKey = "";
	private thoughtCount = 0;
	private readonly actionLabel: string;
	private readonly onAction: () => void;
	private readonly requestRender?: () => void;

	constructor(
		actionLabel: string,
		onAction: () => void,
		requestRender?: () => void,
	) {
		this.actionLabel = actionLabel;
		this.onAction = onAction;
		this.requestRender = requestRender;
	}

	invalidate(): void {}

	setCounts(counts: readonly ActionCount[]): void {
		const key = counts
			.map(({ name, count }) => `${name}:${count}`)
			.join("\u0000");
		if (key === this.countKey) return;

		this.counts = [...counts];
		this.countKey = key;
		this.requestRender?.();
	}

	setThoughtCount(count: number): void {
		if (count === this.thoughtCount) return;
		this.thoughtCount = count;
		this.requestRender?.();
	}

	private rowCount(): number {
		return Math.max(1, this.counts.length + (this.thoughtCount > 0 ? 1 : 0));
	}

	render(width: number): string[] {
		const { margin, cardWidth } = cardMetrics(width);
		const palette = toolCardPalette();
		const lines: string[] = [];
		const rows = [
			...(this.thoughtCount > 0 ? [`• Thought ${this.thoughtCount}`] : []),
			...this.counts.map((entry) =>
				entry.count > 0
					? `• ${entry.name} ${entry.count}`
					: `• ${entry.name}`,
			),
		];
		if (rows.length === 0) rows.push("• No tools yet");

		placeCardLine(lines, "", width, cardWidth, margin, palette.body);
		rows.forEach((row, index) => {
			placeCardLine(
				lines,
				cardRow(theme.style(row, { fg: palette.ink }), cardWidth),
				width,
				cardWidth,
				margin,
				palette.body,
			);
			if (index < rows.length - 1) {
				placeCardLine(lines, "", width, cardWidth, margin, palette.body);
			}
		});
		placeCardLine(lines, "", width, cardWidth, margin, palette.body);
		placeCardLine(
			lines,
			cardRow(
				theme.style(this.actionLabel, { fg: palette.ink, bold: true }),
				cardWidth,
				"right",
			),
			width,
			cardWidth,
			margin,
			palette.body,
		);

		return lines;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left") return undefined;

		const { margin, cardWidth } = cardMetrics(event.width);
		const actionRow = this.rowCount() * 2 + 1;
		const inCard =
			event.y === actionRow &&
			event.x >= margin &&
			event.x < margin + cardWidth;
		if (!inCard) return undefined;

		this.onAction();
		return { handled: true, render: true };
	}
}

// CLASSES ---------------------------------------------------------------------

// block component

export class ActionsBlockComponent extends Container {
	private readonly body = new Container();
	private readonly items: Component[] = [];
	private readonly handTools = new Map<string, Map<string, number>>();
	private readonly seenToolCalls = new Set<string>();
	private readonly cumulativeCounts = new Map<string, number>();
	private readonly seenHandsCalls = new Set<string>();
	private cumulativeHandsTotal = 0;
	private cumulativeHandsCalls = 0;
	private readonly ui: TUI;
	private readonly startedAt: number;
	private readonly header: ActionsHeader;
	private readonly summary: ActionsList;
	private expanded: boolean;
	private showDetails: boolean;
	private finishedAt?: number;
	private stopped = false;
	private failed = false;

	constructor(ui: TUI, expanded = false, startedAt = Date.now()) {
		super();

		this.ui = ui;
		this.startedAt = startedAt;
		this.expanded = expanded;
		this.showDetails = expanded;
		this.header = new ActionsHeader(
			() => this.headerLabel(),
			() => this.expanded,
			() => this.toggleSummary(),
		);
		this.summary = new ActionsList(
			"Show more",
			() => this.openDetails(),
			() => this.ui.requestRender(),
		);

		this.addChild(this.header);
		this.addChild(this.body);
		this.syncBody();
	}

	add(item: Component): void {
		this.items.push(item);
		this.syncBody();
	}

	remove(item: Component): void {
		if (!removeFrom(this.items, item)) return;
		this.syncBody();
	}

	setItems(items: readonly Component[]): void {
		this.items.length = 0;
		this.items.push(...items);
		this.syncBody();
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.showDetails = expanded;
		this.syncBody();
		this.ui.requestRender();
	}

	isFinished(): boolean {
		return this.finishedAt !== undefined;
	}

	setFinished(stopped = false, finishedAt?: number, failed = false): void {
		if (this.finishedAt !== undefined) return;

		this.finishedAt = finishedAt ?? Date.now();
		this.stopped = stopped;
		this.failed = failed;
		this.ui.requestRender();
	}

	resume(): void {
		if (this.finishedAt === undefined) return;

		this.finishedAt = undefined;
		this.stopped = false;
		this.failed = false;
		this.ui.requestRender();
	}

	setHandTools(handId: string, counts: ReadonlyMap<string, number>): void {
		if (counts.size === 0) this.handTools.delete(handId);
		else this.handTools.set(handId, new Map(counts));

		this.summary.setCounts(this.toolCounts());
	}

	seedToolCounts(counts: ReadonlyMap<string, number>): void {
		for (const [name, count] of counts) {
			const label = capitalize(name);
			this.cumulativeCounts.set(
				label,
				Math.max(this.cumulativeCounts.get(label) ?? 0, count),
			);
		}
		this.summary.setCounts(this.toolCounts());
	}

	refreshSummary(): void {
		this.summary.setThoughtCount(this.thoughtCount());
		if (this.expanded && !this.showDetails) this.syncBody();
	}

	setHideThinkingBlock(hide: boolean): void {
		for (const item of this.items) {
			(
				item as Component & {
					setHideThinkingBlock?: (hide: boolean) => void;
				}
			).setHideThinkingBlock?.(hide);
		}
		this.ui.requestRender();
	}

	dispose(): void {
		for (const item of this.items) {
			(item as Component & { dispose?: () => void }).dispose?.();
		}
		this.items.length = 0;
		this.syncBody();
	}

	private headerLabel(): string {
		if (this.finishedAt === undefined) return "Actions";

		const seconds = Math.max(
			1,
			Math.ceil((this.finishedAt - this.startedAt) / 1000),
		);
		const label = this.failed
			? "Failed"
			: this.stopped
				? "Stopped"
				: "Worked";
		return `${label} ${duration(seconds)}`;
	}

	private toggleSummary(): void {
		this.expanded = !this.expanded;
		this.showDetails = false;
		this.syncBody();
		this.ui.requestRender();
	}

	private openDetails(): void {
		this.expanded = true;
		this.showDetails = true;
		this.syncBody();
		this.ui.requestRender();
	}

	private thoughtCount(): number {
		let count = 0;
		for (const item of this.items) {
			if (item instanceof AssistantMessageComponent)
				count += item.getThinkingCount();
		}
		return count;
	}

	private toolCounts(): ActionCount[] {
		for (const item of this.items) {
			const record = (
				item as { record?: { name?: unknown; toolCallId?: unknown } }
			).record;
			if (typeof record?.name !== "string" || record.name.length === 0)
				continue;
			if (
				typeof record.toolCallId !== "string" ||
				record.toolCallId.length === 0
			)
				continue;

			if (record.name === "hands") {
				if (this.seenHandsCalls.has(record.toolCallId)) continue;

				this.seenHandsCalls.add(record.toolCallId);
				this.cumulativeHandsTotal += handsCountOf(record as ActivityRecord);
				this.cumulativeHandsCalls++;
				continue;
			}

			if (this.seenToolCalls.has(record.toolCallId)) continue;

			this.seenToolCalls.add(record.toolCallId);
			const name = capitalize(record.name);
			this.cumulativeCounts.set(
				name,
				(this.cumulativeCounts.get(name) ?? 0) + 1,
			);
		}

		const counts = new Map(this.cumulativeCounts);
		if (this.cumulativeHandsCalls > 0) {
			counts.set(
				"Hands",
				this.cumulativeHandsTotal > 0
					? this.cumulativeHandsTotal
					: this.cumulativeHandsCalls,
			);
		}

		for (const handCounts of this.handTools.values()) {
			for (const [name, count] of handCounts) {
				const label = capitalize(name);
				counts.set(label, (counts.get(label) ?? 0) + count);
			}
		}

		return [...counts].map(([name, count]) => ({ name, count }));
	}

	private syncBody(): void {
		this.body.clear();
		this.summary.setThoughtCount(this.thoughtCount());
		this.summary.setCounts(this.toolCounts());
		if (!this.expanded) return;

		if (!this.showDetails) {
			this.body.addChild(this.summary);
			return;
		}

		this.items.forEach((item) => {
			this.body.addChild(new Spacer(1));
			this.body.addChild(item);
		});
	}
}
