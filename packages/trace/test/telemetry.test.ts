// TELEMETRY -------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import {
	InMemoryTelemetryContext,
	NOOP_TELEMETRY_CONTEXT,
	type SpanAttributes,
	type SpanOptions,
	type SpanStatus,
	type TelemetrySpan,
} from "../src/index.ts";
import { unreadable } from "../src/probe/index.ts";

describe("NOOP_TELEMETRY_CONTEXT", () => {
	it("admits callbacks synchronously and reuses one inert span", async () => {
		let admitted = false;
		let firstSpan: TelemetrySpan | undefined;
		const result = NOOP_TELEMETRY_CONTEXT.startSpan(
			{ name: "first" },
			async (span) => {
				admitted = true;
				firstSpan = span;
				const child = await span.startSpan(
					{ name: "child" },
					(childSpan) => childSpan,
				);
				expect(child).toBe(span);
				return 42;
			},
		);

		expect(admitted).toBe(true);
		expect(await result).toBe(42);
		expect(Object.isFrozen(firstSpan)).toBe(true);
	});

	it("preserves synchronous and asynchronous rejection values", async () => {
		const syncError = { kind: "sync" };
		const sync = NOOP_TELEMETRY_CONTEXT.startSpan({ name: "sync" }, () => {
			throw syncError;
		});
		await expect(sync).rejects.toBe(syncError);

		const asyncError = { kind: "async" };
		const asyncResult = NOOP_TELEMETRY_CONTEXT.startSpan(
			{ name: "async" },
			async () => {
				throw asyncError;
			},
		);
		await expect(asyncResult).rejects.toBe(asyncError);
	});

	it("does not inspect or retain telemetry payloads", async () => {
		const options = unreadable<SpanOptions>({
			name: "operation",
			attributes: { secret: "prompt content" },
		});
		await NOOP_TELEMETRY_CONTEXT.startSpan(options, (span) => {
			const attributes = unreadable<SpanAttributes>({ secret: "content" });
			const status = unreadable<SpanStatus>({ status: "ok" });
			expect(() => span.addEvent("event", attributes)).not.toThrow();
			expect(() => span.setAttributes(attributes)).not.toThrow();
			expect(() => span.setStatus(status)).not.toThrow();
		});
	});
});

describe("InMemoryTelemetryContext", () => {
	it("drops the oldest span when maxSpans is reached", async () => {
		const context = new InMemoryTelemetryContext({ maxSpans: 2 });
		for (const name of ["one", "two", "three"]) {
			await context.startSpan({ name }, () => {});
		}

		expect(context.getSpans().map((span) => span.name)).toEqual([
			"two",
			"three",
		]);
	});

	it("drops the oldest event when maxEvents is reached", async () => {
		const context = new InMemoryTelemetryContext({ maxEvents: 2 });
		await context.startSpan({ name: "span" }, (span) => {
			span.addEvent("one");
			span.addEvent("two");
			span.addEvent("three");
		});

		const [span] = context.getSpans();
		expect(span?.events.map((event) => event.name)).toEqual(["two", "three"]);
	});
});
