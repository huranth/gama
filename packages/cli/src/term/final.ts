// FINAL -----------------------------------------------------------------------

import type { AssistantMessage } from "@huranth/gama-ai/compat";
import {
	assistantFinalText,
	messageHasToolCalls,
	textPhase,
} from "./parts/assistant-message.ts";

// answer text

export function commitAnswerText(message: AssistantMessage): string {
	if (messageHasToolCalls(message)) return assistantFinalText(message, false);
	return assistantFinalText(message, true);
}

// unsettled draft

export function stripUnsettledDraft(
	message: AssistantMessage,
): AssistantMessage {
	const content = message.content.filter((block) => {
		if (block.type !== "text") return true;

		return textPhase(block.textSignature) === "done";
	});
	if (content.length === message.content.length) return message;

	return { ...message, content };
}

// answer preview

export function finalAnswerPreview(
	message: AssistantMessage,
	text: string,
): AssistantMessage {
	return {
		...message,
		content: [{ type: "text", text }],
		textPhaseAware: false,
	};
}
