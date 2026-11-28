// RESOURCES -------------------------------------------------------------------

import { describe, expect, it, vi } from "vitest";
import { closeSessionResources, onSessionClose } from "../src/resources.ts";

describe("session resources", () => {
	it("runs hooks with the session id and removes unsubscribed hooks", () => {
		const hook = vi.fn();
		const remove = onSessionClose(hook);

		closeSessionResources("session-a");
		expect(hook).toHaveBeenCalledWith("session-a");

		remove();
		closeSessionResources("session-b");
		expect(hook).toHaveBeenCalledTimes(1);
	});

	it("runs every hook and aggregates cleanup failures", () => {
		const firstFailure = new Error("first cleanup failed");
		const secondFailure = new Error("second cleanup failed");
		const first = vi.fn(() => {
			throw firstFailure;
		});
		const second = vi.fn();
		const third = vi.fn(() => {
			throw secondFailure;
		});
		const removeFirst = onSessionClose(first);
		const removeSecond = onSessionClose(second);
		const removeThird = onSessionClose(third);

		try {
			expect(() => closeSessionResources()).toThrow(AggregateError);
			expect(first).toHaveBeenCalledOnce();
			expect(second).toHaveBeenCalledOnce();
			expect(third).toHaveBeenCalledOnce();
		} finally {
			removeFirst();
			removeSecond();
			removeThird();
		}
	});
});
