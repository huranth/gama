// TOKENS ----------------------------------------------------------------------

import type { AgentMessage } from "@huranth/gama-agent-core";
import type { AssistantMessage, SystemMessage } from "@huranth/gama-ai/compat";

// TYPES -----------------------------------------------------------------------

export interface TokenEstimateHints {
	charsPerToken?: number;
	imageChars?: number;
	imageTokens?: number;
}

// token model

export interface TokenModel {
	tokenEstimate?: number | TokenEstimateHints;
}

// token profile

export interface TokenProfile {
	charsPerToken: number;
	imageTokens: number;
	diagnostic?: (message: string) => void;
}

// STATE -----------------------------------------------------------------------

export const DEFAULT_TOKEN_PROFILE: TokenProfile = {
	charsPerToken: 4,
	imageTokens: 1200,
};

const warnedRoles = new Set<string>();

// HELPERS ---------------------------------------------------------------------

function positive(value: unknown): number | undefined {
	if (typeof value !== "number") return undefined;
	if (!Number.isFinite(value) || value <= 0) return undefined;

	return value;
}

// hints of

function hintsOf(model: object | undefined): TokenEstimateHints | undefined {
	const value = (model as TokenModel | undefined)?.tokenEstimate;
	if (typeof value === "number") return { charsPerToken: value };
	if (typeof value !== "object" || value === null) return undefined;

	return value;
}

// token profile

export function tokenProfileOf(
	model: object | undefined,
	diagnostic?: (message: string) => void,
): TokenProfile {
	const hints = hintsOf(model);
	const charsPerToken =
		positive(hints?.charsPerToken) ?? DEFAULT_TOKEN_PROFILE.charsPerToken;
	const imageChars = positive(hints?.imageChars);
	const imageTokens =
		positive(hints?.imageTokens) ??
		(imageChars === undefined
			? DEFAULT_TOKEN_PROFILE.imageTokens
			: Math.ceil(imageChars / charsPerToken));

	return {
		charsPerToken,
		imageTokens,
		...(diagnostic ? { diagnostic } : {}),
	};
}

// messages tokens

export function estimateMessagesTokens(
	messages: AgentMessage[],
	profile: TokenProfile = tokenProfileOf(undefined),
): number {
	let tokens = 0;
	for (const message of messages) {
		tokens += estimateTokens(message, profile);
	}
	return tokens;
}

// unknown role

function warnUnknownRole(profile: TokenProfile, role: string): void {
	if (profile.diagnostic) {
		profile.diagnostic(`Unknown message role: ${role}`);
		return;
	}
	if (warnedRoles.has(role)) return;

	warnedRoles.add(role);
	console.warn(`[compaction] Unknown message role: ${role}`);
}

// json length

function safeJsonLength(value: unknown): number {
	try {
		return JSON.stringify(value)?.length ?? 0;
	} catch {
		// non json
		return String(value).length;
	}
}

// image chars

function estimateTextAndImageChars(
	content: string | Array<{ type: string; text?: string }>,
	profile: TokenProfile,
): { chars: number; imageTokens: number } {
	if (typeof content === "string")
		return { chars: content.length, imageTokens: 0 };

	let chars = 0;
	let imageTokens = 0;
	for (const block of content) {
		if (block.type === "text" && block.text) {
			chars += block.text.length;
		} else if (block.type === "image") {
			imageTokens += profile.imageTokens;
		}
	}

	return { chars, imageTokens };
}

// text tokens

function textTokens(chars: number, profile: TokenProfile): number {
	return Math.ceil(chars / profile.charsPerToken);
}

// API -------------------------------------------------------------------------

export function estimateTokens(
	message: AgentMessage,
	profile: TokenProfile = DEFAULT_TOKEN_PROFILE,
): number {
	let chars = 0;
	let imageTokens = 0;

	switch (message.role) {
		case "system": {
			const system = message as SystemMessage;
			const content = estimateTextAndImageChars(system.content, profile);
			chars = content.chars;
			imageTokens = content.imageTokens;
			if (system.sections) {
				for (const section of Object.values(system.sections)) {
					if (section) chars += section.length;
				}
			}
			if (system.toolsAdded)
				chars += JSON.stringify(system.toolsAdded).length;
			return textTokens(chars, profile) + imageTokens;
		}
		case "user": {
			const content = estimateTextAndImageChars(
				(
					message as {
						content: string | Array<{ type: string; text?: string }>;
					}
				).content,
				profile,
			);
			return textTokens(content.chars, profile) + content.imageTokens;
		}
		case "assistant": {
			const assistant = message as AssistantMessage;
			for (const block of assistant.content) {
				if (block.type === "text") {
					chars += block.text.length;
				} else if (block.type === "thinking") {
					chars += block.thinking.length;
				} else if (block.type === "toolCall") {
					chars +=
						block.name.length + JSON.stringify(block.arguments).length;
				}
			}
			return textTokens(chars, profile);
		}
		case "custom":
		case "toolResult": {
			const content = estimateTextAndImageChars(message.content, profile);
			return textTokens(content.chars, profile) + content.imageTokens;
		}
		case "bashExecution": {
			chars = message.command.length + message.output.length;
			return textTokens(chars, profile);
		}
		case "branchSummary":
		case "compactionSummary": {
			chars = message.summary.length;
			return textTokens(chars, profile);
		}
	}

	const role = (message as { role?: unknown }).role;
	const label = typeof role === "string" ? role : "unknown";
	warnUnknownRole(profile, String(label));

	return Math.max(1, textTokens(safeJsonLength(message), profile));
}
