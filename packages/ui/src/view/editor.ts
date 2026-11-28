// EDITOR ----------------------------------------------------------------------

import type {
	AutocompleteItem,
	AutocompleteProvider,
	AutocompleteSuggestions,
} from "../autocomplete.ts";
import {
	buildDebouncePattern,
	buildTriggerCharacters,
	buildTriggerPattern,
	DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS,
	findBestMatchIndex,
	resolveDebounceMs,
	SLASH_COMMAND_SELECT_LIST_LAYOUT,
} from "../editor/autocomplete.ts";
import {
	type EditorSnapshot,
	type EditorState,
	MAX_HISTORY,
} from "../editor/history.ts";
import {
	createScrollBorder,
	type LayoutLine,
	visibleLineCount,
} from "../editor/layout.ts";
import type { EditorTheme } from "../editor/theme.ts";
import {
	isPasteMarker,
	PASTE_MARKER_REGEX,
	PASTE_MARKER_SINGLE,
	segmentText,
	wordWrapLine,
} from "../editor/wrap.ts";
import { getGlyphSet } from "../glyphs.ts";
import { getKeybindings } from "../keybindings.ts";
import {
	decodePrintableKey,
	hasControlChars,
	matchesKey,
	PASTE_END,
	PASTE_START,
} from "../keys.ts";
import { KillRing } from "../kill-ring.ts";
import {
	type Component,
	CURSOR_MARKER,
	type Focusable,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	type TuiTextSelectionTarget,
} from "../screen.ts";
import { UndoStack } from "../undo-stack.ts";
import {
	cjkBreakRegex,
	clampPaddingX,
	isWhitespaceChar,
	padLine,
	truncateToWidth,
	visibleWidth,
} from "../utils.ts";
import { findWordBackward, findWordForward } from "../word-navigation.ts";
import { SelectList } from "./select-list.ts";

export type { EditorTheme } from "../editor/theme.ts";

export type { TextChunk } from "../editor/wrap.ts";

export { wordWrapLine } from "../editor/wrap.ts";

// CONSTANTS -------------------------------------------------------------------

const PASTE_LINE_LIMIT = 10;

const PASTE_CHAR_LIMIT = 1000;

const AUTOCOMPLETE_CHAIN_TIMEOUT_MS = 2000;

const DEFAULT_AUTOCOMPLETE_MAX_VISIBLE = 5;

const MIN_AUTOCOMPLETE_MAX_VISIBLE = 3;

const MAX_AUTOCOMPLETE_MAX_VISIBLE = 20;

// HELPERS ---------------------------------------------------------------------

function cloneEditorState(state: EditorState): EditorState {
	return { ...state, lines: [...state.lines] };
}

// editor snapshot

function cloneEditorSnapshot(snapshot: EditorSnapshot): EditorSnapshot {
	return {
		state: cloneEditorState(snapshot.state),
		pastes: new Map(snapshot.pastes),
		pasteCounter: snapshot.pasteCounter,
	};
}

// autocomplete chain

function waitForAutocompleteChain(
	task: Promise<void>,
	timeoutMs: number,
): Promise<void> {
	return new Promise((resolve) => {
		const finish = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(finish, timeoutMs);
		timer.unref?.();
		void task.then(finish, finish);
	});
}

// editor options

export interface EditorOptions {
	paddingX?: number;
	autocompleteMaxVisible?: number;
}

// EDITOR COMPONENT ------------------------------------------------------------

export class Editor implements Component, Focusable, TuiTextSelectionTarget {
	private state: EditorState = {
		lines: [""],
		cursorLine: 0,
		cursorCol: 0,
	};

	focused: boolean = false;

	protected tui: TUI;
	private theme: EditorTheme;
	private paddingX: number = 0;

	private lastWidth: number = 80;
	private renderedPaddingX = 0;
	private renderedVisibleLineCount = 1;
	private renderedAutocompleteHeight = 0;

	private scrollOffset: number = 0;

	public borderColor: (str: string) => string;

	private autocompleteProvider?: AutocompleteProvider;
	private autocompleteTriggerCharacters = [
		...DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS,
	];
	private autocompleteTriggerPattern = buildTriggerPattern(
		this.autocompleteTriggerCharacters,
	);
	private autocompleteDebouncePattern = buildDebouncePattern(
		this.autocompleteTriggerCharacters,
	);
	private autocompleteList?: SelectList;
	private autocompleteState: "regular" | "force" | null = null;
	private autocompletePrefix: string = "";
	private autocompleteMaxVisible: number = DEFAULT_AUTOCOMPLETE_MAX_VISIBLE;
	private autocompleteAbort?: AbortController;
	private autocompleteDebounceTimer?: ReturnType<typeof setTimeout>;
	private autocompleteRequestTask: Promise<void> = Promise.resolve();
	private autocompleteStartToken: number = 0;
	private autocompleteRequestId: number = 0;

	private pastes: Map<number, string> = new Map();
	private pasteCounter: number = 0;

	private pasteBuffer: string = "";
	private isInPaste: boolean = false;

	private history: string[] = [];
	private historyIndex: number = -1;
	private historyDraft: EditorState | null = null;

	private killRing = new KillRing();
	private lastAction: "kill" | "yank" | "type-word" | null = null;

	private jumpMode: "forward" | "backward" | null = null;

	private preferredVisualCol: number | null = null;

	private snappedFromCursorCol: number | null = null;
	private snappedVisualCol: number | null = null;

	private undoStack = new UndoStack<EditorSnapshot>(cloneEditorSnapshot);

	public onSubmit?: (text: string) => void;
	public onChange?: (text: string) => void;
	public disableSubmit: boolean = false;

	// lifecycle ------------------------------------------------------------------

	constructor(tui: TUI, theme: EditorTheme, options: EditorOptions = {}) {
		this.tui = tui;
		this.theme = theme;
		this.borderColor = theme.borderColor;
		const paddingX = options.paddingX ?? 0;
		this.paddingX = Number.isFinite(paddingX)
			? Math.max(0, Math.floor(paddingX))
			: 0;
		const maxVisible =
			options.autocompleteMaxVisible ?? DEFAULT_AUTOCOMPLETE_MAX_VISIBLE;
		this.autocompleteMaxVisible = Number.isFinite(maxVisible)
			? Math.max(
					MIN_AUTOCOMPLETE_MAX_VISIBLE,
					Math.min(MAX_AUTOCOMPLETE_MAX_VISIBLE, Math.floor(maxVisible)),
				)
			: DEFAULT_AUTOCOMPLETE_MAX_VISIBLE;
	}

	private validPasteIds(): Set<number> {
		return new Set(this.pastes.keys());
	}

	private segment(
		text: string,
		mode: "word" | "grapheme",
	): Iterable<Intl.SegmentData> {
		return segmentText(text, mode, this.validPasteIds());
	}

	getPaddingX(): number {
		return this.paddingX;
	}

	setPaddingX(padding: number): void {
		const newPadding = Number.isFinite(padding)
			? Math.max(0, Math.floor(padding))
			: 0;
		if (this.paddingX !== newPadding) {
			this.paddingX = newPadding;
			this.tui.requestRender();
		}
	}

	getAutocompleteMaxVisible(): number {
		return this.autocompleteMaxVisible;
	}

	setAutocompleteMaxVisible(maxVisible: number): void {
		const newMaxVisible = Number.isFinite(maxVisible)
			? Math.max(
					MIN_AUTOCOMPLETE_MAX_VISIBLE,
					Math.min(MAX_AUTOCOMPLETE_MAX_VISIBLE, Math.floor(maxVisible)),
				)
			: DEFAULT_AUTOCOMPLETE_MAX_VISIBLE;
		if (this.autocompleteMaxVisible !== newMaxVisible) {
			this.autocompleteMaxVisible = newMaxVisible;
			this.tui.requestRender();
		}
	}

	setAutocompleteProvider(provider: AutocompleteProvider): void {
		this.cancelAutocomplete();
		this.autocompleteProvider = provider;
		this.setAutocompleteTriggerCharacters(provider.triggerCharacters ?? []);
	}

	// history --------------------------------------------------------------------

	addToHistory(text: string): void {
		const trimmed = text.trim();
		if (!trimmed) return;
		if (this.history.length > 0 && this.history[0] === trimmed) return;
		this.history.unshift(trimmed);
		if (this.history.length > MAX_HISTORY) {
			this.history.pop();
		}
	}

	private isEditorEmpty(): boolean {
		return this.state.lines.length === 1 && this.state.lines[0] === "";
	}

	private isOnFirstVisualLine(): boolean {
		const visualLines = this.buildVisualLineMap(this.lastWidth);
		const currentVisualLine = this.findCurrentVisualLine(visualLines);
		return currentVisualLine === 0;
	}

