// JSONL STORAGE STREAMING -----------------------------------------------------

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@huranth/gama-bus";
import { BACKGROUND_CONTEXT } from "@huranth/gama-bus/context";
import { afterEach, describe, expect, it } from "vitest";
import { JsonlStorage } from "../src/backends/jsonl/index.ts";
import type { FileSystem } from "../src/system/index.ts";
import { NodeExecutionEnv } from "../src/system/node.ts";
import { ROOT_CONVERSATION_ID } from "../src/types.ts";

const context = BACKGROUND_CONTEXT;
const directories = new Set<string>();
const storages = new Set<JsonlStorage>();

afterEach(async () => {
	for (const storage of storages) await storage.close(context);
	storages.clear();
	for (const directory of directories) {
		await rm(directory, { recursive: true, force: true });
	}
	directories.clear();
});

async function tempDirectory(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "gama-jsonl-stream-"));
	directories.add(directory);
	return directory;
}

async function open(directory: string, fs: FileSystem): Promise<JsonlStorage> {
	const storage = await JsonlStorage.open(directory, fs, context);
	storages.add(storage);
	return storage;
}

// recording fs

function recordingFs(
	base: NodeExecutionEnv,
	record: (method: string) => void,
): FileSystem {
	return new Proxy(base, {
		get(target, property) {
			if (property === "flushFile") {
				return (path: string, flushContext: Context) => {
					record("flushFile");
					return target.flushFile(path, flushContext);
				};
			}
			if (property === "readBinaryFileRange") {
				return (
					path: string,
					offset: number,
					length: number,
					readContext: Context,
				) => {
					record("readBinaryFileRange");
					return target.readBinaryFileRange(
						path,
						offset,
						length,
						readContext,
					);
				};
			}
			if (property === "readBinaryFile") {
				return () => {
					throw new Error("readBinaryFile should not be called");
				};
			}

			const value = Reflect.get(target, property);
			return typeof value === "function" ? value.bind(target) : value;
		},
	}) as FileSystem;
}

describe("JsonlStorage durability", () => {
	it("flushes commits by default", async () => {
		const directory = await tempDirectory();
		const calls: string[] = [];
		const fs = recordingFs(
			new NodeExecutionEnv({ cwd: directory }),
			(method) => calls.push(method),
		);

		const storage = await open(directory, fs);
		await storage.commit(
			[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }],
			context,
		);

		expect(calls).toContain("flushFile");
	});

	it("reads recovery data in ranges instead of loading the whole file", async () => {
		const directory = await tempDirectory();
		const first = await open(
			directory,
			new NodeExecutionEnv({ cwd: directory }),
		);
		await first.commit(
			[{ type: "conversation", value: { id: ROOT_CONVERSATION_ID } }],
			context,
		);
		await first.close(context);
		storages.delete(first);

		const calls: string[] = [];
		const fs = recordingFs(
			new NodeExecutionEnv({ cwd: directory }),
			(method) => calls.push(method),
		);

		await open(directory, fs);

		expect(calls).toContain("readBinaryFileRange");
	});
});
