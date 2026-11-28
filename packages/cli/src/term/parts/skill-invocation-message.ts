// SKILL INVOCATION ------------------------------------------------------------

import {
	Container,
	Markdown,
	type MarkdownTheme,
	Spacer,
	Text,
} from "@huranth/gama-tui";
import type { ParsedSkillBlock } from "../../core/session/session.ts";
import { getMarkdownTheme, theme } from "../theme/theme.ts";
import { ExpandableCard } from "./expandable-card.ts";

// message component

export class SkillInvocationMessageComponent extends ExpandableCard {
	private skillBlock: ParsedSkillBlock;
	private markdownTheme: MarkdownTheme;

	constructor(
		skillBlock: ParsedSkillBlock,
		markdownTheme: MarkdownTheme = getMarkdownTheme(),
	) {
		super(0, 0);
		this.skillBlock = skillBlock;
		this.markdownTheme = markdownTheme;

		this.updateDisplay();
	}

	protected createBody() {
		const content = new Container();
		const label = theme.fg("muted", theme.bold("[skill]"));
		const name = theme.fg("customMessageText", this.skillBlock.name);
		const header = `${label} ${name}`;

		content.addChild(new Text(header, 0, 0));
		if (this.isExpanded) {
			content.addChild(new Spacer(1));
			content.addChild(
				new Markdown(this.skillBlock.content, 0, 0, this.markdownTheme, {
					color: (text: string) => theme.fg("customMessageText", text),
				}),
			);
		}

		return content;
	}
}
