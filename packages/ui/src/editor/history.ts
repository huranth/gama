// HISTORY ---------------------------------------------------------------------

export const MAX_HISTORY = 100;

// editor state

export interface EditorState {
	lines: string[];
	cursorLine: number;
	cursorCol: number;
}

// editor snapshot

export interface EditorSnapshot {
	state: EditorState;
	pastes: Map<number, string>;
	pasteCounter: number;
}
