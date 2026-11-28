// STATE INTERNALS -------------------------------------------------------------

import { describe, expect, it, vi } from "vitest";
import {
	getReplicatedStateInternals,
	type ReplicatedStateInternals,
	registerReplicatedStateInternals,
} from "../src/peers/state-internals.ts";

// internals

function internals(): ReplicatedStateInternals {
	return {
		snapshot: () => ({ value: { revision: 1 }, sequence: 1 }),
		subscribe: vi.fn(() => vi.fn()),
	};
}

describe("replicated state internals", () => {
	it("registers and retrieves internals for an object", () => {
		const state = {};
		const source = internals();
		registerReplicatedStateInternals(state, source);

		expect(getReplicatedStateInternals(state)).toBe(source);
		expect(getReplicatedStateInternals({})).toBeUndefined();
	});

	it("replaces existing internals and ignores primitive values", () => {
		const state = {};
		const first = internals();
		const second = internals();
		registerReplicatedStateInternals(state, first);
		registerReplicatedStateInternals(state, second);

		expect(getReplicatedStateInternals(state)).toBe(second);
		expect(getReplicatedStateInternals(null)).toBeUndefined();
		expect(getReplicatedStateInternals("state")).toBeUndefined();
		expect(getReplicatedStateInternals(1)).toBeUndefined();
	});
});
