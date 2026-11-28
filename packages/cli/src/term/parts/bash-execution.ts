// BASH EXECUTION --------------------------------------------------------------

import { Container, Loader, Spacer, Text, type TUI } from "@huranth/gama-tui";
import {
	formatCommandFailure,
	formatFailure,
} from "../../core/tools/command-failure.ts";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	type TruncationResult,
	truncateTail,
} from "../../core/tools/truncate.ts";
import { stripAnsi } from "../../utils/ansi.ts";
import { sanitizeBinaryOutput } from "../../utils/shell.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { truncateToVisualLines } from "./visual-truncate.ts";

// CONSTANTS -------------------------------------------------------------------

const PREVIEW_LINES = 20;

const MAX_BUFFERED_CHARS = DEFAULT_MAX_BYTES * 2;

// EXECUTION -------------------------------------------------------------------

export class BashExecutionComponent extends Container {
	private command: string;
	private readonly colorKey: "dim" | "bashMode";
	private output = "";
	private status: "running" | "complete" | "cancelled" | "error" = "running";
	private failure: string | undefined = undefined;
	private loader: Loader;
	private truncationResult?: TruncationResult;
	private fullOutputPath?: string;
	private expanded = false;
	private contentContainer: Container;

	constructor(command: string, ui: TUI, excludeFromContext = false) {
		super();
		this.command = command;
		this.colorKey = excludeFromContext ? "dim" : "bashMode";

		const colorKey = this.colorKey;
		const borderColor = (str: string) => theme.fg(colorKey, str);

		this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder(borderColor));

		this.contentContainer = new Container();
		this.addChild(this.contentContainer);

		const header = new Text(
			theme.fg(colorKey, theme.bold(`$ ${command}`)),
			1,
			0,
		);
		this.contentContainer.addChild(header);

		this.loader = new Loader(
			ui,
			(spinner) => theme.fg(colorKey, spinner),
			(text) => theme.fg("muted", text),
			"",
		);
		this.loader.stop();

		this.addChild(new DynamicBorder(borderColor));
	}

	// writer ---------------------------------------------------------------------

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.updateDisplay();
	}

	// helpers --------------------------------------------------------------------

	invalidate(): void {
		super.invalidate();
		this.updateDisplay();
	}

	appendOutput(chunk: string): void {
		const clean = sanitizeBinaryOutput(stripAnsi(chunk))
			.replace(/\r\n/g, "\n")
			.replace(/\r/g, "\n");

		this.output += clean;
		if (this.output.length > MAX_BUFFERED_CHARS) {
			this.output = this.output.slice(-MAX_BUFFERED_CHARS);
		}

		this.updateDisplay();
	}

	setFailed(): void {
		this.failure = formatFailure({
			error: "Command start failed",
			hint: "Check command",
		});
		this.status = "error";
		this.loader.stop();
		this.updateDisplay();
	}

	setComplete(
		exitCode: number | undefined,
		cancelled: boolean,
		truncationResult?: TruncationResult,
		fullOutputPath?: string,
	): void {
		this.status = cancelled
			? "cancelled"
			: exitCode !== 0 && exitCode !== undefined
				? "error"
				: "complete";
		this.failure =
			this.status === "error" && exitCode !== undefined
				? formatCommandFailure(this.output, exitCode, this.command)
				: undefined;
		this.truncationResult = truncationResult;
		this.fullOutputPath = fullOutputPath;

		this.loader.stop();

		this.updateDisplay();
	}

	private updateDisplay(): void {
		const contextTruncation = truncateTail(this.output, {
			maxLines: DEFAULT_MAX_LINES,
			maxBytes: DEFAULT_MAX_BYTES,
		});
		const availableLines = contextTruncation.content
			? contextTruncation.content.split("\n")
			: [];

		const previewLogicalLines = availableLines.slice(-PREVIEW_LINES);
		const hiddenLineCount =
			availableLines.length - previewLogicalLines.length;

		this.contentContainer.clear();

		const header = new Text(
			theme.fg(this.colorKey, theme.bold(`$ ${this.command}`)),
			1,
			0,
		);
		this.contentContainer.addChild(header);

		if (availableLines.length > 0) {
			if (this.expanded) {
				const displayText = availableLines
					.map((line) => theme.fg("muted", line))
					.join("\n");
				this.contentContainer.addChild(new Text(`\n${displayText}`, 1, 0));
			} else {
				const styledOutput = previewLogicalLines
					.map((line) => theme.fg("muted", line))
					.join("\n");
				const styledInput = `\n${styledOutput}`;
				let cachedWidth: number | undefined;
				let cachedLines: string[] | undefined;
				this.contentContainer.addChild({
					render: (width: number) => {
						if (cachedLines === undefined || cachedWidth !== width) {
							const result = truncateToVisualLines(
								styledInput,
								PREVIEW_LINES,
								width,
								1,
							);
							cachedLines = result.visualLines;
							cachedWidth = width;
						}
						return cachedLines ?? [];
					},
					invalidate: () => {
						cachedWidth = undefined;
						cachedLines = undefined;
					},
				});
			}
		}

		if (this.status !== "running") {
			const statusParts: string[] = [];

			if (hiddenLineCount > 0) {
				if (this.expanded) {
					statusParts.push(theme.fg("muted", "collapse"));
				} else {
					statusParts.push(theme.fg("muted", "expand"));
				}
			}

			if (this.status === "cancelled") {
				statusParts.push(theme.fg("warning", "Cancelled"));
			} else if (this.status === "error" && this.failure) {
				for (const line of this.failure.split("\n")) {
					statusParts.push(theme.fg("error", line));
				}
			}

			const wasTruncated =
				this.truncationResult?.truncated || contextTruncation.truncated;
			if (wasTruncated && this.fullOutputPath) {
				statusParts.push(
					theme.fg("warning", `Output truncated: ${this.fullOutputPath}`),
				);
			}

			if (statusParts.length > 0) {
				this.contentContainer.addChild(
					new Text(`\n${statusParts.join("\n")}`, 1, 0),
				);
			}
		}
	}

	// reader ---------------------------------------------------------------------

	getOutput(): string {
		return this.output;
	}

	getCommand(): string {
		return this.command;
	}
}
