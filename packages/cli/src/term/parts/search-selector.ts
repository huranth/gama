// SEARCH SELECTOR -------------------------------------------------------------

import { Container, type Focusable, Input } from "@huranth/gama-tui";

// search selector

export class SearchSelector extends Container implements Focusable {
	protected readonly searchInput = new Input();

	private _focused = false;

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.searchInput.focused = value;
	}
}
