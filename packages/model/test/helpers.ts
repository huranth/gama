// TEST HELPERS ----------------------------------------------------------------

import { vi } from "vitest";
import type { AuthContext } from "../src/auth/types.ts";
import type {
	Api,
	AssistantMessage,
	Context,
	Model,
	TranscriptContext,
} from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

// OUTPUT ----------------------------------------------------------------------

// assistant output

export function createOutput<T extends Api>(model: Model<T>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

// CONTEXT ---------------------------------------------------------------------

// make context

export function makeContext(): TranscriptContext {
	const context: Context = {
		messages: [{ role: "user", content: "Hello", timestamp: Date.now() }],
	};

	return normalizeContext(context);
}

// AUTH ------------------------------------------------------------------------

// context

export function authContext(
	values: Record<string, string | undefined> = {},
): AuthContext {
	return {
		env: vi.fn(async (name: string) => values[name]),
		fileExists: vi.fn(async () => false),
	};
}