	private isOnLastVisualLine(): boolean {
		const visualLines = this.buildVisualLineMap(this.lastWidth);
		const currentVisualLine = this.findCurrentVisualLine(visualLines);
		return currentVisualLine === visualLines.length - 1;
	}

	private navigateHistory(direction: 1 | -1): void {
		this.lastAction = null;
		if (this.history.length === 0) return;

		const newIndex = this.historyIndex - direction;
		if (newIndex < -1 || newIndex >= this.history.length) return;

		if (this.historyIndex === -1 && newIndex >= 0) {
			this.pushUndoSnapshot();
			this.historyDraft = cloneEditorState(this.state);
		}

		this.historyIndex = newIndex;

		if (this.historyIndex === -1) {
			const draft = this.historyDraft;
			this.historyDraft = null;
			if (draft) {
				this.state = draft;
				this.preferredVisualCol = null;
				this.snappedFromCursorCol = null;
				this.scrollOffset = 0;
				if (this.onChange) this.onChange(this.getText());
			} else {
				this.setTextInternal("");
			}
		} else {
			this.setTextInternal(
				this.history[this.historyIndex] || "",
				direction === -1 ? "start" : "end",
			);
		}
	}

	private exitHistoryBrowsing(): void {
		this.historyIndex = -1;
		this.historyDraft = null;
	}

	private setTextInternal(
		text: string,
		cursorPlacement: "start" | "end" = "end",
	): void {
		const lines = text.split("\n");
		this.state.lines = lines.length === 0 ? [""] : lines;
		this.state.cursorLine =
			cursorPlacement === "start" ? 0 : this.state.lines.length - 1;
		this.setCursorCol(
			cursorPlacement === "start"
				? 0
				: this.state.lines[this.state.cursorLine]?.length || 0,
		);
		this.scrollOffset = 0;

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	invalidate(): void {}

	// render ---------------------------------------------------------------------

	private renderBorder(
		width: number,
		hiddenLineCount: number,
		direction: "up" | "down",
	): string {
		const horizontal = getGlyphSet().horizontal;
		const border =
			hiddenLineCount > 0
				? createScrollBorder(direction, hiddenLineCount, width)
				: horizontal.repeat(width);

		return this.borderColor(border);
	}

	protected renderTopBorder(width: number, hiddenLineCount: number): string {
		return this.renderBorder(width, hiddenLineCount, "up");
	}

	protected renderBottomBorder(
		width: number,
		hiddenLineCount: number,
	): string {
		return this.renderBorder(width, hiddenLineCount, "down");
	}

	render(width: number): string[] {
		const paddingX = clampPaddingX(width, this.paddingX);
		this.renderedPaddingX = paddingX;
		const contentWidth = Math.max(1, width - paddingX * 2);

		const layoutWidth = Math.max(1, contentWidth - (paddingX ? 0 : 1));

		this.lastWidth = layoutWidth;

		const layoutLines = this.layoutText(layoutWidth);

		const terminalRows = this.tui.terminal.rows;
		const maxVisibleLines = visibleLineCount(terminalRows);

		let cursorLineIndex = layoutLines.findIndex((line) => line.hasCursor);
		if (cursorLineIndex === -1) cursorLineIndex = 0;

		if (cursorLineIndex < this.scrollOffset) {
			this.scrollOffset = cursorLineIndex;
		} else if (cursorLineIndex >= this.scrollOffset + maxVisibleLines) {
			this.scrollOffset = cursorLineIndex - maxVisibleLines + 1;
		}

		const maxScrollOffset = Math.max(0, layoutLines.length - maxVisibleLines);
		this.scrollOffset = Math.max(
			0,
			Math.min(this.scrollOffset, maxScrollOffset),
		);

		const visibleLines = layoutLines.slice(
			this.scrollOffset,
			this.scrollOffset + maxVisibleLines,
		);
		this.renderedVisibleLineCount = visibleLines.length;

		const result: string[] = [];
		const leftPadding = " ".repeat(paddingX);
		const rightPadding = leftPadding;

		result.push(this.renderTopBorder(width, this.scrollOffset));

		const selectionActive = this.tui.isTextSelectionActive?.() ?? false;
		const showHardwareCursor = this.tui.getShowHardwareCursor?.() ?? false;
		const emitCursorMarker = this.focused && !selectionActive;
		const paintCursorCell = !selectionActive && !showHardwareCursor;

		for (const layoutLine of visibleLines) {
			let displayText = layoutLine.text;
			let lineVisibleWidth = visibleWidth(layoutLine.text);
			let cursorInPadding = false;

			if (layoutLine.hasCursor && layoutLine.cursorPos !== undefined) {
				const before = displayText.slice(0, layoutLine.cursorPos);
				const after = displayText.slice(layoutLine.cursorPos);

				const marker = emitCursorMarker ? CURSOR_MARKER : "";

				if (!paintCursorCell) {
					displayText = before + marker + after;
				} else if (after.length > 0) {
					const afterGraphemes = [...this.segment(after, "grapheme")];
					const firstGrapheme = afterGraphemes[0]?.segment || "";
					const restAfter = after.slice(firstGrapheme.length);
					const cursor = `\x1b[7m${firstGrapheme}\x1b[0m`;
					displayText = before + marker + cursor + restAfter;
				} else {
					const cursor = "\x1b[7m \x1b[0m";
					displayText = before + marker + cursor;
					lineVisibleWidth = lineVisibleWidth + 1;
					if (lineVisibleWidth > contentWidth && paddingX > 0) {
						cursorInPadding = true;
					}
				}
			}

			const lineRightPadding = cursorInPadding
				? rightPadding.slice(1)
				: rightPadding;
			const maxContentWidth = cursorInPadding
				? contentWidth + 1
				: contentWidth;

			result.push(
				`${leftPadding}${padLine(truncateToWidth(displayText, maxContentWidth, ""), contentWidth)}${lineRightPadding}`,
			);
		}

		const linesBelow =
			layoutLines.length - (this.scrollOffset + visibleLines.length);
		result.push(this.renderBottomBorder(width, linesBelow));

		this.renderedAutocompleteHeight = 0;
		if (this.autocompleteState && this.autocompleteList) {
			const autocompleteResult = this.autocompleteList.render(contentWidth);
			this.renderedAutocompleteHeight = autocompleteResult.length;
			for (const line of autocompleteResult) {
				result.push(
					`${leftPadding}${padLine(line, contentWidth)}${rightPadding}`,
				);
			}
		}

		return result;
	}

	// mouse ----------------------------------------------------------------------

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const autocompleteStartRow = this.renderedVisibleLineCount + 2;
		if (
			this.autocompleteState &&
			this.autocompleteList &&
			event.y >= autocompleteStartRow &&
			event.y < autocompleteStartRow + this.renderedAutocompleteHeight
		) {
			const maxPadding = Math.max(0, Math.floor((event.width - 1) / 2));
			const paddingX = Math.min(this.paddingX, maxPadding);
			const contentWidth = Math.max(1, event.width - paddingX * 2);
			const result = this.autocompleteList.handleMouse?.({
				...event,
				x: event.x - paddingX,
				y: event.y - autocompleteStartRow,
				width: contentWidth,
				height: this.renderedAutocompleteHeight,
			});
			return result ? { ...result, focus: true } : undefined;
		}

		if (event.type !== "click" || event.button !== "left") return undefined;
		if (event.y <= 0 || event.y > this.renderedVisibleLineCount)
			return { handled: true, focus: true };

		const visualLines = this.buildVisualLineMap(this.lastWidth);
		const visualLineIndex = this.scrollOffset + event.y - 1;
		const visualLine = visualLines[visualLineIndex];
		if (!visualLine) return { handled: true, focus: true };
		const logicalLine = this.state.lines[visualLine.logicalLine] ?? "";
		const chunkEnd = visualLine.startCol + visualLine.length;
		const chunk = logicalLine.slice(visualLine.startCol, chunkEnd);
		const maxPadding = Math.max(0, Math.floor((event.width - 1) / 2));
		const paddingX = Math.min(this.paddingX, maxPadding);
		const targetColumn = Math.max(0, event.x - paddingX);
		let visibleColumn = 0;
		let targetIndex = chunk.length;
		let lastGraphemeIndex = 0;
		for (const grapheme of this.segment(chunk, "grapheme")) {
			const nextColumn = visibleColumn + visibleWidth(grapheme.segment);
			lastGraphemeIndex = grapheme.index;
			if (targetColumn < nextColumn) {
				targetIndex = grapheme.index;
				break;
			}
			visibleColumn = nextColumn;
		}
		const isLastSegment =
			visualLineIndex === visualLines.length - 1 ||
			visualLines[visualLineIndex + 1]?.logicalLine !==
				visualLine.logicalLine;
		if (!isLastSegment && targetIndex === chunk.length && chunk.length > 0)
			targetIndex = lastGraphemeIndex;

		this.state.cursorLine = visualLine.logicalLine;
		this.setCursorCol(visualLine.startCol + targetIndex);
		this.lastAction = null;
		this.exitHistoryBrowsing();
		if (this.autocompleteState) this.updateAutocomplete();
		return { handled: true, focus: true };
	}

