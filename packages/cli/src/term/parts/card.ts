// CARD ------------------------------------------------------------------------

import {
	type Color,
	mixColors,
	padLine,
	parseColor,
	truncateToWidth,
	visibleWidth,
} from "@huranth/gama-tui";
import { ANSI_RESET, theme } from "../theme/theme.ts";

// GEOMETRY --------------------------------------------------------------------

export const CARD_MAX_WIDTH = 96;

export const CARD_PAD_X = 1;

export const HEADING_ROWS = 3;

const BLACK = parseColor("#000000");

const WHITE = parseColor("#ffffff");

const HEADING_DARKEN = { dark: 0.1, light: 0.03 };

const BODY_LIGHTEN = { dark: 0.06, light: 0.02 };

// card palette

export interface CardPalette {
	body: Color;
	heading: Color;
	ink: Color;
}

// card palette

export function toolCardPalette(): CardPalette {
	const base = theme.colors.toolPendingBg;
	const appearance = theme.appearance;

	return {
		body: mixColors(base, WHITE, BODY_LIGHTEN[appearance]),
		heading: mixColors(base, BLACK, HEADING_DARKEN[appearance]),
		ink: theme.colors.toolTitle,
	};
}

// card palette

export function messageCardPalette(): CardPalette {
	return {
		body: theme.colors.userMessageBg,
		heading: theme.colors.selectedBg,
		ink: theme.colors.userMessageText,
	};
}

// trailing spaces

export function stripTrailingSpaces(line: string): string {
	return line.replace(/ +((?:\x1b\[[0-9;]*m)*)$/, "$1");
}

// paint card

function paintCard(line: string, bg: Color): string {
	return line
		.split(ANSI_RESET)
		.map((segment) => theme.style(segment, { bg }))
		.join("");
}

// card metrics

export interface CardMetrics {
	margin: number;
	available: number;
	cardWidth: number;
}

// card metrics

export function cardMetrics(width: number): CardMetrics {
	const safeWidth = Math.max(1, width);
	const margin = Math.min(1, Math.max(0, safeWidth - 4));
	const available = Math.max(1, safeWidth - margin * 2);

	return { margin, available, cardWidth: Math.min(available, CARD_MAX_WIDTH) };
}

// card line

export function placeCardLine(
	lines: string[],
	line: string,
	width: number,
	cardWidth: number,
	margin: number,
	bg: Color,
): void {
	const clipped = truncateToWidth(stripTrailingSpaces(line), cardWidth, "");
	const padded = padLine(clipped, cardWidth);
	const right = " ".repeat(Math.max(0, width - margin - cardWidth));

	lines.push(`${" ".repeat(margin)}${paintCard(padded, bg)}${right}`);
}

// card row

export function cardRow(
	content: string,
	cardWidth: number,
	align: "left" | "right" = "left",
): string {
	const innerWidth = Math.max(0, cardWidth - CARD_PAD_X * 2);
	const clipped = truncateToWidth(
		stripTrailingSpaces(content),
		innerWidth,
		"",
	);
	const gap = Math.max(0, innerWidth - visibleWidth(clipped));
	const text = align === "right" ? `${" ".repeat(gap)}${clipped}` : clipped;

	return `${" ".repeat(CARD_PAD_X)}${padLine(text, innerWidth)}${" ".repeat(CARD_PAD_X)}`;
}
