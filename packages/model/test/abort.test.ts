// ABORT -----------------------------------------------------------------------

import { getEventListeners } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { operationSignal, raceWithAbortSignal } from "../src/utils/abort.ts";

describe("operationSignal", () => {
	it("returns the supplied signal or a fresh un-aborted signal", () => {
		const supplied = new AbortController().signal;
		expect(operationSignal(supplied)).toBe(supplied);

		const generated = operationSignal();
		expect(generated).toBeInstanceOf(AbortSignal);
		expect(generated.aborted).toBe(false);
	});
});

describe("raceWithAbortSignal", () => {
	it("resolves with the operation and removes its abort listener", async () => {
		const controller = new AbortController();
		const operation = Promise.resolve(42);

		await expect(
			raceWithAbortSignal(operation, controller.signal),
		).resolves.toBe(42);
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
	});

	it("rejects with the operation error and removes its abort listener", async () => {
		const controller = new AbortController();
		const failure = new Error("operation failed");
		const operation = Promise.reject(failure);

		await expect(
			raceWithAbortSignal(operation, controller.signal),
		).rejects.toBe(failure);
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
	});

	it("rejects with the abort reason while the operation is pending", async () => {
		const controller = new AbortController();
		const reason = new Error("cancelled");
		const operation = new Promise<number>(() => {});
		const raced = raceWithAbortSignal(operation, controller.signal);

		controller.abort(reason);

		await expect(raced).rejects.toBe(reason);
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
	});

	it("rejects immediately when the signal is already aborted", async () => {
		const reason = new Error("already cancelled");
		const operation = vi.fn(async () => 1);

		await expect(
			raceWithAbortSignal(operation(), AbortSignal.abort(reason)),
		).rejects.toBe(reason);
		expect(operation).toHaveBeenCalledOnce();
	});

	it("ignores an operation that settles after the abort", async () => {
		const controller = new AbortController();
		let resolveOperation: ((value: number) => void) | undefined;
		const operation = new Promise<number>((resolve) => {
			resolveOperation = resolve;
		});
		const raced = raceWithAbortSignal(operation, controller.signal);
		controller.abort(new Error("cancelled"));

		await expect(raced).rejects.toThrow("cancelled");
		resolveOperation?.(1);
		await expect(operation).resolves.toBe(1);
	});
});
