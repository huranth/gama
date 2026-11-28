// OVERFLOW --------------------------------------------------------------------

import type { AssistantMessage } from "../types.ts";

const OVERFLOW_PATTERNS = [
	/prompt (?:is )?too long/i,
	/prompt exceeds max length/i,
	/request_too_large/i,
	/input is too long for requested model/i,
	/exceeds the context window/i,
	/exceeds (?:the )?(?:model'?s )?maximum context length(?: of [\d,]+ tokens?|\s*\([\d,]+\))/i,
	/input token count.*exceeds the maximum/i,
	/maximum prompt length is \d+/i,
	/reduce the length of the messages/i,
	/maximum context length is \d+ tokens/i,
	/exceeds (?:the )?maximum allowed input length of [\d,]+ tokens?/i,
	/input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)/i,
	/exceeds the limit of \d+/i,
	/exceeds the available context size/i,
	/greater than the context length/i,
	/context window exceeds limit/i,
	/exceeded model token limit/i,
	/too large for model with \d+ maximum context length/i,
	/prompt has [\d,]+ tokens?, but the configured context size is [\d,]+ tokens?/i,
	/model_context_window_exceeded/i,
	/prompt too long; exceeded (?:max )?context length/i,
	/range of input length should be/i,
	/context[_ ]length[_ ]exceeded/i,
	/too many tokens/i,
	/token limit exceeded/i,
	/^4(?:00|13)\s*(?:status code)?\s*\(no body\)/i,
];

const FULL_CONTEXT_RATIO = 0.99;

const NON_OVERFLOW_PATTERNS = [
	/^(Throttling error|Service unavailable):/i,
	/rate limit/i,
	/too many requests/i,
];

// DETECT ----------------------------------------------------------------------

export function getOverflowPatterns(): RegExp[] {
	return [...OVERFLOW_PATTERNS];
}

// recoverable length

export function isRecoverableLength(
	message: AssistantMessage,
	desiredMaxOutput: number,
): boolean {
	return (
		message.stopReason === "length" &&
		desiredMaxOutput > 0 &&
		message.usage.output < desiredMaxOutput
	);
}

// prompt tokens

function promptTokensOf(message: AssistantMessage): number {
	return (
		message.usage.input + message.usage.cacheRead + message.usage.cacheWrite
	);
}

// context overflow

export function isContextOverflow(
	message: AssistantMessage,
	contextWindow?: number,
): boolean {
	const errorMessage = message.errorMessage;

	if (message.stopReason === "error" && errorMessage) {
		const isNonOverflow = NON_OVERFLOW_PATTERNS.some((pattern) =>
			pattern.test(errorMessage),
		);
		if (!isNonOverflow) {
			return OVERFLOW_PATTERNS.some((pattern) => pattern.test(errorMessage));
		}
	}

	if (contextWindow && message.stopReason === "stop") {
		if (promptTokensOf(message) > contextWindow) {
			return true;
		}
	}

	if (
		contextWindow &&
		message.stopReason === "length" &&
		message.usage.output === 0
	) {
		if (promptTokensOf(message) >= contextWindow * FULL_CONTEXT_RATIO) {
			return true;
		}
	}

	return false;
}
