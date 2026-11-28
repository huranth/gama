// WEB UTILS -------------------------------------------------------------------

import { getEventListeners } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { repairNumber, sleep } from "../src/core/tools/web/util.ts";

afterEach(() => {
	vi.useRealTimers();
});

describe("repairNumber", () => {
	it("accepts finite numbers and numeric strings", () => {
		expect(repairNumber(1.5)).toBe(1.5);
		expect(repairNumber(" 42 ")).toBe(42);
		expect(repairNumber("-0.5")).toBe(-0.5);
	});

	it("rejects non-finite and non-numeric values", () => {
		expect(repairNumber(Number.NaN)).toBeUndefined();
		expect(repairNumber(Number.POSITIVE_INFINITY)).toBeUndefined();
		expect(repairNumber("")).toBeUndefined();
		expect(repairNumber("   ")).toBeUndefined();
		expect(repairNumber("not a number")).toBeUndefined();
		expect(repairNumber(true)).toBeUndefined();
		expect(repairNumber(null)).toBeUndefined();
		expect(repairNumber(undefined)).toBeUndefined();
	});

	it("unwraps a single-element array recursively", () => {
		expect(repairNumber(["12"])).toBe(12);
		expect(repairNumber([[1]])).toBe(1);
		expect(repairNumber([1, 2])).toBeUndefined();
		expect(repairNumber([])).toBeUndefined();
	});
});

describe("sleep", () => {
	it("resolves after the delay and removes its abort listener", async () => {
		vi.useFakeTimers();
		const signal = new AbortController().signal;
		const pending = sleep(25, signal);

		await vi.advanceTimersByTimeAsync(25);
		await expect(pending).resolves.toBeUndefined();
		expect(getEventListeners(signal, "abort")).toHaveLength(0);
	});

	it("rejects immediately when the signal is already aborted", async () => {
		await expect(sleep(25, AbortSignal.abort())).rejects.toThrow("Cancelled");
	});

	it("rejects and clears the timer when aborted while waiting", async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const pending = sleep(25, controller.signal);

		controller.abort();
		await expect(pending).rejects.toThrow("Cancelled");
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(25);
	});
});
