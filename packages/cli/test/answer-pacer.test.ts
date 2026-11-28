// ANSWER PACER ----------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { createAnswerPacer } from "../src/term/answer-pacer.ts";

describe("answer pacer", () => {
	it("reveals nothing before any text arrives", () => {
		const pacer = createAnswerPacer();
		expect(pacer.revealed).toBe("");
		expect(pacer.tick()).toBe(false);
	});

	it("paces a burst instead of revealing it whole", () => {
		const pacer = createAnswerPacer();
		pacer.push("A".repeat(100));
		expect(pacer.revealed).toBe("");
		expect(pacer.tick()).toBe(true);
		expect(pacer.revealed.length).toBeGreaterThan(0);
		expect(pacer.revealed.length).toBeLessThan(100);
		const first = pacer.revealed.length;
		expect(pacer.tick()).toBe(true);
		expect(pacer.revealed.length).toBeGreaterThan(first);
		expect(pacer.revealed.length).toBeLessThan(100);
	});

	it("drains a large backlog faster than a small one", () => {
		const small = createAnswerPacer();
		small.push("A".repeat(20));
		small.tick();
		const smallFirst = small.revealed.length;

		const large = createAnswerPacer();
		large.push("A".repeat(400));
		large.tick();
		expect(large.revealed.length).toBeGreaterThan(smallFirst);
	});

	it("caps a single tick so one frame never does all the work", () => {
		const pacer = createAnswerPacer();
		pacer.push("A".repeat(10000));
		pacer.tick();
		expect(pacer.revealed.length).toBeLessThanOrEqual(48);
	});

	it("reveals a short remainder in one tick", () => {
		const pacer = createAnswerPacer();
		pacer.push("hi");
		expect(pacer.tick()).toBe(true);
		expect(pacer.revealed).toBe("hi");
		expect(pacer.tick()).toBe(false);
	});

	it("grows with the source as more text arrives", () => {
		const pacer = createAnswerPacer();
		pacer.push("Hello ");
		pacer.flush();
		pacer.push("Hello brave new world");
		expect(pacer.revealed).toBe("Hello ");
		expect(pacer.tick()).toBe(true);
		expect("Hello brave new world".startsWith(pacer.revealed)).toBe(true);
	});

	it("flush reveals everything immediately", () => {
		const pacer = createAnswerPacer();
		pacer.push("A".repeat(100));
		pacer.tick();
		expect(pacer.flush()).toBe("A".repeat(100));
		expect(pacer.revealed).toBe("A".repeat(100));
		expect(pacer.tick()).toBe(false);
	});

	it("reports done only once everything buffered is on screen", () => {
		const pacer = createAnswerPacer();
		expect(pacer.done).toBe(true);
		pacer.push("A".repeat(100));
		expect(pacer.done).toBe(false);
		expect(pacer.sourceText).toBe("A".repeat(100));
		pacer.flush();
		expect(pacer.done).toBe(true);
	});

	it("never splits a grapheme cluster across ticks", () => {
		const pacer = createAnswerPacer();
		const cluster = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
		pacer.push(`${"A".repeat(96)}${cluster} tail`);
		let guard = 0;
		while (!pacer.done && guard++ < 50) {
			pacer.tick();
			expect(pacer.revealed).not.toContain("\uFFFD");
			const shown = pacer.revealed;
			if (shown.includes("\u{1F468}")) expect(shown).toContain(cluster);
		}
		expect(pacer.revealed.endsWith(" tail")).toBe(true);
	});

	it("reset clears source and revealed text", () => {
		const pacer = createAnswerPacer();
		pacer.push("Hello world");
		pacer.tick();
		pacer.reset();
		expect(pacer.revealed).toBe("");
		expect(pacer.tick()).toBe(false);
		pacer.push("next turn");
		expect(pacer.tick()).toBe(true);
		expect(pacer.revealed.length).toBeGreaterThan(0);
	});
});
