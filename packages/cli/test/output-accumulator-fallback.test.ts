// OUTPUT ACCUMULATOR FALLBACK -------------------------------------------------

import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();

	return {
		...actual,
		createWriteStream: () => {
			const stream = new PassThrough();
			queueMicrotask(() => stream.emit("error", new Error("disk full")));
			return stream;
		},
	};
});

// accumulator

const { OutputAccumulator } = await import(
	"../src/core/tools/output-accumulator.ts"
);

describe("OutputAccumulator temp file fallback", () => {
	it("keeps only the tail in memory when the temp file fails", async () => {
		const accumulator = new OutputAccumulator({
			maxBytes: 64,
			maxLines: 1,
			tempFilePrefix: "gama-fallback-test",
		});

		accumulator.append(Buffer.from("x".repeat(64 * 1024)));
		await new Promise((resolve) => setImmediate(resolve));
		accumulator.append(Buffer.from("y".repeat(64 * 1024)));
		accumulator.finish();

		const full = await accumulator.readFullOutput(1024);

		expect(full.truncated).toBe(true);
		expect(full.content.length).toBeLessThanOrEqual(256);
		await accumulator.closeTempFile();
	});
});
