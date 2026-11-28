// PROMPT HASH -----------------------------------------------------------------

import { createHash } from "node:crypto";
import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	createEmptyAssistantMessage,
	createReplyStream,
	type Model,
	type ReplyStream,
	type Tool,
} from "@huranth/gama-ai";
import { errorMessage as toErrorMessage } from "../../utils/errors.ts";
import type { SessionEntry } from "../sessions.ts";
import { hasReportedUsage } from "./rate.ts";

// TYPES -----------------------------------------------------------------------

export interface PromptCacheFingerprint {
	full: string;
	prefix: string | undefined;
	messageCount: number;
}

// prompt cache

export interface PriorPromptCache {
	hash: string;
	messageCount: number;
}

// message like

export type MessageLike = { role: string };

// STATE -----------------------------------------------------------------------

const VOLATILE_FIELDS = new Set([
	"timestamp",
	"usage",
	"cost",
	"diagnostics",
	"inputTokensDetails",
]);

// HASHING ---------------------------------------------------------------------

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

// hash parts

function hashParts(parts: readonly string[]): string {
	return sha256(parts.join("\n"));
}

// STREAMING -------------------------------------------------------------------

export function withPromptCacheStamping(
	source: ReplyStream,
	fingerprint: PromptCacheFingerprint,
	model: Model<Api>,
): ReplyStream {
	const target = createReplyStream();
	let partial: AssistantMessage | undefined;

	const forward = async (): Promise<void> => {
		try {
			for await (const event of source) {
				if ("partial" in event) partial = event.partial;
				target.push(stampEvent(event, fingerprint));
			}
		} catch (error) {
			void source.result().catch(() => {
				// consumed
			});
			endWithError(
				target,
				failureMessage(error, partial, model, fingerprint),
			);
			return;
		}

		await source.result().then(
			(message) => endStream(target, message),
			(error) =>
				endWithError(
					target,
					failureMessage(error, partial, model, fingerprint),
				),
		);
	};

	void forward().catch((error) => {
		endWithError(target, failureMessage(error, partial, model, fingerprint));
	});

	return target;
}

// end stream

function endStream(target: ReplyStream, message?: AssistantMessage): void {
	target.end(message);

	void target.result().catch(() => {
		// consumed
	});
}

// end error

function endWithError(target: ReplyStream, message: AssistantMessage): void {
	target.push({ type: "error", reason: "error", error: message });
	endStream(target, message);
}

// failure message

function failureMessage(
	error: unknown,
	partial: AssistantMessage | undefined,
	model: Model<Api>,
	fingerprint: PromptCacheFingerprint,
): AssistantMessage {
	const reason = toErrorMessage(error);
	const base: AssistantMessage = partial ?? {
		...createEmptyAssistantMessage(model),
		stopReason: "error",
	};

	return stampMessage(
		{ ...base, stopReason: "error", errorMessage: reason },
		fingerprint,
	);
}

// STAMPING --------------------------------------------------------------------

function stampEvent(
	event: AssistantMessageEvent,
	fingerprint: PromptCacheFingerprint,
): AssistantMessageEvent {
	if (event.type === "done" || event.type === "error") {
		stampMessage(
			event.type === "done" ? event.message : event.error,
			fingerprint,
		);
	}

	return event;
}

// stamp message

function stampMessage(
	message: AssistantMessage,
	fingerprint: PromptCacheFingerprint,
): AssistantMessage {
	message.promptHash = fingerprint.full;
	message.promptPrefixHash = fingerprint.prefix;
	message.promptMessages = fingerprint.messageCount;

	return message;
}

// SERIALIZATION ---------------------------------------------------------------

