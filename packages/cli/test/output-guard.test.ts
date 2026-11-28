// OUTPUT GUARD ----------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	isStdoutTakenOver,
	restoreStdout,
	takeOverStdout,
	waitForRawStdoutBackpressure,
	writeRawStdout,
} from "../src/core/output-guard.ts";

const stdoutChunks: string[] = [];
const stderrChunks: string[] = [];

// callback

function callbackOf(
	encodingOrCallback?: unknown,
	callback?: unknown,
): ((error?: Error | null) => void) | undefined {
	if (typeof encodingOrCallback === "function") {
		return encodingOrCallback as (error?: Error | null) => void;
	}
	return typeof callback === "function"
		? (callback as (error?: Error | null) => void)
		: undefined;
}

beforeEach(() => {
	stdoutChunks.length = 0;
	stderrChunks.length = 0;
	vi.spyOn(process.stdout, "write").mockImplementation(((
		chunk: unknown,
		encodingOrCallback?: unknown,
		callback?: unknown,
	) => {
		stdoutChunks.push(String(chunk));
		callbackOf(encodingOrCallback, callback)?.();
		return true;
	}) as typeof process.stdout.write);
	vi.spyOn(process.stderr, "write").mockImplementation(((
		chunk: unknown,
		encodingOrCallback?: unknown,
		callback?: unknown,
	) => {
		stderrChunks.push(String(chunk));
		callbackOf(encodingOrCallback, callback)?.();
		return true;
	}) as typeof process.stderr.write);
});

afterEach(() => {
	restoreStdout();
	vi.restoreAllMocks();
});

describe("stdout guard", () => {
	it("routes normal stdout to stderr while taken over", () => {
		expect(isStdoutTakenOver()).toBe(false);
		takeOverStdout();
		expect(isStdoutTakenOver()).toBe(true);

		process.stdout.write("hello\n");

		expect(stdoutChunks).toEqual([]);
		expect(stderrChunks).toEqual(["hello\n"]);
	});

	it("restores normal stdout and is idempotent", () => {
		takeOverStdout();
		takeOverStdout();
		restoreStdout();
		restoreStdout();

		expect(isStdoutTakenOver()).toBe(false);
		process.stdout.write("after\n");
		expect(stdoutChunks).toEqual(["after\n"]);
	});

	it("writes raw output to stdout even during takeover", async () => {
		takeOverStdout();
		writeRawStdout("raw\n");
		await waitForRawStdoutBackpressure();

		expect(stdoutChunks).toEqual(["raw\n"]);
		expect(stderrChunks).toEqual([]);
	});

	it("ignores empty raw writes", async () => {
		writeRawStdout("");
		await waitForRawStdoutBackpressure();

		expect(stdoutChunks).toEqual([]);
	});

	it("retries raw writes after backpressure", async () => {
		const busy = Object.assign(new Error("busy"), { code: "EAGAIN" });
		vi.useFakeTimers();
		try {
			(
				process.stdout.write as unknown as {
					mockImplementationOnce: (
						fn: (
							chunk: unknown,
							encodingOrCallback?: unknown,
							callback?: unknown,
						) => boolean,
					) => void;
				}
			).mockImplementationOnce((_chunk, encodingOrCallback, callback) => {
				callbackOf(encodingOrCallback, callback)?.(busy);
				return true;
			});
			writeRawStdout("retry\n");
			await vi.advanceTimersByTimeAsync(10);
			await waitForRawStdoutBackpressure();

			expect(stdoutChunks).toEqual(["retry\n"]);
		} finally {
			vi.useRealTimers();
		}
	});
});
