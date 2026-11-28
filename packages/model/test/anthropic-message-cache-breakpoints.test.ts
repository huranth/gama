// ANTHROPIC MESSAGE -----------------------------------------------------------

import type {
	BetaCacheControlEphemeral as CacheControlEphemeral,
	BetaMessageParam as MessageParam,
} from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import { describe, expect, test } from "vitest";
import { applyMessageCacheBreakpoints } from "../src/wire/anthropic-messages.ts";

const cacheControl: CacheControlEphemeral = { type: "ephemeral" };

// make params

function makeParams(count: number): MessageParam[] {
	return Array.from({ length: count }, (_, i) => ({
		role: i % 2 === 0 ? "user" : "assistant",
		content: [{ type: "text", text: `m${i}` }],
	})) as MessageParam[];
}

// marked blocks

function markedBlocks(
	params: MessageParam[],
): Array<{ cache_control?: unknown }> {
	return params.flatMap((message) =>
		(message.content as Array<{ cache_control?: unknown }>).filter(
			(block) => block.cache_control !== undefined,
		),
	);
}

describe("applyMessageCacheBreakpoints", () => {
	test("marks the last two messages only", () => {
		const params = makeParams(20);
		applyMessageCacheBreakpoints(params, cacheControl);
		expect(
			(params[18].content[0] as { cache_control?: unknown }).cache_control,
		).toEqual(cacheControl);
		expect(
			(params[19].content[0] as { cache_control?: unknown }).cache_control,
		).toEqual(cacheControl);
		expect(markedBlocks(params)).toHaveLength(2);
	});

	test("marks every message when history is shorter than two", () => {
		const params = makeParams(1);
		applyMessageCacheBreakpoints(params, cacheControl);
		expect(markedBlocks(params)).toHaveLength(1);
	});

	test("does nothing without a cache control hint", () => {
		const params = makeParams(20);
		applyMessageCacheBreakpoints(params, undefined);
		expect(markedBlocks(params)).toHaveLength(0);
	});

	test("walks back past thinking blocks", () => {
		const params = makeParams(4);
		(params[3] as { content: unknown }).content = [
			{ type: "text", text: "reply" },
			{ type: "thinking", thinking: "..." },
		];
		applyMessageCacheBreakpoints(params, cacheControl);
		expect(
			(params[3].content[0] as { cache_control?: unknown }).cache_control,
		).toEqual(cacheControl);
	});

	test("keeps an existing cache_control marker untouched", () => {
		const params = makeParams(20);
		const existing: CacheControlEphemeral = { type: "ephemeral", ttl: "1h" };
		(
			params[18].content as { cache_control?: CacheControlEphemeral }[]
		)[0].cache_control = existing;
		applyMessageCacheBreakpoints(params, cacheControl);
		expect(
			(params[18].content[0] as { cache_control?: unknown }).cache_control,
		).toEqual(existing);
	});

	test("marks a tool_result tail block", () => {
		const params = makeParams(20);
		(params[19] as { content: unknown }).content = [
			{
				type: "tool_result",
				tool_use_id: "t1",
				content: "ok",
			},
		];
		applyMessageCacheBreakpoints(params, cacheControl);
		expect(
			(params[19].content[0] as { cache_control?: unknown }).cache_control,
		).toEqual(cacheControl);
	});
});
