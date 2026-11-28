// BRANCH SUMMARY --------------------------------------------------------------

import { Markdown, Text } from "@huranth/gama-tui";
import type { BranchSummaryMessage } from "../../core/msg.ts";
import { theme } from "../theme/theme.ts";
import { SummaryCard } from "./summary-card.ts";

// message component

export class BranchSummaryMessageComponent extends SummaryCard<BranchSummaryMessage> {
	protected createBody() {
		if (this.isExpanded) {
			return new Markdown(this.message.summary, 0, 0, this.markdownTheme, {
				color: (text: string) => theme.fg("customMessageText", text),
			});
		}

		return new Text(theme.fg("customMessageText", "Branch summary"), 0, 0);
	}
}
