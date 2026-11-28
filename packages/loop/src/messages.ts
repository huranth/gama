// MESSAGES --------------------------------------------------------------------

import {
	type AssistantMessage,
	createEmptyAssistantMessage,
	type Model,
} from "@huranth/gama-ai";
import type { AgentToolResult } from "./types.ts";

// TEXTS -----------------------------------------------------------------------

export const ABORTED_TEXT = "Operation aborted";

// stopped text

export function stoppedText(aborted: boolean): string {
	return aborted ? "was aborted" : "failed";
}

// RESULTS ---------------------------------------------------------------------

// error result

export function createErrorToolResult(message: string): AgentToolResult<any> {
	return {
		content: [{ type: "text", text: message }],
		details: {},
	};
}

// failure message

export function createFailureMessage(
	model: Model<any>,
	partial: AssistantMessage | null,
	errorMessage: string,
	aborted: boolean,
): AssistantMessage {
	const base: AssistantMessage = partial ?? {
		...createEmptyAssistantMessage(model),
		stopReason: aborted ? "aborted" : "error",
	};
	return {
		...base,
		stopReason: aborted ? "aborted" : "error",
		errorMessage: aborted ? undefined : errorMessage,
	};
}
