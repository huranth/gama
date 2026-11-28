// CUSTOM ENTRY ----------------------------------------------------------------

import type { Component } from "@huranth/gama-tui";
import { Container, Spacer } from "@huranth/gama-tui";
import type { EntryRenderer } from "../../core/ext/types.ts";
import type { CustomEntry } from "../../core/sessions.ts";
import { theme } from "../theme/theme.ts";
import { rendererErrorBox } from "./render-error.ts";

// entry component

export class CustomEntryComponent extends Container {
	private entry: CustomEntry<unknown>;
	private renderer: EntryRenderer;
	private customComponent?: Component;
	private _expanded = false;

	constructor(entry: CustomEntry<unknown>, renderer: EntryRenderer) {
		super();
		this.entry = entry;
		this.renderer = renderer;
		this.rebuild();
	}

	hasContent(): boolean {
		return this.customComponent !== undefined;
	}

	setExpanded(expanded: boolean): void {
		if (this._expanded !== expanded) {
			this._expanded = expanded;
			this.rebuild();
		}
	}

	override invalidate(): void {
		super.invalidate();
		this.rebuild();
	}

	private rebuild(): void {
		this.clear();
		this.customComponent = undefined;

		let component: Component | undefined;
		try {
			component = this.renderer(
				this.entry,
				{ expanded: this._expanded },
				theme,
			);
		} catch (error) {
			component = rendererErrorBox(this.entry.customType, error);
		}

		if (!component) {
			return;
		}

		this.customComponent = component;
		this.addChild(new Spacer(1));
		this.addChild(component);
	}
}
