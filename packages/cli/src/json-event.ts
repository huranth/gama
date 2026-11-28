// JSON EVENT ------------------------------------------------------------------

import type { Usage } from "@huranth/gama-ai";
import type { SessionEvent } from "./core/session/session.ts";

// without partial

type WithoutPartial<T> = T extends { partial: unknown }
	? Omit<T, "partial">
	: T;

// message event

type ToJsonAssistantMessageEvent<T> = T extends {
	type: "toolcall_start";
	partial: unknown;
}
	? WithoutPartial<T> & { id: string; toolName: string }
	: WithoutPartial<T>;

// update event

type MessageUpdateEvent = Extract<SessionEvent, { type: "message_update" }>;

// update event

type JsonMessageUpdateEvent = {
	type: "message_update";
	usage: Usage;
	assistantMessageEvent: ToJsonAssistantMessageEvent<
		MessageUpdateEvent["assistantMessageEvent"]
	>;
};

// session event

export type JsonAgentSessionEvent =
	| Exclude<SessionEvent, { type: "message_update" }>
	| JsonMessageUpdateEvent;

// message event

function toJsonAssistantMessageEvent(
	event: MessageUpdateEvent["assistantMessageEvent"],
): JsonMessageUpdateEvent["assistantMessageEvent"] {
	if (event.type === "toolcall_start") {
		const toolCall = event.partial.content[event.contentIndex];
		if (toolCall?.type !== "toolCall") {
			throw new Error("Invalid tool call");
		}
		const { partial: _partial, ...deltaEvent } = event;
		return { ...deltaEvent, id: toolCall.id, toolName: toolCall.name };
	}

	if (!("partial" in event)) {
		return event;
	}

	const { partial: _partial, ...deltaEvent } = event;
	return deltaEvent;
}

// json event

export function toJsonEvent(event: MessageUpdateEvent): JsonMessageUpdateEvent;

export function toJsonEvent(event: SessionEvent): JsonAgentSessionEvent;

export function toJsonEvent(event: SessionEvent): JsonAgentSessionEvent {
	if (event.type !== "message_update") {
		return event;
	}
	if (event.message.role !== "assistant") {
		throw new Error("Invalid message update");
	}

	return {
		type: "message_update",
		usage: event.message.usage,
		assistantMessageEvent: toJsonAssistantMessageEvent(
			event.assistantMessageEvent,
		),
	};
}