	deleteScreenSelection(
		start: { row: number; col: number },
		end: { row: number; col: number },
	): boolean {
		if (
			start.row > end.row ||
			(start.row === end.row && start.col >= end.col)
		)
			return false;

		const lastVisibleRow = this.renderedVisibleLineCount;
		if (end.row < 1 || start.row > lastVisibleRow) return false;

		const visualLines = this.buildVisualLineMap(this.lastWidth);
		if (visualLines.length === 0) return false;

		const mapPoint = (row: number, col: number) => {
			const clampedRow = Math.max(1, Math.min(lastVisibleRow, row));
			let clampedCol = col;
			if (row <= 0) clampedCol = 0;
			else if (row > lastVisibleRow) clampedCol = Number.POSITIVE_INFINITY;
			const visualIndex = Math.max(
				0,
				Math.min(
					visualLines.length - 1,
					this.scrollOffset + clampedRow - 1,
				),
			);
			const visualLine = visualLines[visualIndex]!;
			const line = this.state.lines[visualLine.logicalLine] ?? "";
			const chunk = line.slice(
				visualLine.startCol,
				visualLine.startCol + visualLine.length,
			);
			const targetCell = Math.max(
				0,
				Math.min(visibleWidth(chunk), clampedCol - this.renderedPaddingX),
			);

			let cell = 0;
			let index = 0;
			for (const grapheme of this.segment(chunk, "grapheme")) {
				const width = visibleWidth(grapheme.segment);
				if (targetCell < cell + width) break;
				cell += width;
				index += grapheme.segment.length;
			}

			return {
				line: visualLine.logicalLine,
				col: visualLine.startCol + index,
			};
		};

		const startPoint = mapPoint(start.row, start.col);
		const endPoint = mapPoint(end.row, end.col);
		const offsetOf = (point: { line: number; col: number }): number => {
			let offset = 0;
			for (let index = 0; index < point.line; index++) {
				offset += (this.state.lines[index] ?? "").length + 1;
			}
			return offset + point.col;
		};

		const startOffset = offsetOf(startPoint);
		const endOffset = offsetOf(endPoint);
		if (endOffset <= startOffset) return false;

		this.cancelAutocomplete();
		this.exitHistoryBrowsing();
		this.pushUndoSnapshot();
		this.lastAction = null;

		const text = this.state.lines.join("\n");
		const nextText = text.slice(0, startOffset) + text.slice(endOffset);
		this.state.lines = nextText.split("\n");
		this.state.cursorLine = Math.min(
			startPoint.line,
			this.state.lines.length - 1,
		);
		this.setCursorCol(startPoint.col);
		if (this.onChange) this.onChange(nextText);
		return true;
	}

	// input ----------------------------------------------------------------------

