// USER MESSAGE ----------------------------------------------------------------

import {
	type Component,
	Container,
	getKeybindings,
	Spacer,
	Text,
	truncateToWidth,
} from "@huranth/gama-tui";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";

// CONSTANTS -------------------------------------------------------------------

const MAX_VISIBLE = 10;

const EMPTY_CANCEL_DELAY_MS = 100;

// TYPES -----------------------------------------------------------------------

interface UserMessageItem {
	id: string;
	text: string;
	timestamp?: string;
}

// CLASSES ---------------------------------------------------------------------

class UserMessageList implements Component {
	private messages: UserMessageItem[] = [];
	private selectedIndex = 0;
	public onSelect?: (entryId: string) => void;
	public onCancel?: () => void;

	constructor(messages: UserMessageItem[], initialSelectedId?: string) {
		this.messages = messages;
		const initialIndex = initialSelectedId
			? messages.findIndex((message) => message.id === initialSelectedId)
			: -1;
		this.selectedIndex =
			initialIndex >= 0 ? initialIndex : Math.max(0, messages.length - 1);
	}

	// helpers --------------------------------------------------------------------

	invalidate(): void {}

	render(width: number): string[] {
		const lines: string[] = [];

		if (this.messages.length === 0) {
			lines.push(theme.fg("muted", "  No user messages found"));
			return lines;
		}

		const halfVisible = Math.floor(MAX_VISIBLE / 2);
		const centered = this.selectedIndex - halfVisible;
		const lastStart = this.messages.length - MAX_VISIBLE;

		const startIndex = Math.max(0, Math.min(centered, lastStart));
		const endIndex = Math.min(startIndex + MAX_VISIBLE, this.messages.length);

		for (let i = startIndex; i < endIndex; i++) {
			const message = this.messages[i];
			const isSelected = i === this.selectedIndex;

			const normalizedMessage = message.text.replace(/\n/g, " ").trim();

			const cursor = isSelected ? theme.fg("accent", "> ") : "  ";
			const maxMsgWidth = width - 2;
			const truncatedMsg = truncateToWidth(normalizedMessage, maxMsgWidth);
			const messageLine =
				cursor + (isSelected ? theme.bold(truncatedMsg) : truncatedMsg);

			lines.push(messageLine);

			const position = i + 1;
			const metadata = `  Message ${position} of ${this.messages.length}`;
			const metadataLine = theme.fg("muted", metadata);
			lines.push(metadataLine);
			lines.push("");
		}

		if (startIndex > 0 || endIndex < this.messages.length) {
			const scrollInfo = theme.fg(
				"muted",
				`  (${this.selectedIndex + 1}/${this.messages.length})`,
			);
			lines.push(scrollInfo);
		}

		return lines;
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();
		if (kb.matches(keyData, "tui.select.up")) {
			this.selectedIndex =
				this.selectedIndex === 0
					? this.messages.length - 1
					: this.selectedIndex - 1;
		} else if (kb.matches(keyData, "tui.select.down")) {
			this.selectedIndex =
				this.selectedIndex === this.messages.length - 1
					? 0
					: this.selectedIndex + 1;
		} else if (kb.matches(keyData, "tui.select.confirm")) {
			const selected = this.messages[this.selectedIndex];
			if (selected && this.onSelect) {
				this.onSelect(selected.id);
			}
		} else if (kb.matches(keyData, "tui.select.cancel")) {
			if (this.onCancel) {
				this.onCancel();
			}
		}
	}
}

// SELECTOR --------------------------------------------------------------------

export class UserMessageSelectorComponent extends Container {
	private messageList: UserMessageList;

	constructor(
		messages: UserMessageItem[],
		onSelect: (entryId: string) => void,
		onCancel: () => void,
		initialSelectedId?: string,
	) {
		super();

		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.bold("Fork from Message"), 1, 0));
		this.addChild(
			new Text(theme.fg("muted", "Copies path into new session"), 1, 0),
		);
		this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder());
		this.addChild(new Spacer(1));

		this.messageList = new UserMessageList(messages, initialSelectedId);
		this.messageList.onSelect = onSelect;
		this.messageList.onCancel = onCancel;

		this.addChild(this.messageList);

		this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder());

		if (messages.length === 0) {
			setTimeout(() => onCancel(), EMPTY_CANCEL_DELAY_MS);
		}
	}

	getMessageList(): UserMessageList {
		return this.messageList;
	}
}
