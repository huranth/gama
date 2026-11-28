// SUMMARY CARD ----------------------------------------------------------------

import type { MarkdownTheme } from "@huranth/gama-tui";
import { getMarkdownTheme, theme } from "../theme/theme.ts";
import { ExpandableCard } from "./expandable-card.ts";

// summary card

export abstract class SummaryCard<
	T extends { summary: string },
> extends ExpandableCard {
	protected readonly message: T;
	protected readonly markdownTheme: MarkdownTheme;

	constructor(message: T, markdownTheme: MarkdownTheme = getMarkdownTheme()) {
		super(1, 1, (text) => theme.bg("customMessageBg", text));
		this.message = message;
		this.markdownTheme = markdownTheme;
		this.updateDisplay();
	}
}
