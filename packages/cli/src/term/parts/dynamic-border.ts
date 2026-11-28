// DYNAMIC BORDER --------------------------------------------------------------

import type { Component } from "@huranth/gama-tui";
import { theme } from "../theme/theme.ts";

// dynamic border

export class DynamicBorder implements Component {
	private color: (str: string) => string;

	constructor(
		color: (str: string) => string = (str) => theme.fg("border", str),
	) {
		this.color = color;
	}

	invalidate(): void {}

	render(width: number): string[] {
		return [this.color("─".repeat(Math.max(1, width)))];
	}
}
