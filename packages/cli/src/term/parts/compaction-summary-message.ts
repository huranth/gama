// COMPACTION SUMMARY ----------------------------------------------------------

import { Markdown, Text } from "@huranth/gama-tui";
import type { CompactionSummaryMessage } from "../../core/msg.ts";
import { theme } from "../theme/theme.ts";
import { SummaryCard } from "./summary-card.ts";

// message component

export class CompactionSummaryMessageComponent extends SummaryCard<CompactionSummaryMessage> {
	protected createBody() {
		const tokensBefore =
			typeof this.message.tokensBefore === "number"
				? this.message.tokensBefore
				: 0;
		const tokenCount = tokensBefore.toLocaleString();

		if (this.isExpanded) {
			const body = `Compacted ${tokenCount} tokens\n\n${this.message.summary}`;

			return new Markdown(body, 0, 0, this.markdownTheme, {
				color: (text: string) => theme.fg("customMessageText", text),
			});
		}

		return new Text(
			theme.fg("customMessageText", `Compacted ${tokenCount} tokens`),
			0,
			0,
		);
	}
}
