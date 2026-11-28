// KILL RING -------------------------------------------------------------------

import assert from "node:assert";
import { describe, it } from "node:test";
import { KillRing } from "../src/kill-ring.ts";

describe("KillRing", () => {
	it("ignores empty pushes", () => {
		const ring = new KillRing();

		ring.push("", { prepend: false });
		assert.strictEqual(ring.length, 0);
		assert.strictEqual(ring.peek(), undefined);
	});

	it("stores separate entries without accumulation", () => {
		const ring = new KillRing();

		ring.push("one", { prepend: false });
		ring.push("two", { prepend: true, accumulate: false });

		assert.strictEqual(ring.length, 2);
		assert.strictEqual(ring.peek(), "two");
	});

	it("accumulates backward and forward deletions", () => {
		const ring = new KillRing();
		ring.push("world", { prepend: false });

		ring.push("hello ", { prepend: true, accumulate: true });
		assert.strictEqual(ring.peek(), "hello world");

		ring.push("!", { prepend: false, accumulate: true });
		assert.strictEqual(ring.peek(), "hello world!");
		assert.strictEqual(ring.length, 1);
	});

	it("starts accumulation from an empty ring", () => {
		const ring = new KillRing();
		ring.push("first", { prepend: true, accumulate: true });

		assert.strictEqual(ring.length, 1);
		assert.strictEqual(ring.peek(), "first");
	});

	it("rotates entries and leaves short rings unchanged", () => {
		const ring = new KillRing();
		ring.rotate();
		assert.strictEqual(ring.length, 0);

		ring.push("one", { prepend: false });
		ring.rotate();
		assert.strictEqual(ring.peek(), "one");

		ring.push("two", { prepend: false });
		ring.push("three", { prepend: false });
		ring.rotate();
		assert.strictEqual(ring.peek(), "two");
		ring.rotate();
		assert.strictEqual(ring.peek(), "one");
	});
});
