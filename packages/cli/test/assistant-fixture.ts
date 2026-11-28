// ASSISTANT FIXTURE -----------------------------------------------------------

import { type AssistantMessage, fauxAssistantMessage } from "@huranth/gama-ai";

// faux usage

const FAUX_USAGE: AssistantMessage["usage"] = {
	input: 10,
	output: 1,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 11,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

// faux assistant

export function fauxAssistant(text: string): AssistantMessage {
	return createAssistantMessage(text, {
		api: "faux",
		provider: "faux",
		model: "faux",
		usage: FAUX_USAGE,
	});
}

// assistant message

export function createAssistantMessage(
	content: string | AssistantMessage["content"],
	options: Partial<AssistantMessage> = {},
): AssistantMessage {
	const base = fauxAssistantMessage(content);
	return {
		...base,
		api: options.api ?? "anthropic-messages",
		provider: options.provider ?? "anthropic",
		model: options.model ?? "mock",
		usage: options.usage ?? base.usage,
		...options,
	};
}
