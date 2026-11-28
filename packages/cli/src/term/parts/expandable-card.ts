// EXPANDABLE CARD -------------------------------------------------------------

import { Box, type Component, Container, MouseRegion } from "@huranth/gama-tui";

// expandable card

export abstract class ExpandableCard extends Box {
	private expanded = false;

	protected constructor(
		paddingX = 0,
		paddingY = 0,
		bgFn?: (text: string) => string,
	) {
		super(paddingX, paddingY, bgFn);
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.updateDisplay();
	}

	protected get isExpanded(): boolean {
		return this.expanded;
	}

	override invalidate(): void {
		super.invalidate();
		this.updateDisplay();
	}

	protected abstract createBody(): Component;

	protected updateDisplay(): void {
		this.clear();

		const content = new Container();
		content.addChild(this.createBody());

		this.addChild(
			new MouseRegion(content, (event) => {
				if (event.type !== "click" || event.button !== "left")
					return undefined;

				this.setExpanded(!this.expanded);
				return { handled: true };
			}),
		);
	}
}
