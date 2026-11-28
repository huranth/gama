// ESTIMATE --------------------------------------------------------------------

import type {
	ImageContent,
	Message,
	ModelTokenEstimate,
	TextContent,
	TranscriptContext,
	Usage,
} from "../types.ts";
import { getSystemMessageText } from "./text.ts";

// ESTIMATES -------------------------------------------------------------------

export interface ContextUsageEstimate {
	tokens: number;
	usageTokens: number;
	trailingTokens: number;
	lastUsageIndex: number | null;
}

// CONSTANTS -------------------------------------------------------------------

export const CHARS_PER_TOKEN = 4;

const ESTIMATED_IMAGE_CHARS = 4800;

// hints

function hintsOf(
	estimate?: ModelTokenEstimate | number,
): ModelTokenEstimate | undefined {
	return typeof estimate === "number" ? { charsPerToken: estimate } : estimate;
}

// API -------------------------------------------------------------------------

export function calculateContextTokens(usage: Usage): number {
	return (
		usage.totalTokens ||
		usage.input + usage.output + usage.cacheRead + usage.cacheWrite
	);
}

// text tokens

export function estimateTextTokens(
	text: string,
	estimate?: ModelTokenEstimate | number,
): number {
	const hints = hintsOf(estimate);
	return Math.ceil(text.length / (hints?.charsPerToken ?? CHARS_PER_TOKEN));
}

// content tokens

export function estimateTextAndImageContentTokens(
	content: string | Array<TextContent | ImageContent>,
	estimate?: ModelTokenEstimate | number,
): number {
	const hints = hintsOf(estimate);
	const perToken = hints?.charsPerToken ?? CHARS_PER_TOKEN;
	if (typeof content === "string") return Math.ceil(content.length / perToken);

	let chars = 0;
	let imageTokens = 0;

	for (const block of content) {
		if (block.type === "text") {
			chars += block.text.length;
			continue;
		}

		if (hints?.imageTokens !== undefined) {
			imageTokens += hints.imageTokens;
			continue;
		}

		chars += hints?.imageChars ?? ESTIMATED_IMAGE_CHARS;
	}

	return Math.ceil(chars / perToken) + imageTokens;
}

// READER ----------------------------------------------------------------------

export function estimateMessageTokens(
	message: Message,
	estimate?: ModelTokenEstimate | number,
): number {
	const hints = hintsOf(estimate);

	if (message.role === "system") {
		const textTokens = estimateTextTokens(
			getSystemMessageText(message),
			estimate,
		);
		const addedTokens = estimateToolsTokens(message.toolsAdded, estimate);
		const removedTokens = estimateToolsTokens(message.toolsRemoved, estimate);

		return textTokens + addedTokens + removedTokens;
	}

	if (message.role === "user") {
		return estimateTextAndImageContentTokens(message.content, estimate);
	}

	if (message.role === "toolResult") {
		return estimateTextAndImageContentTokens(message.content, estimate);
	}

	let chars = 0;

	for (const block of message.content) {
		if (block.type === "text") {
			chars += block.text.length;
			continue;
		}

		if (block.type === "thinking") {
			chars += block.thinking.length;
			continue;
		}

		chars += block.name.length + safeJsonStringify(block.arguments).length;
	}

	return Math.ceil(chars / (hints?.charsPerToken ?? CHARS_PER_TOKEN));
}

// context tokens

export function estimateContextTokens(
	context: TranscriptContext | readonly Message[],
	estimate?: ModelTokenEstimate | number,
): ContextUsageEstimate {
	const messages = "messages" in context ? context.messages : context;
	const usageInfo = getLastAssistantUsageInfo(messages);

	if (usageInfo) {
		const usageTokens = calculateContextTokens(usageInfo.usage);
		let trailingTokens = 0;

		for (let index = usageInfo.index + 1; index < messages.length; index++) {
			trailingTokens += estimateMessageTokens(messages[index], estimate);
		}

		return {
			tokens: usageTokens + trailingTokens,
			usageTokens,
			trailingTokens,
			lastUsageIndex: usageInfo.index,
		};
	}

	let tokens = 0;

	for (const message of messages) {
		tokens += estimateMessageTokens(message, estimate);
	}

	return {
		tokens,
		usageTokens: 0,
		trailingTokens: tokens,
		lastUsageIndex: null,
	};
}

// HINTS -----------------------------------------------------------------------

function estimateToolsTokens(
	tools: readonly unknown[] | undefined,
	estimate?: ModelTokenEstimate | number,
): number {
	if (!tools || tools.length === 0) return 0;

	return estimateTextTokens(safeJsonStringify(tools), estimate);
}

// usage info

function getLastAssistantUsageInfo(
	messages: readonly Message[],
): { usage: Usage; index: number } | undefined {
	let latestPrefixTimestamp = Number.NEGATIVE_INFINITY;
	let usageInfo: { usage: Usage; index: number } | undefined;

	for (let index = 0; index < messages.length; index++) {
		const message = messages[index];

		if (message.role === "assistant") {
			const assistant = message;
			const usageAppliesToPrefix =
				assistant.timestamp >= latestPrefixTimestamp;
			const usable =
				assistant.stopReason !== "aborted" &&
				assistant.stopReason !== "error";

			if (
				usageAppliesToPrefix &&
				usable &&
				calculateContextTokens(assistant.usage) > 0
			) {
				usageInfo = { usage: assistant.usage, index };
			}
		}

		latestPrefixTimestamp = Math.max(
			latestPrefixTimestamp,
			message.timestamp,
		);
	}

	return usageInfo;
}

// json stringify

function safeJsonStringify(value: unknown): string {
	try {
		return JSON.stringify(value) ?? "undefined";
	} catch {
		return "[unserializable]";
	}
}
