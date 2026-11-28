// READ STREAM -----------------------------------------------------------------

import type { ReadStream } from "node:fs";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// CONSTANTS -------------------------------------------------------------------

const opened: ReadStream[] = [];

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();

	return {
		...actual,
		createReadStream: (
			...args: Parameters<typeof actual.createReadStream>
		) => {
			const stream = actual.createReadStream(...args);
			opened.push(stream);

			return stream;
		},
	};
});

const { createReadToolDefinition } = await import("../src/core/tools/read.ts");

const LINE_COUNT = 30_000;

const ABORT_AT = 3;

// after checks

function abortAfterChecks(limit: number): AbortSignal {
	let checks = 0;

	return {
		get aborted() {
			checks += 1;
			return checks >= limit;
		},
	} as unknown as AbortSignal;
}

describe("read tool streaming", () => {
	let testDir: string;

	beforeEach(() => {
		testDir = join(tmpdir(), `gama-read-stream-${Date.now()}`);
		mkdirSync(testDir, { recursive: true });
		opened.length = 0;
	});

	afterEach(() => {
		rmSync(testDir, { recursive: true, force: true });
	});

	function writeLargeFile(name: string): string {
		const file = join(testDir, name);
		const line = `${"x".repeat(200)}\n`;

		writeFileSync(file, line.repeat(LINE_COUNT));

		return file;
	}

	it("destroys the file stream after a streamed read", async () => {
		const tool = createReadToolDefinition(testDir);

		await tool.execute(
			"read-stream",
			{ path: writeLargeFile("full.txt") },
			undefined,
			undefined,
			{} as never,
		);

		expect(opened).toHaveLength(1);
		expect(opened[0]?.destroyed).toBe(true);
	});

	it("streams past the buffer threshold without truncating", async () => {
		const tool = createReadToolDefinition(testDir);

		const result = await tool.execute(
			"read-stream-bytes",
			{ path: writeLargeFile("bytes.txt") },
			undefined,
			undefined,
			{} as never,
		);
		const text =
			result.content[0]?.type === "text" ? result.content[0].text : "";

		expect(text.split("\n")).toHaveLength(LINE_COUNT);
		expect(text).not.toContain("[Showing lines");
	});

	it("stops scanning after the requested limit", async () => {
		const tool = createReadToolDefinition(testDir);

		const result = await tool.execute(
			"read-stream-limit",
			{ path: writeLargeFile("limit.txt"), limit: 5 },
			undefined,
			undefined,
			{} as never,
		);
		const text =
			result.content[0]?.type === "text" ? result.content[0].text : "";

		expect(text.split("\n")).toHaveLength(7);
		expect(text).toContain("[More lines in file. Use offset=6 to continue.]");
	});

	it(
		"reports the next offset when " + "a streamed read has more lines",
		async () => {
			const tool = createReadToolDefinition(testDir);

			const result = await tool.execute(
				"read-stream-offset",
				{ path: writeLargeFile("offset.txt"), offset: 10, limit: 5 },
				undefined,
				undefined,
				{} as never,
			);
			const text =
				result.content[0]?.type === "text" ? result.content[0].text : "";

			expect(text).toContain(
				"[More lines in file. Use offset=15 to continue.]",
			);
		},
	);

	it(
		"does not claim more lines when " + "the limit ends at the file end",
		async () => {
			const tool = createReadToolDefinition(testDir);
			const file = join(testDir, "exact.txt");

			writeFileSync(file, `${"x".repeat(1024 * 1024)}\n`.repeat(5));

			const result = await tool.execute(
				"read-stream-exact",
				{ path: file, limit: 5 },
				undefined,
				undefined,
				{} as never,
			);
			const text =
				result.content[0]?.type === "text" ? result.content[0].text : "";

			expect(text.split("\n")).toHaveLength(5);
			expect(text).not.toContain("More lines in file");
		},
	);

	it(
		"reports a single line over the " + "byte budget instead of looping",
		async () => {
			const tool = createReadToolDefinition(testDir);
			const file = join(testDir, "one-line.txt");

			writeFileSync(file, "y".repeat(9 * 1024 * 1024));

			const result = await tool.execute(
				"read-stream-one-line",
				{ path: file },
				undefined,
				undefined,
				{} as never,
			);
			const text =
				result.content[0]?.type === "text" ? result.content[0].text : "";
			const details = result.details as
				| { truncation?: { firstLineExceedsLimit?: boolean } }
				| undefined;

			expect(text).toContain("exceeds 8.0MB limit");
			expect(text).toContain("Use bash: sed -n '1p'");
			expect(text).not.toContain("Showing lines 1-0");
			expect(details?.truncation?.firstLineExceedsLimit).toBe(true);
		},
	);

	it("reads past the old line cap", async () => {
		const tool = createReadToolDefinition(testDir);
		const file = join(testDir, "lines.txt");
		const line = "abcdefghijklmnopqrs\n";

		writeFileSync(file, line.repeat(210_000));

		const result = await tool.execute(
			"read-stream-lines",
			{ path: file },
			undefined,
			undefined,
			{} as never,
		);
		const text =
			result.content[0]?.type === "text" ? result.content[0].text : "";

		expect(text.split("\n")).toHaveLength(210_000);
		expect(text).not.toContain("[Showing lines");
	});

	it("caps streamed output at the byte budget", async () => {
		const tool = createReadToolDefinition(testDir);
		const file = join(testDir, "huge.txt");
		const line = `${"x".repeat(200)}\n`;

		writeFileSync(file, line.repeat(50_000));

		const result = await tool.execute(
			"read-stream-budget",
			{ path: file },
			undefined,
			undefined,
			{} as never,
		);
		const text =
			result.content[0]?.type === "text" ? result.content[0].text : "";
		const details = result.details as
			| { truncation?: { truncated?: boolean } }
			| undefined;

		expect(text).toContain("[Showing lines");
		expect(details?.truncation?.truncated).toBe(true);
	});

	it("destroys the file stream when the read aborts", async () => {
		const tool = createReadToolDefinition(testDir);
		const signal = abortAfterChecks(ABORT_AT);

		await expect(
			tool.execute(
				"read-abort",
				{ path: writeLargeFile("abort.txt") },
				signal,
				undefined,
				{} as never,
			),
		).rejects.toThrow("Operation aborted");

		expect(opened).toHaveLength(1);
		expect(opened[0]?.destroyed).toBe(true);
	});
});
