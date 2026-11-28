// CHIP ------------------------------------------------------------------------

import { ANSI_RESET, type ThemeBg, theme } from "../theme/theme.ts";

// chip

export function chip(
	content: string,
	background: ThemeBg = "userMessageBg",
): string {
	const bgAnsi = theme.getBgAnsi(background);
	const reset = `${ANSI_RESET}${bgAnsi}`;

	return theme.bg(background, ` ${content.split(ANSI_RESET).join(reset)} `);
}
