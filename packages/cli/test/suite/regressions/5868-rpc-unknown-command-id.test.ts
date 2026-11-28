// 5868 RPC --------------------------------------------------------------------

import { afterEach, describe, expect, test, vi } from "vitest";
import { runRpcMode } from "../../../src/rpc/server.ts";
import {
	createRuntimeHost,
	parseOutputLines,
	restoreListeners,
	takeListenerSnapshot,
} from "../../rpc-helpers.ts";
import { createHarness } from "../harness.ts";

// CONSTANTS -------------------------------------------------------------------

const rpcIo = vi.hoisted(() => ({
	outputLines: [] as string[],
	lineHandler: undefined as ((line: string) => void) | undefined,
}));

vi.mock("../../../src/core/output-guard.js", () => ({
	flushRawStdout: vi.fn(async () => {}),
	takeOverStdout: vi.fn(),
	waitForRawStdoutBackpressure: vi.fn(async () => {}),
	writeRawStdout: (line: string) => {
		rpcIo.outputLines.push(line);
	},
}));

vi.mock("../../../src/term/theme/theme.js", () => ({ theme: {} }));

vi.mock("../../../src/rpc/jsonl.js", () => ({
	attachJsonlLineReader: vi.fn(
		(_stream: NodeJS.ReadableStream, onLine: (line: string) => void) => {
			rpcIo.lineHandler = onLine;
			return () => {
				rpcIo.lineHandler = undefined;
			};
		},
	),
	serializeJsonLine: (value: unknown) => `${JSON.stringify(value)}\n`,
}));

// runtime host

describe("RPC unknown command responses (#5868)", () => {
	afterEach(() => {
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
	});

	test("preserves the request id on unknown command errors", async () => {
		const listenerSnapshot = takeListenerSnapshot();
		const harness = await createHarness();

		try {
			void runRpcMode(createRuntimeHost(harness));
			await vi.waitFor(() => expect(rpcIo.lineHandler).toBeDefined());

			rpcIo.lineHandler?.(JSON.stringify({ id: "test", type: "foobar" }));

			await vi.waitFor(() => {
				expect(parseOutputLines(rpcIo.outputLines)).toContainEqual({
					id: "test",
					type: "response",
					command: "foobar",
					success: false,
					error: "Unknown command: foobar",
				});
			});
		} finally {
			harness.cleanup();
			restoreListeners(listenerSnapshot);
		}
	});
});