	handleInput(data: string): void {
		const kb = getKeybindings();

		if (this.jumpMode !== null) {
			if (
				kb.matches(data, "tui.editor.jumpForward") ||
				kb.matches(data, "tui.editor.jumpBackward")
			) {
				this.jumpMode = null;
				return;
			}

			const printable =
				decodePrintableKey(data) ??
				(data.charCodeAt(0) >= 32 ? data : undefined);
			if (printable !== undefined) {
				const direction = this.jumpMode;
				this.jumpMode = null;
				this.jumpToChar(printable, direction);
				return;
			}

			this.jumpMode = null;
		}

		const pasteStart = data.indexOf(PASTE_START);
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
				if (pasteContent.length > 0) {
					this.handlePaste(pasteContent);
				}
				this.isInPaste = false;
				const remaining = this.pasteBuffer.substring(
					endIndex + PASTE_END.length,
				);
				this.pasteBuffer = "";
				if (remaining.length > 0) {
					this.handleInput(remaining);
				}
				return;
			}
			return;
		}

		if (kb.matches(data, "tui.input.copy")) {
			return;
		}

		if (kb.matches(data, "tui.editor.undo")) {
			this.undo();
			return;
		}

		if (this.autocompleteState && this.autocompleteList) {
			if (kb.matches(data, "tui.select.cancel")) {
				this.cancelAutocomplete();
				return;
			}

			if (
				kb.matches(data, "tui.select.up") ||
				kb.matches(data, "tui.select.down")
			) {
				this.autocompleteList.handleInput(data);
				return;
			}

			if (kb.matches(data, "tui.input.tab")) {
				const selected = this.autocompleteList.getSelectedItem();
				if (selected && this.autocompleteProvider) {
					const applied = this.applyCompletionItem(
						selected,
						this.autocompletePrefix,
					);
					this.cancelAutocomplete();
					if (applied && this.onChange) this.onChange(this.getText());
				}
				return;
			}

			if (kb.matches(data, "tui.select.confirm")) {
				const selected = this.autocompleteList.getSelectedItem();
				if (selected && this.autocompleteProvider) {
					const applied = this.applyCompletionItem(
						selected,
						this.autocompletePrefix,
					);
					const isCommand = this.autocompletePrefix.startsWith("/");
					this.cancelAutocomplete();
					if (!applied) return;

					if (!isCommand) {
						if (this.onChange) this.onChange(this.getText());
						return;
					}
				}
			}
		}

		if (kb.matches(data, "tui.input.tab") && !this.autocompleteState) {
			this.handleTabCompletion();
			return;
		}

		if (kb.matches(data, "tui.editor.deleteToLineEnd")) {
			this.deleteToEndOfLine();
			return;
		}
		if (kb.matches(data, "tui.editor.deleteToLineStart")) {
			this.deleteToStartOfLine();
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
		if (
			kb.matches(data, "tui.editor.deleteCharBackward") ||
			data === "\x08" ||
			matchesKey(data, "shift+backspace")
		) {
			this.handleBackspace();
			return;
		}
		if (
			kb.matches(data, "tui.editor.deleteCharForward") ||
			matchesKey(data, "shift+delete")
		) {
			this.handleForwardDelete();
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

		if (kb.matches(data, "tui.editor.historyPrevious")) {
			this.cancelAutocomplete();
			this.navigateHistory(-1);
			return;
		}
		if (kb.matches(data, "tui.editor.historyNext")) {
			this.cancelAutocomplete();
			this.navigateHistory(1);
			return;
		}

		if (kb.matches(data, "tui.editor.cursorLineStart")) {
			this.moveToLineStart();
			return;
		}
		if (kb.matches(data, "tui.editor.cursorLineEnd")) {
			this.moveToLineEnd();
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

		if (data.charCodeAt(0) === 10 && data.length > 1) {
			this.addNewLine();
			this.handleInput(data.slice(1));
			return;
		}

		if (
			kb.matches(data, "tui.input.newLine") ||
			data === "\x1b\r" ||
			data === "\x1b[13;2~" ||
			(data.length > 1 && data.includes("\x1b") && data.includes("\r")) ||
			(data === "\n" && data.length === 1)
		) {
			if (this.shouldSubmitOnBackslashEnter(data, kb)) {
				this.handleBackspace();
				this.submitValue();
				return;
			}
			this.addNewLine();
			return;
		}

		if (kb.matches(data, "tui.input.submit")) {
			if (this.disableSubmit) return;

			const currentLine = this.state.lines[this.state.cursorLine] || "";
			if (
				this.state.cursorCol > 0 &&
				currentLine[this.state.cursorCol - 1] === "\\"
			) {
				this.handleBackspace();
				this.addNewLine();
				return;
			}

			this.submitValue();
			return;
		}

		if (kb.matches(data, "tui.editor.cursorUp")) {
			if (
				this.isOnFirstVisualLine() &&
				(this.isEditorEmpty() ||
					this.historyIndex > -1 ||
					this.state.cursorCol === 0)
			) {
				this.navigateHistory(-1);
			} else if (this.isOnFirstVisualLine()) {
				this.moveToLineStart();
			} else {
				this.moveCursor(-1, 0);
			}
			return;
		}
		if (kb.matches(data, "tui.editor.cursorDown")) {
			if (this.historyIndex > -1 && this.isOnLastVisualLine()) {
				this.navigateHistory(1);
			} else if (this.isOnLastVisualLine()) {
				this.moveToLineEnd();
			} else {
				this.moveCursor(1, 0);
			}
			return;
		}
		if (kb.matches(data, "tui.editor.cursorRight")) {
			this.moveCursor(0, 1);
			return;
		}
		if (kb.matches(data, "tui.editor.cursorLeft")) {
			this.moveCursor(0, -1);
			return;
		}

		if (kb.matches(data, "tui.editor.pageUp")) {
			this.pageScroll(-1);
			return;
		}
		if (kb.matches(data, "tui.editor.pageDown")) {
			this.pageScroll(1);
			return;
		}

		if (kb.matches(data, "tui.editor.jumpForward")) {
			this.jumpMode = "forward";
			return;
		}
		if (kb.matches(data, "tui.editor.jumpBackward")) {
			this.jumpMode = "backward";
			return;
		}

		if (matchesKey(data, "shift+space")) {
			this.insertCharacter(" ");
			return;
		}

		const printable = decodePrintableKey(data);
		if (printable !== undefined) {
			this.insertCharacter(printable);
			return;
		}

		if (data.charCodeAt(0) >= 32 && !hasControlChars(data)) {
			this.insertCharacter(data);
		}
	}

	// layout ---------------------------------------------------------------------

	private layoutText(contentWidth: number): LayoutLine[] {
		const layoutLines: LayoutLine[] = [];

		if (
			this.state.lines.length === 0 ||
			(this.state.lines.length === 1 && this.state.lines[0] === "")
		) {
			layoutLines.push({
				text: "",
				hasCursor: true,
				cursorPos: 0,
			});
			return layoutLines;
		}

		for (let i = 0; i < this.state.lines.length; i++) {
			const line = this.state.lines[i] || "";
			const isCurrentLine = i === this.state.cursorLine;
			const lineVisibleWidth = visibleWidth(line);

			if (lineVisibleWidth <= contentWidth) {
				if (isCurrentLine) {
					layoutLines.push({
						text: line,
						hasCursor: true,
						cursorPos: this.state.cursorCol,
					});
				} else {
					layoutLines.push({
						text: line,
						hasCursor: false,
					});
				}
			} else {
				const chunks = wordWrapLine(line, contentWidth, [
					...this.segment(line, "grapheme"),
				]);

				for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
					const chunk = chunks[chunkIndex];
					if (!chunk) continue;

					const cursorPos = this.state.cursorCol;
					const isLastChunk = chunkIndex === chunks.length - 1;

					let hasCursorInChunk = false;
					let adjustedCursorPos = 0;

					if (isCurrentLine) {
						if (isLastChunk) {
							hasCursorInChunk = cursorPos >= chunk.startIndex;
							adjustedCursorPos = cursorPos - chunk.startIndex;
						} else {
							hasCursorInChunk =
								cursorPos >= chunk.startIndex &&
								cursorPos < chunk.endIndex;
							if (hasCursorInChunk) {
								adjustedCursorPos = cursorPos - chunk.startIndex;
								if (adjustedCursorPos > chunk.text.length) {
									adjustedCursorPos = chunk.text.length;
								}
							}
						}
					}

					if (hasCursorInChunk) {
						layoutLines.push({
							text: chunk.text,
							hasCursor: true,
							cursorPos: adjustedCursorPos,
						});
					} else {
						layoutLines.push({
							text: chunk.text,
							hasCursor: false,
						});
					}
				}
			}
		}

		return layoutLines;
	}

	// api ------------------------------------------------------------------------

	getText(): string {
		return this.state.lines.join("\n");
	}

	private expandPasteMarkers(text: string): string {
		return text.replace(PASTE_MARKER_REGEX, (fullMatch, idGroup) => {
			const pasteContent = this.pastes.get(Number(idGroup));
			return pasteContent ?? fullMatch;
		});
	}

	private removePasteMarkerAt(
		lineIndex: number,
		markerStart: number,
		targetId: number,
		markerLength: number,
	): void {
		const line = this.state.lines[lineIndex] ?? "";
		const liveIds = new Set(this.pastes.keys());

		let renumberShift = 0;
		for (const match of line.matchAll(PASTE_MARKER_REGEX)) {
			const index = match.index ?? 0;
			if (index >= markerStart) break;

			const id = Number(match[1]);
			if (id <= targetId || !liveIds.has(id)) continue;

			renumberShift += String(id - 1).length - String(id).length;
		}

		this.state.lines[lineIndex] =
			line.slice(0, markerStart) + line.slice(markerStart + markerLength);

		this.pastes.delete(targetId);
		const higherIds = [...this.pastes.keys()]
			.filter((id) => id > targetId)
			.sort((a, b) => a - b);
		for (const id of higherIds) {
			this.pastes.set(id - 1, this.pastes.get(id)!);
			this.pastes.delete(id);
		}

		this.state.lines = this.state.lines.map((current) =>
			current.replace(
				PASTE_MARKER_REGEX,
				(fullMatch, idGroup, suffixGroup) => {
					const id = Number(idGroup);
					if (id <= targetId || !liveIds.has(id)) return fullMatch;
					return `[paste #${id - 1}${suffixGroup ?? ""}]`;
				},
			),
		);

		this.pasteCounter = this.pastes.size;
		this.setCursorCol(Math.max(0, markerStart + renumberShift));
	}

	getExpandedText(): string {
		return this.expandPasteMarkers(this.state.lines.join("\n"));
	}

	getLines(): string[] {
		return [...this.state.lines];
	}

	getCursor(): { line: number; col: number } {
		return { line: this.state.cursorLine, col: this.state.cursorCol };
	}

	getTextSelectionLeft(): number {
		return this.renderedPaddingX;
	}

	getTextSelectionEnd(row: number): number | undefined {
		const visualIndex = this.scrollOffset + row - 1;
		const visualLine = this.buildVisualLineMap(this.lastWidth)[visualIndex];
		if (!visualLine) return undefined;
		const line = this.state.lines[visualLine.logicalLine] ?? "";
		const chunk = line.slice(
			visualLine.startCol,
			visualLine.startCol + visualLine.length,
		);
		return visibleWidth(chunk);
	}

	setText(text: string): void {
		this.cancelAutocomplete();
		this.lastAction = null;
		this.exitHistoryBrowsing();
		const normalized = this.normalizeText(text);
		const changed = this.getText() !== normalized;
		if (changed) {
			this.pushUndoSnapshot();
			this.pastes.clear();
			this.pasteCounter = 0;
		}
		this.setTextInternal(normalized);
	}

	insertTextAtCursor(text: string): void {
		if (!text) return;
		this.cancelAutocomplete();
		this.pushUndoSnapshot();
		this.lastAction = null;
		this.exitHistoryBrowsing();
		this.insertTextAtCursorInternal(text);
	}

	private normalizeText(text: string): string {
		return text
			.replace(/\r\n/g, "\n")
			.replace(/\r/g, "\n")
			.replace(/\t/g, "    ");
	}

	private insertTextAtCursorInternal(text: string): void {
		if (!text) return;

		const normalized = this.normalizeText(text);
		const insertedLines = normalized.split("\n");

		const currentLine = this.state.lines[this.state.cursorLine] || "";
		const beforeCursor = currentLine.slice(0, this.state.cursorCol);
		const afterCursor = currentLine.slice(this.state.cursorCol);

		if (insertedLines.length === 1) {
			this.state.lines[this.state.cursorLine] =
				beforeCursor + normalized + afterCursor;
			this.setCursorCol(this.state.cursorCol + normalized.length);
		} else {
			this.state.lines = [
				...this.state.lines.slice(0, this.state.cursorLine),

				beforeCursor + insertedLines[0],

				...insertedLines.slice(1, -1),

				insertedLines[insertedLines.length - 1] + afterCursor,

				...this.state.lines.slice(this.state.cursorLine + 1),
			];

			this.state.cursorLine += insertedLines.length - 1;
			this.setCursorCol(
				(insertedLines[insertedLines.length - 1] || "").length,
			);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	private insertCharacter(char: string, skipUndoCoalescing?: boolean): void {
		this.exitHistoryBrowsing();

		if (!skipUndoCoalescing) {
			if (isWhitespaceChar(char) || this.lastAction !== "type-word") {
				this.pushUndoSnapshot();
			}
			this.lastAction = "type-word";
		}

		const line = this.state.lines[this.state.cursorLine] || "";

		const before = line.slice(0, this.state.cursorCol);
		const after = line.slice(this.state.cursorCol);

		this.state.lines[this.state.cursorLine] = before + char + after;
		this.setCursorCol(this.state.cursorCol + char.length);

		if (this.onChange) {
			this.onChange(this.getText());
		}

		if (!this.autocompleteState) {
			if (char === "/" && this.isAtStartOfMessage()) {
				this.tryTriggerAutocomplete();
			} else if (this.autocompleteTriggerCharacters.includes(char)) {
				const currentLine = this.state.lines[this.state.cursorLine] || "";
				const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
				if (this.autocompleteTriggerPattern.test(textBeforeCursor)) {
					this.tryTriggerAutocomplete();
				}
			} else if (/[a-zA-Z0-9.\-_]/.test(char) || cjkBreakRegex.test(char)) {
				const currentLine = this.state.lines[this.state.cursorLine] || "";
				const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
				if (this.isInSlashCommandContext(textBeforeCursor)) {
					this.tryTriggerAutocomplete();
				} else if (this.autocompleteTriggerPattern.test(textBeforeCursor)) {
					this.tryTriggerAutocomplete();
				}
			}
		} else {
			this.updateAutocomplete();
		}
	}

	private handlePaste(pastedText: string): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();
		this.lastAction = null;

		this.pushUndoSnapshot();

		const decodedText = pastedText.replace(
			/\x1b\[(\d+);5u/g,
			(match, code) => {
				const cp = Number(code);
				if (cp >= 97 && cp <= 122) return String.fromCharCode(cp - 96);
				if (cp >= 65 && cp <= 90) return String.fromCharCode(cp - 64);
				return match;
			},
		);

		const cleanText = this.normalizeText(decodedText);

		let filteredText = cleanText
			.split("")
			.filter((char) => {
				const code = char.charCodeAt(0);
				if (char === "\n") return true;
				return code >= 32 && code !== 0x7f && (code < 0x80 || code > 0x9f);
			})
			.join("");

		if (/^[/~.]/.test(filteredText)) {
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const charBeforeCursor =
				this.state.cursorCol > 0
					? currentLine[this.state.cursorCol - 1]
					: "";
			if (charBeforeCursor && /\w/.test(charBeforeCursor)) {
				filteredText = ` ${filteredText}`;
			}
		}

		const pastedLines = filteredText.split("\n");

		const totalChars = filteredText.length;
		if (
			pastedLines.length > PASTE_LINE_LIMIT ||
			totalChars > PASTE_CHAR_LIMIT
		) {
			this.pasteCounter++;
			const pasteId = this.pasteCounter;
			this.pastes.set(pasteId, filteredText);

			const marker =
				pastedLines.length > PASTE_LINE_LIMIT
					? `[paste #${pasteId} +${pastedLines.length} lines]`
					: `[paste #${pasteId} ${totalChars} chars]`;
			this.insertTextAtCursorInternal(marker);
			return;
		}

		this.insertTextAtCursorInternal(filteredText);
	}

	private addNewLine(): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();
		this.lastAction = null;

		this.pushUndoSnapshot();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		const before = currentLine.slice(0, this.state.cursorCol);
		const after = currentLine.slice(this.state.cursorCol);

		this.state.lines[this.state.cursorLine] = before;
		this.state.lines.splice(this.state.cursorLine + 1, 0, after);

		this.state.cursorLine++;
		this.setCursorCol(0);

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	private shouldSubmitOnBackslashEnter(
		data: string,
		kb: ReturnType<typeof getKeybindings>,
	): boolean {
		if (this.disableSubmit) return false;
		if (!matchesKey(data, "enter")) return false;
		const submitKeys = kb.getKeys("tui.input.submit");
		const hasShiftEnter =
			submitKeys.includes("shift+enter") ||
			submitKeys.includes("shift+return");
		if (!hasShiftEnter) return false;

		const currentLine = this.state.lines[this.state.cursorLine] || "";
		return (
			this.state.cursorCol > 0 &&
			currentLine[this.state.cursorCol - 1] === "\\"
		);
	}

	private submitValue(): void {
		this.cancelAutocomplete();
		const result = this.expandPasteMarkers(
			this.state.lines.join("\n"),
		).trim();

		this.state = { lines: [""], cursorLine: 0, cursorCol: 0 };
		this.pastes.clear();
		this.pasteCounter = 0;
		this.exitHistoryBrowsing();
		this.scrollOffset = 0;
		this.undoStack.clear();
		this.lastAction = null;

		if (this.onChange) this.onChange("");
		if (this.onSubmit) this.onSubmit(result);
	}

	private handleBackspace(): void {
		this.exitHistoryBrowsing();
		this.lastAction = null;

		if (this.state.cursorCol > 0) {
			this.pushUndoSnapshot();

			let line = this.state.lines[this.state.cursorLine] || "";
			const beforeCursor = line.slice(0, this.state.cursorCol);

			const graphemes = [...this.segment(beforeCursor, "grapheme")];
			const lastGrapheme = graphemes[graphemes.length - 1];
			const graphemeLength = lastGrapheme ? lastGrapheme.segment.length : 1;
			const isPastedSegmented = PASTE_MARKER_SINGLE.exec(
				lastGrapheme.segment,
			);

			if (isPastedSegmented) {
				const targetId = Number(isPastedSegmented[1]);
				this.removePasteMarkerAt(
					this.state.cursorLine,
					this.state.cursorCol - graphemeLength,
					targetId,
					graphemeLength,
				);
			} else {
				line = this.state.lines[this.state.cursorLine] || "";
				const before = line.slice(0, this.state.cursorCol - graphemeLength);
				const after = line.slice(this.state.cursorCol);
				this.state.lines[this.state.cursorLine] = before + after;
				this.setCursorCol(this.state.cursorCol - graphemeLength);
			}
		} else if (this.state.cursorLine > 0) {
			this.pushUndoSnapshot();

			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const previousLine = this.state.lines[this.state.cursorLine - 1] || "";

			this.state.lines[this.state.cursorLine - 1] =
				previousLine + currentLine;
			this.state.lines.splice(this.state.cursorLine, 1);

			this.state.cursorLine--;
			this.setCursorCol(previousLine.length);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}

		this.refreshAutocompleteAfterEdit();
	}

	// cursor ---------------------------------------------------------------------

	private setCursorCol(col: number): void {
		this.state.cursorCol = col;
		this.preferredVisualCol = null;
		this.snappedFromCursorCol = null;
		this.snappedVisualCol = null;
	}

	private moveToVisualLine(
		visualLines: Array<{
			logicalLine: number;
			startCol: number;
			length: number;
		}>,
		currentVisualLine: number,
		targetVisualLine: number,
	): void {
		const currentVL = visualLines[currentVisualLine];
		const targetVL = visualLines[targetVisualLine];
		if (!(currentVL && targetVL)) return;

		const currentLine = this.state.lines[currentVL.logicalLine] || "";
		let currentVisualCol: number;
		if (
			this.snappedFromCursorCol !== null &&
			this.snappedVisualCol !== null
		) {
			currentVisualCol = this.snappedVisualCol;
		} else {
			currentVisualCol = visibleWidth(
				currentLine.slice(currentVL.startCol, this.state.cursorCol),
			);
		}

		const isLastSourceSegment =
			currentVisualLine === visualLines.length - 1 ||
			visualLines[currentVisualLine + 1]?.logicalLine !==
				currentVL.logicalLine;
		const sourceSegmentWidth = visibleWidth(
			currentLine.slice(
				currentVL.startCol,
				currentVL.startCol + currentVL.length,
			),
		);
		const sourceMaxVisualCol = isLastSourceSegment
			? sourceSegmentWidth
			: Math.max(0, sourceSegmentWidth - 1);

		const isLastTargetSegment =
			targetVisualLine === visualLines.length - 1 ||
			visualLines[targetVisualLine + 1]?.logicalLine !==
				targetVL.logicalLine;
		const logicalLine = this.state.lines[targetVL.logicalLine] || "";
		const targetSegment = logicalLine.slice(
			targetVL.startCol,
			targetVL.startCol + targetVL.length,
		);
		const targetSegmentWidth = visibleWidth(targetSegment);
		const targetMaxVisualCol = isLastTargetSegment
			? targetSegmentWidth
			: Math.max(0, targetSegmentWidth - 1);

		const moveToVisualCol = this.computeVerticalMoveColumn(
			currentVisualCol,
			sourceMaxVisualCol,
			targetMaxVisualCol,
		);

		this.state.cursorLine = targetVL.logicalLine;
		let targetCol = targetVL.startCol;
		let targetVisualCol = 0;
		for (const seg of this.segment(targetSegment, "grapheme")) {
			const segWidth = visibleWidth(seg.segment);
			if (targetVisualCol + segWidth > moveToVisualCol) break;
			targetVisualCol += segWidth;
			targetCol = targetVL.startCol + seg.index + seg.segment.length;
		}
		this.state.cursorCol = Math.min(targetCol, logicalLine.length);

		const segments = [...this.segment(logicalLine, "grapheme")];
		for (const seg of segments) {
			if (seg.index > this.state.cursorCol) break;
			if (seg.segment.length <= 1) continue;
			if (this.state.cursorCol < seg.index + seg.segment.length) {
				const isContinuation = seg.index < targetVL.startCol;
				const isMovingDown = targetVisualLine > currentVisualLine;

				if (isContinuation && isMovingDown) {
					const segEnd = seg.index + seg.segment.length;
					let next = targetVisualLine + 1;
					while (
						next < visualLines.length &&
						visualLines[next].logicalLine === targetVL.logicalLine &&
						visualLines[next].startCol < segEnd
					) {
						next++;
					}
					if (next < visualLines.length) {
						this.moveToVisualLine(visualLines, currentVisualLine, next);
						return;
					}
				}

				this.snappedFromCursorCol = this.state.cursorCol;
				this.snappedVisualCol = moveToVisualCol;
				this.state.cursorCol = seg.index;
				return;
			}
		}

		this.snappedFromCursorCol = null;
		this.snappedVisualCol = null;
	}

	private computeVerticalMoveColumn(
		currentVisualCol: number,
		sourceMaxVisualCol: number,
		targetMaxVisualCol: number,
	): number {
		const hasPreferred = this.preferredVisualCol !== null;
		const cursorInMiddle = currentVisualCol < sourceMaxVisualCol;
		const targetTooShort = targetMaxVisualCol < currentVisualCol;

		if (!hasPreferred || cursorInMiddle) {
			if (targetTooShort) {
				this.preferredVisualCol = currentVisualCol;
				return targetMaxVisualCol;
			}

			this.preferredVisualCol = null;
			return currentVisualCol;
		}

		const targetCantFitPreferred =
			targetMaxVisualCol < this.preferredVisualCol!;
		if (targetTooShort || targetCantFitPreferred) {
			return targetMaxVisualCol;
		}

		const result = this.preferredVisualCol!;
		this.preferredVisualCol = null;
		return result;
	}

	private moveToLineStart(): void {
		this.lastAction = null;
		this.setCursorCol(0);
	}

	private moveToLineEnd(): void {
		this.lastAction = null;
		const currentLine = this.state.lines[this.state.cursorLine] || "";
		this.setCursorCol(currentLine.length);
	}

	private deleteToStartOfLine(): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol > 0) {
			this.pushUndoSnapshot();

			const deletedText = currentLine.slice(0, this.state.cursorCol);
			this.killRing.push(deletedText, {
				prepend: true,
				accumulate: this.lastAction === "kill",
			});
			this.lastAction = "kill";

			this.state.lines[this.state.cursorLine] = currentLine.slice(
				this.state.cursorCol,
			);
			this.setCursorCol(0);
		} else if (this.state.cursorLine > 0) {
			this.pushUndoSnapshot();

			this.killRing.push("\n", {
				prepend: true,
				accumulate: this.lastAction === "kill",
			});
			this.lastAction = "kill";

			const previousLine = this.state.lines[this.state.cursorLine - 1] || "";
			this.state.lines[this.state.cursorLine - 1] =
				previousLine + currentLine;
			this.state.lines.splice(this.state.cursorLine, 1);
			this.state.cursorLine--;
			this.setCursorCol(previousLine.length);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	private deleteToEndOfLine(): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol < currentLine.length) {
			this.pushUndoSnapshot();

			const deletedText = currentLine.slice(this.state.cursorCol);
			this.killRing.push(deletedText, {
				prepend: false,
				accumulate: this.lastAction === "kill",
			});
			this.lastAction = "kill";

			this.state.lines[this.state.cursorLine] = currentLine.slice(
				0,
				this.state.cursorCol,
			);
		} else if (this.state.cursorLine < this.state.lines.length - 1) {
			this.pushUndoSnapshot();

			this.killRing.push("\n", {
				prepend: false,
				accumulate: this.lastAction === "kill",
			});
			this.lastAction = "kill";

			const nextLine = this.state.lines[this.state.cursorLine + 1] || "";
			this.state.lines[this.state.cursorLine] = currentLine + nextLine;
			this.state.lines.splice(this.state.cursorLine + 1, 1);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	private deleteWordBackwards(): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol === 0) {
			if (this.state.cursorLine > 0) {
				this.pushUndoSnapshot();

				this.killRing.push("\n", {
					prepend: true,
					accumulate: this.lastAction === "kill",
				});
				this.lastAction = "kill";

				const previousLine =
					this.state.lines[this.state.cursorLine - 1] || "";
				this.state.lines[this.state.cursorLine - 1] =
					previousLine + currentLine;
				this.state.lines.splice(this.state.cursorLine, 1);
				this.state.cursorLine--;
				this.setCursorCol(previousLine.length);
			}
		} else {
			this.pushUndoSnapshot();

			const wasKill = this.lastAction === "kill";

			const oldCursorCol = this.state.cursorCol;
			this.moveWordBackwards();
			const deleteFrom = this.state.cursorCol;
			this.setCursorCol(oldCursorCol);

			const deletedText = currentLine.slice(
				deleteFrom,
				this.state.cursorCol,
			);
			this.killRing.push(deletedText, {
				prepend: true,
				accumulate: wasKill,
			});
			this.lastAction = "kill";

			this.state.lines[this.state.cursorLine] =
				currentLine.slice(0, deleteFrom) +
				currentLine.slice(this.state.cursorCol);
			this.setCursorCol(deleteFrom);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	private deleteWordForward(): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol >= currentLine.length) {
			if (this.state.cursorLine < this.state.lines.length - 1) {
				this.pushUndoSnapshot();

				this.killRing.push("\n", {
					prepend: false,
					accumulate: this.lastAction === "kill",
				});
				this.lastAction = "kill";

				const nextLine = this.state.lines[this.state.cursorLine + 1] || "";
				this.state.lines[this.state.cursorLine] = currentLine + nextLine;
				this.state.lines.splice(this.state.cursorLine + 1, 1);
			}
		} else {
			this.pushUndoSnapshot();

			const wasKill = this.lastAction === "kill";

			const oldCursorCol = this.state.cursorCol;
			this.moveWordForwards();
			const deleteTo = this.state.cursorCol;
			this.setCursorCol(oldCursorCol);

			const deletedText = currentLine.slice(this.state.cursorCol, deleteTo);
			this.killRing.push(deletedText, {
				prepend: false,
				accumulate: wasKill,
			});
			this.lastAction = "kill";

			this.state.lines[this.state.cursorLine] =
				currentLine.slice(0, this.state.cursorCol) +
				currentLine.slice(deleteTo);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	private handleForwardDelete(): void {
		this.exitHistoryBrowsing();
		this.lastAction = null;

		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol < currentLine.length) {
			this.pushUndoSnapshot();

			const afterCursor = currentLine.slice(this.state.cursorCol);

			const graphemes = [...this.segment(afterCursor, "grapheme")];
			const firstGrapheme = graphemes[0];
			const graphemeLength = firstGrapheme
				? firstGrapheme.segment.length
				: 1;
			const pastedSegment = firstGrapheme
				? PASTE_MARKER_SINGLE.exec(firstGrapheme.segment)
				: null;

			if (pastedSegment) {
				this.removePasteMarkerAt(
					this.state.cursorLine,
					this.state.cursorCol,
					Number(pastedSegment[1]),
					graphemeLength,
				);
			} else {
				const before = currentLine.slice(0, this.state.cursorCol);
				const after = currentLine.slice(
					this.state.cursorCol + graphemeLength,
				);
				this.state.lines[this.state.cursorLine] = before + after;
			}
		} else if (this.state.cursorLine < this.state.lines.length - 1) {
			this.pushUndoSnapshot();

			const nextLine = this.state.lines[this.state.cursorLine + 1] || "";
			this.state.lines[this.state.cursorLine] = currentLine + nextLine;
			this.state.lines.splice(this.state.cursorLine + 1, 1);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}

		this.refreshAutocompleteAfterEdit();
	}

	private buildVisualLineMap(
		width: number,
	): Array<{ logicalLine: number; startCol: number; length: number }> {
		const visualLines: Array<{
			logicalLine: number;
			startCol: number;
			length: number;
		}> = [];

		for (let i = 0; i < this.state.lines.length; i++) {
			const line = this.state.lines[i] || "";
			const lineVisWidth = visibleWidth(line);
			if (line.length === 0) {
				visualLines.push({ logicalLine: i, startCol: 0, length: 0 });
			} else if (lineVisWidth <= width) {
				visualLines.push({
					logicalLine: i,
					startCol: 0,
					length: line.length,
				});
			} else {
				const chunks = wordWrapLine(line, width, [
					...this.segment(line, "grapheme"),
				]);
				for (const chunk of chunks) {
					visualLines.push({
						logicalLine: i,
						startCol: chunk.startIndex,
						length: chunk.endIndex - chunk.startIndex,
					});
				}
			}
		}

		return visualLines;
	}

	private findVisualLineAt(
		visualLines: Array<{
			logicalLine: number;
			startCol: number;
			length: number;
		}>,
		line: number,
		col: number,
	): number {
		for (let i = 0; i < visualLines.length; i++) {
			const vl = visualLines[i];
			if (!vl || vl.logicalLine !== line) continue;
			const offset = col - vl.startCol;
			const isLastSegmentOfLine =
				i === visualLines.length - 1 ||
				visualLines[i + 1]?.logicalLine !== vl.logicalLine;
			if (
				offset >= 0 &&
				(offset < vl.length ||
					(isLastSegmentOfLine && offset === vl.length))
			) {
				return i;
			}
		}
		return visualLines.length - 1;
	}

	private findCurrentVisualLine(
		visualLines: Array<{
			logicalLine: number;
			startCol: number;
			length: number;
		}>,
	): number {
		return this.findVisualLineAt(
			visualLines,
			this.state.cursorLine,
			this.state.cursorCol,
		);
	}

	private moveCursor(deltaLine: number, deltaCol: number): void {
		this.lastAction = null;
		const visualLines = this.buildVisualLineMap(this.lastWidth);
		const currentVisualLine = this.findCurrentVisualLine(visualLines);

		if (deltaLine !== 0) {
			const targetVisualLine = currentVisualLine + deltaLine;

			if (targetVisualLine >= 0 && targetVisualLine < visualLines.length) {
				this.moveToVisualLine(
					visualLines,
					currentVisualLine,
					targetVisualLine,
				);
			}
		}

		if (deltaCol !== 0) {
			const currentLine = this.state.lines[this.state.cursorLine] || "";

			if (deltaCol > 0) {
				if (this.state.cursorCol < currentLine.length) {
					const afterCursor = currentLine.slice(this.state.cursorCol);
					const graphemes = [...this.segment(afterCursor, "grapheme")];
					const firstGrapheme = graphemes[0];
					this.setCursorCol(
						this.state.cursorCol +
							(firstGrapheme ? firstGrapheme.segment.length : 1),
					);
				} else if (this.state.cursorLine < this.state.lines.length - 1) {
					this.state.cursorLine++;
					this.setCursorCol(0);
				} else {
					const currentVL = visualLines[currentVisualLine];
					if (currentVL) {
						this.preferredVisualCol =
							this.state.cursorCol - currentVL.startCol;
					}
				}
			} else {
				if (this.state.cursorCol > 0) {
					const beforeCursor = currentLine.slice(0, this.state.cursorCol);
					const graphemes = [...this.segment(beforeCursor, "grapheme")];
					const lastGrapheme = graphemes[graphemes.length - 1];
					this.setCursorCol(
						this.state.cursorCol -
							(lastGrapheme ? lastGrapheme.segment.length : 1),
					);
				} else if (this.state.cursorLine > 0) {
					this.state.cursorLine--;
					const prevLine = this.state.lines[this.state.cursorLine] || "";
					this.setCursorCol(prevLine.length);
				}
			}
		}

		if (this.autocompleteState) {
			this.updateAutocomplete();
		}
	}

	private pageScroll(direction: -1 | 1): void {
		this.lastAction = null;
		const terminalRows = this.tui.terminal.rows;
		const pageSize = visibleLineCount(terminalRows);

		const visualLines = this.buildVisualLineMap(this.lastWidth);
		const currentVisualLine = this.findCurrentVisualLine(visualLines);
		const targetVisualLine = Math.max(
			0,
			Math.min(
				visualLines.length - 1,
				currentVisualLine + direction * pageSize,
			),
		);

		this.moveToVisualLine(visualLines, currentVisualLine, targetVisualLine);
	}

	private moveWordBackwards(): void {
		this.lastAction = null;
		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol === 0) {
			if (this.state.cursorLine > 0) {
				this.state.cursorLine--;
				const prevLine = this.state.lines[this.state.cursorLine] || "";
				this.setCursorCol(prevLine.length);
			}
			return;
		}

		this.setCursorCol(
			findWordBackward(currentLine, this.state.cursorCol, {
				segment: (text) => this.segment(text, "word"),
				isAtomicSegment: isPasteMarker,
			}),
		);
	}

	private yank(): void {
		if (this.killRing.length === 0) return;

		this.pushUndoSnapshot();

		const text = this.killRing.peek()!;
		this.insertYankedText(text);

		this.lastAction = "yank";
	}

	private yankPop(): void {
		if (this.lastAction !== "yank" || this.killRing.length <= 1) return;

		this.pushUndoSnapshot();

		this.deleteYankedText();

		this.killRing.rotate();

		const text = this.killRing.peek()!;
		this.insertYankedText(text);

		this.lastAction = "yank";
	}

	private insertYankedText(text: string): void {
		this.exitHistoryBrowsing();
		const lines = text.split("\n");

		if (lines.length === 1) {
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const before = currentLine.slice(0, this.state.cursorCol);
			const after = currentLine.slice(this.state.cursorCol);
			this.state.lines[this.state.cursorLine] = before + text + after;
			this.setCursorCol(this.state.cursorCol + text.length);
		} else {
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const before = currentLine.slice(0, this.state.cursorCol);
			const after = currentLine.slice(this.state.cursorCol);

			this.state.lines[this.state.cursorLine] = before + (lines[0] || "");

			for (let i = 1; i < lines.length - 1; i++) {
				this.state.lines.splice(
					this.state.cursorLine + i,
					0,
					lines[i] || "",
				);
			}

			const lastLineIndex = this.state.cursorLine + lines.length - 1;
			this.state.lines.splice(
				lastLineIndex,
				0,
				(lines[lines.length - 1] || "") + after,
			);

			this.state.cursorLine = lastLineIndex;
			this.setCursorCol((lines[lines.length - 1] || "").length);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	private deleteYankedText(): void {
		const yankedText = this.killRing.peek();
		if (!yankedText) return;

		const yankLines = yankedText.split("\n");

		if (yankLines.length === 1) {
			const currentLine = this.state.lines[this.state.cursorLine] || "";
			const deleteLen = yankedText.length;
			const before = currentLine.slice(0, this.state.cursorCol - deleteLen);
			const after = currentLine.slice(this.state.cursorCol);
			this.state.lines[this.state.cursorLine] = before + after;
			this.setCursorCol(this.state.cursorCol - deleteLen);
		} else {
			const startLine = this.state.cursorLine - (yankLines.length - 1);
			const startCol =
				(this.state.lines[startLine] || "").length -
				(yankLines[0] || "").length;

			const afterCursor = (
				this.state.lines[this.state.cursorLine] || ""
			).slice(this.state.cursorCol);

			const beforeYank = (this.state.lines[startLine] || "").slice(
				0,
				startCol,
			);

			this.state.lines.splice(
				startLine,
				yankLines.length,
				beforeYank + afterCursor,
			);

			this.state.cursorLine = startLine;
			this.setCursorCol(startCol);
		}

		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	private pushUndoSnapshot(): void {
		this.undoStack.push({
			state: this.state,
			pastes: this.pastes,
			pasteCounter: this.pasteCounter,
		});
	}

	private undo(): void {
		this.cancelAutocomplete();
		this.exitHistoryBrowsing();
		const snapshot = this.undoStack.pop();
		if (!snapshot) return;
		Object.assign(this.state, snapshot.state);
		this.pastes = snapshot.pastes;
		this.pasteCounter = snapshot.pasteCounter;
		this.lastAction = null;
		this.preferredVisualCol = null;
		this.snappedFromCursorCol = null;
		this.snappedVisualCol = null;
		if (this.onChange) {
			this.onChange(this.getText());
		}
	}

	private jumpToChar(char: string, direction: "forward" | "backward"): void {
		this.lastAction = null;
		const isForward = direction === "forward";
		const lines = this.state.lines;

		const end = isForward ? lines.length : -1;
		const step = isForward ? 1 : -1;

		for (
			let lineIdx = this.state.cursorLine;
			lineIdx !== end;
			lineIdx += step
		) {
			const line = lines[lineIdx] || "";
			const isCurrentLine = lineIdx === this.state.cursorLine;

			const searchFrom = isCurrentLine
				? isForward
					? this.state.cursorCol + 1
					: this.state.cursorCol - 1
				: undefined;

			const idx = isForward
				? line.indexOf(char, searchFrom)
				: line.lastIndexOf(char, searchFrom);

			if (idx !== -1) {
				this.state.cursorLine = lineIdx;
				this.setCursorCol(idx);
				return;
			}
		}
	}

	private moveWordForwards(): void {
		this.lastAction = null;
		const currentLine = this.state.lines[this.state.cursorLine] || "";

		if (this.state.cursorCol >= currentLine.length) {
			if (this.state.cursorLine < this.state.lines.length - 1) {
				this.state.cursorLine++;
				this.setCursorCol(0);
			}
			return;
		}

		this.setCursorCol(
			findWordForward(currentLine, this.state.cursorCol, {
				segment: (text) => this.segment(text, "word"),
				isAtomicSegment: isPasteMarker,
			}),
		);
	}

	private isSlashMenuAllowed(): boolean {
		return this.state.cursorLine === 0;
	}

	private isAtStartOfMessage(): boolean {
		if (!this.isSlashMenuAllowed()) return false;
		const currentLine = this.state.lines[this.state.cursorLine] || "";
		const beforeCursor = currentLine.slice(0, this.state.cursorCol);
		return beforeCursor.trim() === "" || beforeCursor.trim() === "/";
	}

	// autocomplete refresh
	private refreshAutocompleteAfterEdit(): void {
		if (this.autocompleteState) {
			this.updateAutocomplete();
			return;
		}

		const currentLine = this.state.lines[this.state.cursorLine] || "";
		const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
		if (this.isInSlashCommandContext(textBeforeCursor)) {
			this.tryTriggerAutocomplete();
		} else if (this.autocompleteTriggerPattern.test(textBeforeCursor)) {
			this.tryTriggerAutocomplete();
		}
	}

	private isInSlashCommandContext(textBeforeCursor: string): boolean {
		return (
			this.isSlashMenuAllowed() &&
			textBeforeCursor.trimStart().startsWith("/")
		);
	}

	private createAutocompleteList(
		prefix: string,
		items: Array<{ value: string; label: string; description?: string }>,
	): SelectList {
		const layout = prefix.startsWith("/")
			? SLASH_COMMAND_SELECT_LIST_LAYOUT
			: undefined;
		const list = new SelectList(
			items,
			this.autocompleteMaxVisible,
			this.theme.selectList,
			layout,
		);
		list.onSelect = (selected) => {
			if (!this.autocompleteProvider) return;
			const applied = this.applyCompletionItem(
				selected,
				this.autocompletePrefix,
			);
			this.cancelAutocomplete();
			if (applied) this.onChange?.(this.getText());
		};
		return list;
	}

	private applyCompletionItem(
		item: AutocompleteItem,
		prefix: string,
	): boolean {
		let result: ReturnType<AutocompleteProvider["applyCompletion"]>;
		try {
			if (!this.autocompleteProvider) return false;
			result = this.autocompleteProvider.applyCompletion(
				this.state.lines,
				this.state.cursorLine,
				this.state.cursorCol,
				item,
				prefix,
			);
		} catch {
			// best effort
			return false;
		}
		this.pushUndoSnapshot();
		this.lastAction = null;
		this.state.lines = result.lines;
		this.state.cursorLine = result.cursorLine;
		this.setCursorCol(result.cursorCol);
		return true;
	}

	// ----------------------------------------------------------------------------
	// AUTOCOMPLETE
	// ----------------------------------------------------------------------------

	private tryTriggerAutocomplete(explicitTab: boolean = false): void {
		this.requestAutocomplete({ force: false, explicitTab });
	}

	private handleTabCompletion(): void {
		if (!this.autocompleteProvider) return;

		const currentLine = this.state.lines[this.state.cursorLine] || "";
		const beforeCursor = currentLine.slice(0, this.state.cursorCol);

		if (
			this.isInSlashCommandContext(beforeCursor) &&
			!beforeCursor.trimStart().includes(" ")
		) {
			this.handleSlashCommandCompletion();
		} else {
			this.forceFileAutocomplete(true);
		}
	}

	private handleSlashCommandCompletion(): void {
		this.requestAutocomplete({ force: false, explicitTab: true });
	}

	private forceFileAutocomplete(explicitTab: boolean = false): void {
		this.requestAutocomplete({ force: true, explicitTab });
	}

	private requestAutocomplete(options: {
		force: boolean;
		explicitTab: boolean;
	}): void {
		if (!this.autocompleteProvider) return;

		if (options.force) {
			const shouldTrigger =
				!this.autocompleteProvider.shouldTriggerFileCompletion ||
				this.autocompleteProvider.shouldTriggerFileCompletion(
					this.state.lines,
					this.state.cursorLine,
					this.state.cursorCol,
				);
			if (!shouldTrigger) {
				return;
			}
		}

		this.cancelAutocompleteRequest();
		const startToken = ++this.autocompleteStartToken;

		const debounceMs = this.getAutocompleteDebounceMs(options);
		if (debounceMs > 0) {
			this.autocompleteDebounceTimer = setTimeout(() => {
				this.autocompleteDebounceTimer = undefined;
				void this.startAutocompleteRequest(startToken, options);
			}, debounceMs);
			return;
		}

		void this.startAutocompleteRequest(startToken, options);
	}

	private async startAutocompleteRequest(
		startToken: number,
		options: { force: boolean; explicitTab: boolean },
	): Promise<void> {
		const previousTask = this.autocompleteRequestTask;
		this.autocompleteRequestTask = (async () => {
			await waitForAutocompleteChain(
				previousTask,
				AUTOCOMPLETE_CHAIN_TIMEOUT_MS,
			);
			if (
				startToken !== this.autocompleteStartToken ||
				!this.autocompleteProvider
			) {
				return;
			}

			const controller = new AbortController();
			this.autocompleteAbort = controller;
			const requestId = ++this.autocompleteRequestId;
			const snapshotText = this.getText();
			const snapshotLine = this.state.cursorLine;
			const snapshotCol = this.state.cursorCol;

			try {
				await this.runAutocompleteRequest(
					requestId,
					controller,
					snapshotText,
					snapshotLine,
					snapshotCol,
					options,
				);
			} catch {
				// best effort
				if (requestId === this.autocompleteRequestId) {
					this.cancelAutocomplete();
					this.tui.requestRender();
				}
			}
		})();
		await this.autocompleteRequestTask;
	}

	private setAutocompleteTriggerCharacters(triggerCharacters: string[]): void {
		const next = buildTriggerCharacters(triggerCharacters);
		this.autocompleteTriggerCharacters = next;
		this.autocompleteTriggerPattern = buildTriggerPattern(next);
		this.autocompleteDebouncePattern = buildDebouncePattern(next);
	}

	private getAutocompleteDebounceMs(options: {
		force: boolean;
		explicitTab: boolean;
	}): number {
		const currentLine = this.state.lines[this.state.cursorLine] || "";
		const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
		return resolveDebounceMs(
			this.autocompleteDebouncePattern,
			options,
			textBeforeCursor,
		);
	}

	private async runAutocompleteRequest(
		requestId: number,
		controller: AbortController,
		snapshotText: string,
		snapshotLine: number,
		snapshotCol: number,
		options: { force: boolean; explicitTab: boolean },
	): Promise<void> {
		if (!this.autocompleteProvider) return;

		const suggestions = await this.autocompleteProvider.getSuggestions(
			this.state.lines,
			this.state.cursorLine,
			this.state.cursorCol,
			{ signal: controller.signal, force: options.force },
		);

		if (
			!this.isAutocompleteRequestCurrent(
				requestId,
				controller,
				snapshotText,
				snapshotLine,
				snapshotCol,
			)
		) {
			return;
		}

		this.autocompleteAbort = undefined;

		if (
			!suggestions ||
			!Array.isArray(suggestions.items) ||
			suggestions.items.length === 0
		) {
			this.cancelAutocomplete();
			this.tui.requestRender();
			return;
		}

		if (
			options.force &&
			options.explicitTab &&
			suggestions.items.length === 1
		) {
			if (
				this.applyCompletionItem(suggestions.items[0]!, suggestions.prefix)
			) {
				if (this.onChange) this.onChange(this.getText());
			}
			this.tui.requestRender();
			return;
		}

		this.applyAutocompleteSuggestions(
			suggestions,
			options.force ? "force" : "regular",
		);
		this.tui.requestRender();
	}

	private isAutocompleteRequestCurrent(
		requestId: number,
		controller: AbortController,
		snapshotText: string,
		snapshotLine: number,
		snapshotCol: number,
	): boolean {
		return (
			!controller.signal.aborted &&
			requestId === this.autocompleteRequestId &&
			this.getText() === snapshotText &&
			this.state.cursorLine === snapshotLine &&
			this.state.cursorCol === snapshotCol
		);
	}

	private applyAutocompleteSuggestions(
		suggestions: AutocompleteSuggestions,
		state: "regular" | "force",
	): void {
		this.autocompletePrefix = suggestions.prefix;
		this.autocompleteList = this.createAutocompleteList(
			suggestions.prefix,
			suggestions.items,
		);

		const bestMatchIndex = findBestMatchIndex(
			suggestions.items,
			suggestions.prefix,
		);
		if (bestMatchIndex >= 0) {
			this.autocompleteList.setSelectedIndex(bestMatchIndex);
		}

		this.autocompleteState = state;
	}

	private cancelAutocompleteRequest(): void {
		this.autocompleteStartToken += 1;
		if (this.autocompleteDebounceTimer) {
			clearTimeout(this.autocompleteDebounceTimer);
			this.autocompleteDebounceTimer = undefined;
		}
		this.autocompleteAbort?.abort();
		this.autocompleteAbort = undefined;
	}

	private clearAutocompleteUi(): void {
		this.autocompleteState = null;
		this.autocompleteList = undefined;
		this.autocompletePrefix = "";
	}

	private cancelAutocomplete(): void {
		this.cancelAutocompleteRequest();
		this.clearAutocompleteUi();
	}

	public isShowingAutocomplete(): boolean {
		return this.autocompleteState !== null;
	}

	private updateAutocomplete(): void {
		if (!this.autocompleteState || !this.autocompleteProvider) return;
		this.requestAutocomplete({
			force: this.autocompleteState === "force",
			explicitTab: false,
		});
	}
}
