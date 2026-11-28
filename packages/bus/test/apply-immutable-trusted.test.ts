// APPLY IMMUTABLE TRUSTED -----------------------------------------------------

import { describe, expect, it } from "vitest";
import { applyImmutableTrusted } from "../src/patch/apply-immutable-trusted.ts";
import type { JsonValue, Op } from "../src/patch/index.ts";

describe("applyImmutableTrusted", () => {
	it("applies object and string operations without mutating the input or payload", () => {
		const payload = { nested: { value: 1 }, stable: true };
		const base = {
			text: "abcdef",
			object: { keep: true, remove: "yes" },
			payload: null as typeof payload | null,
		};
		const result = applyImmutableTrusted(base, [
			["a", ["text"], "!"],
			["t", ["text"], 2],
			["s", ["payload"], payload],
			["s", ["payload", "nested", "value"], 2],
			["d", ["object", "remove"]],
		]);

		expect(result).toEqual({
			text: "cdef!",
			object: { keep: true },
			payload: { nested: { value: 2 }, stable: true },
		});
		expect(base).toEqual({
			text: "abcdef",
			object: { keep: true, remove: "yes" },
			payload: null,
		});
		expect(payload).toEqual({ nested: { value: 1 }, stable: true });
		expect(result.object).not.toBe(base.object);
		expect(result.payload).not.toBe(payload);
	});

	it("copies a replacement payload before later nested edits", () => {
		const replacement = { nested: { value: 1 }, rows: [1, 2, 3] };
		const result = applyImmutableTrusted<typeof replacement | undefined>(
			undefined,
			[
				["r", replacement],
				["s", ["nested", "value"], 2],
				["p", ["rows"], 1, 1, [9]],
			],
		);

		expect(result).toEqual({ nested: { value: 2 }, rows: [1, 9, 3] });
		expect(replacement).toEqual({ nested: { value: 1 }, rows: [1, 2, 3] });
	});

	it("handles array insert, delete, and permutation operations", () => {
		const base = { items: [1, 2, 3] };
		const inserted = applyImmutableTrusted(base, [
			["p", ["items"], 1, 1, [9, 10]],
		]);
		expect(inserted.items).toEqual([1, 9, 10, 3]);

		const permuted = applyImmutableTrusted(inserted, [
			["m", ["items"], [2, 0, 1, 3]],
		]);
		expect(permuted.items).toEqual([10, 1, 9, 3]);

		const deleted = applyImmutableTrusted(permuted, [["d", ["items", 1]]]);
		expect(deleted.items).toEqual([10, 9, 3]);
		expect(base.items).toEqual([1, 2, 3]);
	});

	it("clamps splice bounds and preserves array ownership", () => {
		const base = { items: [1, 2, 3] };
		const result = applyImmutableTrusted(base, [
			["p", ["items"], 99, 99, [4, 5]],
			["p", ["items"], -5, 1, []],
		]);

		expect(result.items).toEqual([2, 3, 4, 5]);
		expect(base.items).toEqual([1, 2, 3]);
	});

	it("rejects selected operations whose targets are not containers", () => {
		expect(() =>
			applyImmutableTrusted(1 as unknown as JsonValue, [["s", ["x"], 1]]),
		).toThrow("Trusted operation root is not a container");
		expect(() =>
			applyImmutableTrusted({ value: 1 }, [["s", ["value", "nested"], 1]]),
		).toThrow("Trusted operation path is not a container");
		expect(() =>
			applyImmutableTrusted({ value: {} }, [["p", ["value"], 0, 0, []]]),
		).toThrow("Trusted array operation target is not an array");
	});

	it("rejects invalid array deletes, appends, truncates, and permutations", () => {
		expect(() =>
			applyImmutableTrusted({ items: [1, 2] }, [
				["m", ["items"], [0]] as unknown as Op,
			]),
		).toThrow("Trusted permutation length mismatch");
		expect(() =>
			applyImmutableTrusted({ items: [1, 2] }, [
				["d", ["items", "0"]] as unknown as Op,
			]),
		).toThrow("Trusted array deletion key is not numeric");
		expect(() =>
			applyImmutableTrusted({ value: 1 }, [["a", ["value"], "x"]]),
		).toThrow("Trusted append target is not a string");
		expect(() =>
			applyImmutableTrusted({ value: 1 }, [["t", ["value"], 1]]),
		).toThrow("Trusted truncate target is not a string");
	});

	it("does not retain private copy state across calls", () => {
		const payload = { nested: { value: 1 } };
		const operations: Op[] = [
			["s", ["payload"], payload],
			["s", ["payload", "nested", "value"], 2],
		];
		const first = applyImmutableTrusted(
			{ payload: null as typeof payload | null },
			operations,
		);
		const second = applyImmutableTrusted(
			{ payload: null as typeof payload | null },
			operations,
		);

		expect(first).toEqual(second);
		expect(first.payload).not.toBe(second.payload);
		expect(payload.nested.value).toBe(1);
	});
});
