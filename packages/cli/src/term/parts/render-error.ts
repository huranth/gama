// RENDER ERROR ----------------------------------------------------------------

import { Box, Text } from "@huranth/gama-tui";
import { errorMessage } from "../../utils/errors.ts";
import { theme } from "../theme/theme.ts";

// error box

export function rendererErrorBox(label: string, error: unknown): Box {
	const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
	box.addChild(
		new Text(
			theme.fg(
				"error",
				`[${label}] renderer failed: ${errorMessage(error)}`,
			),
			0,
			0,
		),
	);

	return box;
}
