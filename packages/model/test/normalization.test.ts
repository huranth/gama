// NORMALIZATION ---------------------------------------------------------------

import { describe, expect, it } from "vitest";
import type { Message } from "../src/types.ts";
import { normalizeToolCallId } from "../src/utils/tool-call-id.ts";
import {
	buildCopilotDynamicHeaders,
	hasCopilotVisionInput,
	inferCopilotInitiator,
} from "../src/wire/github-copilot-headers.ts";

// user

function user(content: Message["content"]): Message {
	return { role: "user", content, timestamp: 0 } as Message;
}

describe("normalizeToolCallId", () => {
	it("replaces unsafe characters and preserves safe ones", () => {
		expect(normalizeToolCallId("call.abc/123:xyz")).toBe("call_abc_123_xyz");
		expect(normalizeToolCallId("toolCall_123-test")).toBe(
			"toolCall_123-test",
		);
	});

	it("caps the identifier at 64 characters", () => {
		expect(normalizeToolCallId("a".repeat(100))).toHaveLength(64);
	});
});

describe("Copilot headers", () => {
	it("marks a trailing non-user message as an agent request", () => {
		expect(inferCopilotInitiator([])).toBe("user");
		expect(inferCopilotInitiator([user("hello")])).toBe("user");
		expect(
			inferCopilotInitiator([
				user("hello"),
				{
					role: "assistant",
					content: "working",
					timestamp: 0,
				} as unknown as Message,
			]),
		).toBe("agent");
	});

	it("detects images in user and tool-result content only", () => {
		const image = {
			type: "image",
			data: "AAAA",
			mimeType: "image/png",
		} as const;
		expect(hasCopilotVisionInput([user([image])])).toBe(true);
		expect(
			hasCopilotVisionInput([
				{
					role: "toolResult",
					content: [image],
					timestamp: 0,
				} as unknown as Message,
			]),
		).toBe(true);
		expect(
			hasCopilotVisionInput([
				{
					role: "assistant",
					content: [image],
					timestamp: 0,
				} as unknown as Message,
			]),
		).toBe(false);
		expect(hasCopilotVisionInput([user("plain text")])).toBe(false);
	});

	it("builds initiator, intent, and optional vision headers", () => {
		expect(
			buildCopilotDynamicHeaders({
				messages: [user("hi")],
				hasImages: false,
			}),
		).toEqual({
			"X-Initiator": "user",
			"Openai-Intent": "conversation-edits",
		});
		expect(
			buildCopilotDynamicHeaders({
				messages: [user("hi")],
				hasImages: true,
			}),
		).toEqual({
			"X-Initiator": "user",
			"Openai-Intent": "conversation-edits",
			"Copilot-Vision-Request": "true",
		});
	});
});
