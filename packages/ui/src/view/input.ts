// INPUT -----------------------------------------------------------------------

import { styleTextWithAnsi } from "../colors.ts";
import { getKeybindings } from "../keybindings.ts";
import {
	decodeKittyPrintable,
	hasControlChars,
	PASTE_END,
	PASTE_START,
} from "../keys.ts";
import { KillRing } from "../kill-ring.ts";
import {
	type Component,
	CURSOR_MARKER,
	type Focusable,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "../screen.ts";
import { UndoStack } from "../undo-stack.ts";
import {
	getGraphemeSegmenter,
	isWhitespaceChar,
	padLine,
	sliceByColumn,
	stripControlChars,
	truncateToWidth,
	visibleWidth,
} from "../utils.ts";
import { findWordBackward, findWordForward } from "../word-navigation.ts";

// TYPES -----------------------------------------------------------------------

interface InputState {
	value: string;
	cursor: number;
}

// input options

export interface InputOptions {
	prompt?: string;
	placeholder?: string;
	placeholderStyle?: (text: string) => string;
	cursorStyle?: (text: string) => string;
	mask?: boolean;
}

// STATE -----------------------------------------------------------------------

const segmenter = getGraphemeSegmenter();

// cursor style

const DEFAULT_CURSOR_STYLE = (text: string) =>
	styleTextWithAnsi(text, undefined, undefined, { inverse: true });

// INPUT COMPONENT -------------------------------------------------------------

export class Input implements Component, Focusable {
	private value: string = "";
	private cursor: number = 0;
	private readonly prompt: string;
	private readonly placeholder: string;
	private readonly placeholderStyle: (text: string) => string;
	private readonly cursorStyle: (text: string) => string;
	private readonly mask: boolean;
	private renderedStartColumn = 0;
	public onSubmit?: (value: string) => void;
	public onEscape?: () => void;

	focused: boolean = false;

	private pasteBuffer: string = "";
	private isInPaste: boolean = false;
	private pendingPastePrefix: string = "";

	private killRing = new KillRing();
	private lastAction: "kill" | "yank" | "type-word" | null = null;

	private undoStack = new UndoStack<InputState>();

	// lifecycle ------------------------------------------------------------------

	constructor(options: InputOptions = {}) {
		this.prompt = options.prompt ?? "> ";
		this.placeholder = options.placeholder ?? "";
		this.placeholderStyle = options.placeholderStyle ?? ((text) => text);
		this.cursorStyle = options.cursorStyle ?? DEFAULT_CURSOR_STYLE;
		this.mask = options.mask === true;
	}

	getValue(): string {
		return this.value;
	}

	setValue(value: string): void {
		this.undoStack.clear();
		this.lastAction = null;
		this.value = value;
		this.cursor = value.length;
	}

	// input ----------------------------------------------------------------------

	handleInput(data: string): void {
		data = this.pendingPastePrefix + data;
		this.pendingPastePrefix = "";
		let pasteStart = data.indexOf(PASTE_START);

		if (pasteStart === -1 && !this.isInPaste) {
			const maxPrefix = Math.min(PASTE_START.length - 1, data.length);
			for (let length = maxPrefix; length >= 2; length--) {
				const suffix = data.slice(-length);
				if (PASTE_START.startsWith(suffix)) {
					this.pendingPastePrefix = suffix;
					data = data.slice(0, -length);
					pasteStart = data.indexOf(PASTE_START);
					break;
				}
			}
		}

		if (pasteStart !== -1) {
			const beforePaste = data.slice(0, pasteStart);
			if (beforePaste) this.handleInput(beforePaste);

			this.isInPaste = true;
			this.pasteBuffer = "";
			data = data.slice(pasteStart + PASTE_START.length);
		}

		if (this.isInPaste) {
			this.pasteBuffer += data;

			const endIndex = this.pasteBuffer.indexOf(PASTE_END);
			if (endIndex !== -1) {
				const pasteContent = this.pasteBuffer.substring(0, endIndex);

				this.handlePaste(pasteContent);

				this.isInPaste = false;

				const remaining = this.pasteBuffer.substring(
					endIndex + PASTE_END.length,
				);
				this.pasteBuffer = "";
				if (remaining) {
					this.handleInput(remaining);
				}
			}
			return;
		}

		const kb = getKeybindings();

		if (kb.matches(data, "tui.select.cancel")) {
			if (this.onEscape) this.onEscape();
			return;
		}

		if (kb.matches(data, "tui.editor.undo")) {
			this.undo();
			return;
		}

		if (kb.matches(data, "tui.input.submit") || data === "\n") {
			if (this.onSubmit) this.onSubmit(this.value);
			return;
		}

		if (
			kb.matches(data, "tui.editor.deleteCharBackward") ||
			data === "\x08"
		) {
			this.handleBackspace();
			return;
		}

		if (kb.matches(data, "tui.editor.deleteCharForward")) {
			this.handleForwardDelete();
			return;
		}

		if (kb.matches(data, "tui.editor.deleteWordBackward")) {
			this.deleteWordBackwards();
			return;
		}

		if (kb.matches(data, "tui.editor.deleteWordForward")) {
			this.deleteWordForward();
			return;
		}

		if (kb.matches(data, "tui.editor.deleteToLineStart")) {
			this.deleteToLineStart();
			return;
		}

		if (kb.matches(data, "tui.editor.deleteToLineEnd")) {
			this.deleteToLineEnd();
			return;
		}

		if (kb.matches(data, "tui.editor.yank")) {
			this.yank();
			return;
		}
		if (kb.matches(data, "tui.editor.yankPop")) {
			this.yankPop();
			return;
		}

		if (kb.matches(data, "tui.editor.cursorLeft")) {
			this.lastAction = null;
			if (this.cursor > 0) {
				const beforeCursor = this.value.slice(0, this.cursor);
				const graphemes = [...segmenter.segment(beforeCursor)];
				const lastGrapheme = graphemes[graphemes.length - 1];
				this.cursor -= lastGrapheme ? lastGrapheme.segment.length : 1;
			}
			return;
		}

		if (kb.matches(data, "tui.editor.cursorRight")) {
			this.lastAction = null;
			if (this.cursor < this.value.length) {
				const afterCursor = this.value.slice(this.cursor);
				const graphemes = [...segmenter.segment(afterCursor)];
				const firstGrapheme = graphemes[0];
				this.cursor += firstGrapheme ? firstGrapheme.segment.length : 1;
			}
			return;
		}

		if (kb.matches(data, "tui.editor.cursorLineStart")) {
			this.lastAction = null;
			this.cursor = 0;
			return;
		}

		if (kb.matches(data, "tui.editor.cursorLineEnd")) {
			this.lastAction = null;
			this.cursor = this.value.length;
			return;
		}

		if (kb.matches(data, "tui.editor.cursorWordLeft")) {
			this.moveWordBackwards();
			return;
		}

		if (kb.matches(data, "tui.editor.cursorWordRight")) {
			this.moveWordForwards();
			return;
		}

		const kittyPrintable = decodeKittyPrintable(data);
		if (kittyPrintable !== undefined) {
			this.insertCharacter(kittyPrintable);
			return;
		}

		if (!hasControlChars(data)) {
			this.insertCharacter(data);
		}
	}

	// mouse ----------------------------------------------------------------------

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "press" || event.button !== "left" || event.y !== 0)
			return undefined;
		const visibleColumn = Math.max(0, event.x - visibleWidth(this.prompt));
		const targetColumn = this.renderedStartColumn + visibleColumn;
		let currentColumn = 0;
		this.cursor = this.value.length;
		for (const grapheme of segmenter.segment(this.displayValue())) {
			const nextColumn = currentColumn + visibleWidth(grapheme.segment);
			if (targetColumn < nextColumn) {
				this.cursor = grapheme.index;
				break;
			}
			currentColumn = nextColumn;
		}
		this.lastAction = null;
		return { handled: true, focus: true };
	}

	// editing --------------------------------------------------------------------

	private insertCharacter(char: string): void {
		if (isWhitespaceChar(char) || this.lastAction !== "type-word") {
			this.pushUndo();
		}
		this.lastAction = "type-word";

		this.value =
			this.value.slice(0, this.cursor) +
			char +
			this.value.slice(this.cursor);
		this.cursor += char.length;
	}

	private handleBackspace(): void {
		this.lastAction = null;
		if (this.cursor === 0) return;

		this.pushUndo();
		const beforeCursor = this.value.slice(0, this.cursor);
		const graphemes = [...segmenter.segment(beforeCursor)];
		const lastGrapheme = graphemes[graphemes.length - 1];
		const graphemeLength = lastGrapheme ? lastGrapheme.segment.length : 1;
		this.value =
			this.value.slice(0, this.cursor - graphemeLength) +
			this.value.slice(this.cursor);
		this.cursor -= graphemeLength;
	}

	private handleForwardDelete(): void {
		this.lastAction = null;
		if (this.cursor >= this.value.length) return;

		this.pushUndo();
		const afterCursor = this.value.slice(this.cursor);
		const graphemes = [...segmenter.segment(afterCursor)];
		const firstGrapheme = graphemes[0];
		const graphemeLength = firstGrapheme ? firstGrapheme.segment.length : 1;
		this.value =
			this.value.slice(0, this.cursor) +
			this.value.slice(this.cursor + graphemeLength);
	}

	private deleteToLineStart(): void {
		if (this.cursor === 0) return;
		this.pushUndo();
		const deletedText = this.value.slice(0, this.cursor);
		this.killRing.push(deletedText, {
			prepend: true,
			accumulate: this.lastAction === "kill",
		});
		this.lastAction = "kill";
		this.value = this.value.slice(this.cursor);
		this.cursor = 0;
	}

	private deleteToLineEnd(): void {
		if (this.cursor >= this.value.length) return;
		this.pushUndo();
		const deletedText = this.value.slice(this.cursor);
		this.killRing.push(deletedText, {
			prepend: false,
			accumulate: this.lastAction === "kill",
		});
		this.lastAction = "kill";
		this.value = this.value.slice(0, this.cursor);
	}

	private deleteWordBackwards(): void {
		if (this.cursor === 0) return;

		const wasKill = this.lastAction === "kill";

		this.pushUndo();

		const oldCursor = this.cursor;
		this.moveWordBackwards();
		const deleteFrom = this.cursor;
		this.cursor = oldCursor;

		const deletedText = this.value.slice(deleteFrom, this.cursor);
		this.killRing.push(deletedText, { prepend: true, accumulate: wasKill });
		this.lastAction = "kill";

		this.value =
			this.value.slice(0, deleteFrom) + this.value.slice(this.cursor);
		this.cursor = deleteFrom;
	}

	private deleteWordForward(): void {
		if (this.cursor >= this.value.length) return;

		const wasKill = this.lastAction === "kill";

		this.pushUndo();

		const oldCursor = this.cursor;
		this.moveWordForwards();
		const deleteTo = this.cursor;
		this.cursor = oldCursor;

		const deletedText = this.value.slice(this.cursor, deleteTo);
		this.killRing.push(deletedText, { prepend: false, accumulate: wasKill });
		this.lastAction = "kill";

		this.value =
			this.value.slice(0, this.cursor) + this.value.slice(deleteTo);
	}

	private yank(): void {
		const text = this.killRing.peek();
		if (!text) return;

		this.pushUndo();

		this.value =
			this.value.slice(0, this.cursor) +
			text +
			this.value.slice(this.cursor);
		this.cursor += text.length;
		this.lastAction = "yank";
	}

	private yankPop(): void {
		if (this.lastAction !== "yank" || this.killRing.length <= 1) return;

		this.pushUndo();

		const prevText = this.killRing.peek() || "";
		this.value =
			this.value.slice(0, this.cursor - prevText.length) +
			this.value.slice(this.cursor);
		this.cursor -= prevText.length;

		this.killRing.rotate();
		const text = this.killRing.peek() || "";
		this.value =
			this.value.slice(0, this.cursor) +
			text +
			this.value.slice(this.cursor);
		this.cursor += text.length;
		this.lastAction = "yank";
	}

	private pushUndo(): void {
		this.undoStack.push({ value: this.value, cursor: this.cursor });
	}

	private undo(): void {
		const snapshot = this.undoStack.pop();
		if (!snapshot) return;
		this.value = snapshot.value;
		this.cursor = snapshot.cursor;
		this.lastAction = null;
	}

	private moveWordBackwards(): void {
		if (this.cursor === 0) return;
		this.lastAction = null;
		this.cursor = findWordBackward(this.value, this.cursor);
	}

	private moveWordForwards(): void {
		if (this.cursor >= this.value.length) return;
		this.lastAction = null;
		this.cursor = findWordForward(this.value, this.cursor);
	}

	private handlePaste(pastedText: string): void {
		this.lastAction = null;
		this.pushUndo();

		const cleanText = stripControlChars(
			pastedText.replace(/\r\n|\r|\n/g, " ").replace(/\t/g, "    "),
		);

		this.value =
			this.value.slice(0, this.cursor) +
			cleanText +
			this.value.slice(this.cursor);
		this.cursor += cleanText.length;
	}

	private displayValue(): string {
		return this.mask ? "*".repeat(this.value.length) : this.value;
	}

	invalidate(): void {}

	// render ---------------------------------------------------------------------

	render(width: number): string[] {
		const availableWidth = width - visibleWidth(this.prompt);

		if (availableWidth <= 0) {
			return [truncateToWidth(this.prompt, width, "")];
		}

		if (this.value.length === 0 && this.placeholder) {
			const placeholder = truncateToWidth(
				this.placeholder,
				availableWidth,
				"",
			);
			const graphemes = [...segmenter.segment(placeholder)];
			const atCursor = graphemes[0]?.segment ?? " ";
			const afterCursor = placeholder.slice(atCursor.length);
			const marker = this.focused ? CURSOR_MARKER : "";
			const cursorChar = this.focused
				? this.cursorStyle(atCursor)
				: this.placeholderStyle(atCursor);
			const textWithCursor =
				marker + cursorChar + this.placeholderStyle(afterCursor);
			return [this.prompt + padLine(textWithCursor, availableWidth)];
		}

		const shown = this.displayValue();
		let visibleText = "";
		let cursorDisplay = this.cursor;
		this.renderedStartColumn = 0;
		const totalWidth = visibleWidth(shown);

		if (totalWidth < availableWidth) {
			visibleText = shown;
		} else {
			const scrollWidth =
				this.cursor === shown.length ? availableWidth - 1 : availableWidth;
			const cursorCol = visibleWidth(shown.slice(0, this.cursor));

			if (scrollWidth > 0) {
				const halfWidth = Math.floor(scrollWidth / 2);
				let startCol = 0;

				if (cursorCol < halfWidth) {
					startCol = 0;
				} else if (cursorCol > totalWidth - halfWidth) {
					startCol = Math.max(0, totalWidth - scrollWidth);
				} else {
					startCol = Math.max(0, cursorCol - halfWidth);
				}

				this.renderedStartColumn = startCol;
				visibleText = sliceByColumn(shown, startCol, scrollWidth, true);
				const beforeCursor = sliceByColumn(
					shown,
					startCol,
					Math.max(0, cursorCol - startCol),
					true,
				);
				cursorDisplay = beforeCursor.length;
			} else {
				visibleText = "";
				cursorDisplay = 0;
			}
		}

		const graphemes = [
			...segmenter.segment(visibleText.slice(cursorDisplay)),
		];
		const cursorGrapheme = graphemes[0];

		const beforeCursor = visibleText.slice(0, cursorDisplay);
		const atCursor = cursorGrapheme?.segment ?? " ";
		const afterCursor = visibleText.slice(cursorDisplay + atCursor.length);

		const marker = this.focused ? CURSOR_MARKER : "";

		const cursorChar = this.focused ? this.cursorStyle(atCursor) : atCursor;
		const textWithCursor = beforeCursor + marker + cursorChar + afterCursor;

		const line = this.prompt + padLine(textWithCursor, availableWidth);

		return [line];
	}
}
