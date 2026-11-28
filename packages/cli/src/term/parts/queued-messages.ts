// QUEUED MESSAGES -------------------------------------------------------------

import {
	Container,
	type TuiMouseEvent,
	visibleWidth,
	wrapTextWithAnsi,
} from "@huranth/gama-tui";
import { theme } from "../theme/theme.ts";
import {
	CARD_PAD_X,
	cardMetrics,
	cardRow,
	HEADING_ROWS,
	messageCardPalette,
	placeCardLine,
} from "./card.ts";

// CONSTANTS -------------------------------------------------------------------

const BULLET = "• ";

// QUEUE -----------------------------------------------------------------------

export class QueuedMessagesComponent extends Container {
	private messages: string[] = [];
	private expanded = false;
	private readonly requestRender: () => void;
	private bodyCache?: { width: number; messages: string; lines: string[] };

	constructor(requestRender: () => void) {
		super();
		this.requestRender = requestRender;
	}

	// writer ---------------------------------------------------------------------

	setMessages(messages: string[]): void {
		const next = [...messages];
		if (next.join("\u0000") === this.messages.join("\u0000")) return;

		this.messages = next;
		this.bodyCache = undefined;
	}

	// helpers --------------------------------------------------------------------

	override invalidate(): void {
		this.bodyCache = undefined;
		super.invalidate();
	}

	private buttonLabel(): string {
		return this.expanded ? "Hide" : "Show";
	}

	private metrics(width: number): {
		margin: number;
		headingWidth: number;
		buttonWidth: number;
		messageWidth: number;
	} {
		const { margin, available, cardWidth: messageWidth } = cardMetrics(width);
		const buttonWidth = Math.min(
			available,
			visibleWidth(this.buttonLabel()) + CARD_PAD_X * 2,
		);

		return {
			margin,
			headingWidth: this.expanded ? messageWidth : buttonWidth,
			buttonWidth,
			messageWidth,
		};
	}

	private messageLines(width: number): string[] {
		const cached = this.bodyCache;
		const key = this.messages.join("\u0000");

		if (cached?.width === width && cached.messages === key)
			return cached.lines;

		const ink = messageCardPalette().ink;
		const lines = this.messages.flatMap((message) =>
			wrapTextWithAnsi(
				`${BULLET}${message.replace(/\s+/g, " ").trim()}`,
				width,
			).map((line) => theme.style(line, { fg: ink })),
		);

		this.bodyCache = { width, messages: key, lines };

		return lines;
	}

	override handleMouse(
		event: TuiMouseEvent,
	): ReturnType<Container["handleMouse"]> {
		if (event.type === "click" && event.button === "left") {
			const { margin, headingWidth } = this.metrics(event.width);

			if (
				event.y >= 0 &&
				event.y < HEADING_ROWS &&
				event.x >= margin &&
				event.x < margin + headingWidth
			) {
				this.expanded = !this.expanded;
				this.invalidate();
				this.requestRender();

				return {
					handled: true,
					target: {
						component: this,
						originX: 0,
						originY: 0,
						width: event.width,
						height: event.height,
					},
				};
			}
		}

		return super.handleMouse(event);
	}

	override render(width: number): string[] {
		const { margin, headingWidth, messageWidth } = this.metrics(width);
		const palette = messageCardPalette();
		const headingBg = palette.heading;
		const lines: string[] = [];
		const place = (
			line: string,
			cardWidth: number,
			bg: typeof palette.body,
		) => {
			placeCardLine(lines, line, width, cardWidth, margin, bg);
		};

		place(cardRow("", headingWidth), headingWidth, headingBg);
		place(
			cardRow(
				theme.style(this.buttonLabel(), { fg: palette.ink, bold: true }),
				headingWidth,
			),
			headingWidth,
			headingBg,
		);
		place(cardRow("", headingWidth), headingWidth, headingBg);

		if (this.expanded) {
			const innerWidth = Math.max(1, messageWidth - CARD_PAD_X * 2);
			const messages = this.messageLines(innerWidth);

			place("", messageWidth, palette.body);

			messages.forEach((line, index) => {
				place(cardRow(line, messageWidth), messageWidth, palette.body);
				if (index < messages.length - 1) {
					place("", messageWidth, palette.body);
				}
			});

			place("", messageWidth, palette.body);
		}

		return lines;
	}
}