function serializeMessage(message: MessageLike): string {
	switch (message.role) {
		case "system":
		case "user": {
			return `${message.role}|${serializeText(message)}`;
		}
		case "assistant": {
			const assistant = message as { thinkingLevel?: string | undefined };
			if (assistant.thinkingLevel)
				return `assistant|${assistant.thinkingLevel}|${serializeText(message)}`;
			return `assistant|${serializeText(message)}`;
		}
		case "toolResult": {
			const toolResult = message as {
				toolCallId?: string;
				toolName?: string;
				isError?: boolean;
			};
			const toolCallId = toolResult.toolCallId ?? "";
			const toolName = toolResult.toolName ?? "";
			const isError = String(toolResult.isError === true);
			const text = serializeText(message);
			return `toolResult|${toolCallId}|${toolName}|${isError}|${text}`;
		}
		default: {
			return `${message.role}|${canonical(message)}`;
		}
	}
}

// canonical

function canonical(value: unknown): string {
	if (value === null || typeof value !== "object") {
		return typeof value === "string"
			? `s:${value}`
			: (JSON.stringify(value) ?? "u");
	}
	if (Array.isArray(value)) {
		return `[${value.map(canonical).join("|")}]`;
	}

	const entries = Object.entries(value as Record<string, unknown>).filter(
		([key, stored]) => !VOLATILE_FIELDS.has(key) && stored !== undefined,
	);

	entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

	const parts = entries.map(([key, stored]) => `${key}:${canonical(stored)}`);
	return `{${parts.join(",")}}`;
}

// FINGERPRINTS ----------------------------------------------------------------

export function fingerprintPrompt(input: {
	systemPrompt?: string;
	tools?: readonly Tool[];
	messages: readonly MessageLike[];
	prior?: PriorPromptCache;
}): PromptCacheFingerprint {
	const head: string[] = [];

	if (input.systemPrompt) head.push(`systemPrompt|${input.systemPrompt}`);
	if (input.tools && input.tools.length > 0)
		head.push(`tools|${canonical(input.tools)}`);

	const serialized = [...head, ...input.messages.map(serializeMessage)];
	const messageCount = input.messages.length;

	let prefix: string | undefined;
	if (input.prior && input.prior.messageCount <= messageCount) {
		prefix = hashParts(
			serialized.slice(0, head.length + input.prior.messageCount),
		);
	}

	return { full: hashParts(serialized), prefix, messageCount };
}

// READER ----------------------------------------------------------------------

export function priorPromptCacheOf(
	entries: readonly SessionEntry[],
): PriorPromptCache | undefined {
	for (const entry of reverse(entries)) {
		if (entry.type !== "message" || entry.message.role !== "assistant")
			continue;

		const message = entry.message as AssistantMessage;

		if (
			message.promptHash !== undefined &&
			message.promptMessages !== undefined
		) {
			return {
				hash: message.promptHash,
				messageCount: message.promptMessages,
			};
		}
		if (hasReportedUsage(message.usage)) return undefined;
	}

	return undefined;
}

function* reverse(entries: readonly SessionEntry[]): Iterable<SessionEntry> {
	for (let index = entries.length - 1; index >= 0; index--) {
		yield entries[index];
	}
}

// serialize text

function serializeText(message: MessageLike): string {
	const { content } = message as { content?: unknown };
	if (typeof content === "string") return `t:${content}`;
	if (!Array.isArray(content)) return `j:${canonical(content)}`;

	const parts = content
		.map((part): string => {
			if (typeof part === "string") return `t:${part}`;
			const item = part as { type?: string };
			if (item.type === "text") {
				return `t:${(part as { text?: string }).text ?? ""}`;
			}
			if (item.type === "image") {
				const image = part as { mimeType?: string; data?: string };
				return `i:${image.mimeType ?? ""}:${image.data ?? ""}`;
			}
			if (item.type === "thinking") {
				return `h:${(part as { thinking?: string }).thinking ?? ""}`;
			}
			if (item.type === "toolCall") {
				const call = part as {
					id?: string;
					name?: string;
					arguments?: unknown;
				};
				return `c:${call.id ?? ""}:${call.name ?? ""}:${canonical(call.arguments)}`;
			}
			return `p:${canonical(part)}`;
		})
		.join("|");

	return parts;
}
