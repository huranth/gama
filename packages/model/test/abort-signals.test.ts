// ABORT SIGNALS ---------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { combineAbortSignals } from "../src/utils/abort-signals.ts";

describe("combineAbortSignals", () => {
	it("returns no signal when every input is undefined", () => {
		const combined = combineAbortSignals([undefined, undefined]);

		expect(combined.signal).toBeUndefined();
		expect(() => combined.cleanup()).not.toThrow();
	});

	it("returns the original signal when only one input exists", () => {
		const signal = new AbortController().signal;
		const combined = combineAbortSignals([undefined, signal]);

		expect(combined.signal).toBe(signal);
		expect(() => combined.cleanup()).not.toThrow();
	});

	it("aborts with the first signal's reason and cleans up listeners", () => {
		const first = new AbortController();
		const second = new AbortController();
		const reason = new Error("first aborted");
		const combined = combineAbortSignals([first.signal, second.signal]);

		first.abort(reason);
		expect(combined.signal?.aborted).toBe(true);
		expect(combined.signal?.reason).toBe(reason);

		combined.cleanup();
		second.abort(new Error("late abort"));
		expect(combined.signal?.reason).toBe(reason);
	});

	it("propagates an already-aborted input", () => {
		const reason = new Error("already aborted");
		const combined = combineAbortSignals([
			AbortSignal.abort(reason),
			new AbortController().signal,
		]);

		expect(combined.signal?.aborted).toBe(true);
		expect(combined.signal?.reason).toBe(reason);
		combined.cleanup();
	});

	it("can be cleaned up more than once", () => {
		const first = new AbortController();
		const second = new AbortController();
		const combined = combineAbortSignals([first.signal, second.signal]);

		combined.cleanup();
		expect(() => combined.cleanup()).not.toThrow();
		expect(combined.signal?.aborted).toBe(false);
	});
});
