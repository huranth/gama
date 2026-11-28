// STATUS INDICATOR ------------------------------------------------------------

import {
	type Component,
	Loader,
	type TUI,
	truncateToWidth,
} from "@huranth/gama-tui";
import type { WorkingIndicatorOptions } from "../../core/ext/index.ts";
import { theme } from "../theme/theme.ts";

// CONSTANTS -------------------------------------------------------------------

const BORDER_PADDING = 2;

// INDICATORS ------------------------------------------------------------------

export type StatusIndicatorKind =
	| "working"
	| "retry"
	| "compaction"
	| "branchSummary";

// status reason

export type CompactionStatusReason = "manual" | "threshold" | "overflow";

// status indicator

export class StatusIndicator extends Loader {
	readonly kind: StatusIndicatorKind;

	constructor(
		kind: StatusIndicatorKind,
		ui: TUI,
		spinnerColorFn: (str: string) => string,
		messageColorFn: (str: string) => string,
		message: string,
		indicator?: WorkingIndicatorOptions,
	) {
		super(ui, spinnerColorFn, messageColorFn, message, indicator);
		this.kind = kind;
	}

	// render ---------------------------------------------------------------------

	renderInBorder(width: number): string {
		const line = super.render(width + BORDER_PADDING)[1] ?? "";

		const trimmed = line
			.replace(/^\s+/, "")
			.replace(/\s+(?=(?:\x1b\[[0-9;]*m|\s)*$)/g, "");

		return truncateToWidth(trimmed, width, "");
	}

	renderSpinnerInBorder(width: number): string {
		return truncateToWidth(this.getRenderedIndicator(), width, "");
	}

	dispose(): void {
		this.stop();
	}
}

// CLASSES ---------------------------------------------------------------------

export class WorkingStatusIndicator extends StatusIndicator {
	constructor(
		ui: TUI,
		message: string,
		indicator?: WorkingIndicatorOptions,
		colorFn?: (text: string) => string,
	) {
		super(
			"working",
			ui,
			colorFn ?? ((text) => theme.fg("accent", text)),
			colorFn ?? ((text) => theme.fg("muted", text)),
			message,
			indicator,
		);
	}
}

// simple status

class SimpleStatusIndicator extends StatusIndicator {
	constructor(
		ui: TUI,
		kind: StatusIndicatorKind,
		color: "accent" | "warning",
		message: string,
	) {
		super(
			kind,
			ui,
			(spinner) => theme.fg(color, spinner),
			(text) => theme.fg("muted", text),
			message,
		);
	}
}

// status indicator

export class RetryStatusIndicator extends SimpleStatusIndicator {
	constructor(ui: TUI, attempt: number, maxAttempts: number) {
		super(ui, "retry", "warning", `Retrying ${attempt}/${maxAttempts}`);
	}
}

// status indicator

export class CompactionStatusIndicator extends SimpleStatusIndicator {
	constructor(ui: TUI, reason: CompactionStatusReason) {
		let label = "Auto-compacting";
		if (reason === "manual") {
			label = "Compacting context";
		} else if (reason === "overflow") {
			label = "Context overflow, auto-compacting";
		}

		super(ui, "compaction", "accent", label);
	}
}

// status indicator

export class BranchSummaryStatusIndicator extends SimpleStatusIndicator {
	constructor(ui: TUI) {
		super(ui, "branchSummary", "accent", "Summarizing branch");
	}
}

// idle status

export class IdleStatus implements Component {
	invalidate(): void {}

	render(width: number): string[] {
		const emptyLine = " ".repeat(width);

		return [emptyLine, emptyLine];
	}
}
