// UNDO STACK ------------------------------------------------------------------

export const MAX_UNDO_DEPTH = 200;

// undo stack

export class UndoStack<S> {
	private stack: S[] = [];
	private readonly clone: (state: S) => S;

	constructor(clone: (state: S) => S = structuredClone) {
		this.clone = clone;
	}

	push(state: S): void {
		this.stack.push(this.clone(state));

		if (this.stack.length > MAX_UNDO_DEPTH) {
			this.stack.shift();
		}
	}

	pop(): S | undefined {
		return this.stack.pop();
	}

	clear(): void {
		this.stack.length = 0;
	}

	get length(): number {
		return this.stack.length;
	}
}
