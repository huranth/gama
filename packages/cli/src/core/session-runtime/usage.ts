// USAGE -----------------------------------------------------------------------

import type { AgentMessage } from "@huranth/gama-agent-core";
import type { CacheRetention, Model, ModelCost } from "@huranth/gama-ai";
import type { AssistantMessage } from "@huranth/gama-ai/compat";
import { assessCacheHealth, type CacheHealth } from "../cache/index.ts";
import type { SessionEntry } from "../sessions.ts";

export { estimateMessagesTokens } from "../comp/tokens.ts";

// CONSTANTS -------------------------------------------------------------------

export const FREE_COST = { input: 0, cacheRead: 0, cacheWrite: 0 };

// TYPES -----------------------------------------------------------------------

export type CacheCost = Pick<ModelCost, "input" | "cacheRead" | "cacheWrite">;

// health context

export interface CacheHealthContext {
	cost: CacheCost | undefined;
	retention: CacheRetention | undefined;
	resolveModel(provider: string, modelId: string): Model<any> | undefined;
}

// usage context

export interface PromptSummaryUsageContext {
	isStreaming: boolean;
	isCompacting: boolean;
	waitForIdle(): Promise<void>;
	appendUsage(response: AssistantMessage): void;
}

// HELPERS ---------------------------------------------------------------------

export function getLastAssistantText(
	messages: readonly AgentMessage[],
): string | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role !== "assistant") continue;
		const assistant = message as AssistantMessage;
		if (assistant.stopReason === "aborted" && assistant.content.length === 0)
			continue;
		let text = "";
		for (const content of assistant.content) {
			if (content.type === "text") text += content.text;
		}
		if (text.trim()) return text.trim();
	}
	return undefined;
}

// assistant messages

export function collectAssistantMessages(
	entries: readonly SessionEntry[],
): AssistantMessage[] {
	const messages: AssistantMessage[] = [];
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message.role !== "assistant")
			continue;
		messages.push(entry.message);
	}
	return messages;
}

// CACHE -----------------------------------------------------------------------

export function buildCacheHealth(
	entries: readonly SessionEntry[],
	context: CacheHealthContext,
): CacheHealth {
	const messages = collectAssistantMessages(entries);
	const fallbackCost = context.cost ?? FREE_COST;
	const latest = messages.at(-1);

	if (!latest) {
		return assessCacheHealth({
			usages: [],
			cost: fallbackCost,
			retention: context.retention,
		});
	}

	const provider = latest.provider;
	const modelId = latest.responseModel ?? latest.model;
	const usages = messages
		.filter((message) => message.provider === provider)
		.filter((message) => (message.responseModel ?? message.model) === modelId)
		.map((message) => message.usage);
	const model = context.resolveModel(provider, modelId);

	return assessCacheHealth({
		usages,
		cost: model?.cost ?? fallbackCost,
		retention: context.retention,
	});
}

// USAGE -----------------------------------------------------------------------

export function recordPromptSummaryUsage(
	context: PromptSummaryUsageContext,
	response: AssistantMessage,
): void {
	const record = () => {
		try {
			context.appendUsage(response);
		} catch {
			// best effort
		}
	};

	if (context.isStreaming || context.isCompacting) {
		void context
			.waitForIdle()
			.then(record)
			.catch(() => {
				// best effort
			});
		return;
	}

	record();
}
