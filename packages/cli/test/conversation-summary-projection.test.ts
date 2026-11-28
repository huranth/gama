// CONVERSATION SUMMARY --------------------------------------------------------

import type { AgentMessage } from "@huranth/gama-agent-core";
import { describe, expect, it } from "vitest";
import type { CompactionEntry, SessionEntry } from "../src/core/sessions.ts";
import {
	buildSessionProjection,
	getLatestCompactionEntry,
} from "../src/core/sessions.ts";

const timestamp = "2026-01-01T00:00:00.000Z";

// user

function user(
	id: string,
	text: string,
	parentId: string | null = null,
): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp,
		message: {
			role: "user",
			content: [{ type: "text", text }],
			timestamp: Date.parse(timestamp),
		} satisfies AgentMessage,
	};
}

// assistant

function assistant(id: string, text: string, parentId: string): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp,
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			timestamp: Date.parse(timestamp),
			api: "unknown",
			provider: "test",
			model: "test",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					total: 0,
				},
			},
			stopReason: "stop",
		} satisfies AgentMessage,
	};
}

// compaction

function compaction(
	id: string,
	parentId: string,
	anchorEntryId: string,
	firstKeptEntryId: string,
	pending: boolean,
): CompactionEntry {
	return {
		type: "compaction",
		id,
		parentId,
		timestamp,
		summary: "summary",
		firstKeptEntryId,
		anchorEntryId,
		tokensBefore: 50_000,
		pending,
	};
}

describe("conversation summary projection", () => {
	it("keeps a pending summary out of context", () => {
		const entries = [
			user("u1", "hello"),
			assistant("a1", "hi", "u1"),
			compaction("c1", "a1", "a1", "a1", true),
		];
		const projection = buildSessionProjection(entries, "c1");
		expect(projection.messages.map((message) => message.role)).toEqual([
			"user",
			"assistant",
		]);
		expect(
			projection.messages.some(
				(message) => message.role === "compactionSummary",
			),
		).toBe(false);
	});

	it("applies an active summary and keeps entries from the cut", () => {
		const entries = [
			user("u1", "hello"),
			assistant("a1", "hi", "u1"),
			compaction("c1", "a1", "a1", "u1", true),
			compaction("c2", "c1", "a1", "u1", false),
		];
		const projection = buildSessionProjection(entries, "c2");
		expect(projection.messages[0]?.role).toBe("compactionSummary");
		expect(projection.messages.map((message) => message.role)).toEqual([
			"compactionSummary",
			"user",
			"assistant",
		]);
	});

	it("ignores pending entries when finding the latest compaction", () => {
		const entries = [
			compaction("c1", "u1", "u1", "u1", false),
			compaction("c2", "c1", "u1", "u1", true),
		];
		expect(getLatestCompactionEntry(entries)?.id).toBe("c1");
	});
});
