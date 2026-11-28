// ENV NODE --------------------------------------------------------------------

import type * as Fs from "node:fs";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@huranth/gama-bus/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOrThrow } from "../src/system/index.ts";
import { NodeExecutionEnv } from "../src/system/node.ts";

const SPILL_WRITE_DELAY_MS = 600;
const spill = vi.hoisted(() => ({ rejectedWrites: 0 }));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof Fs>();
	return {
		...actual,
		createWriteStream: (
			path: Fs.PathLike,
			options?: Parameters<typeof Fs.createWriteStream>[1],
		) => {
			const stream = actual.createWriteStream(
				path,
				typeof options === "object"
					? { ...options, highWaterMark: 1 }
					: { highWaterMark: 1 },
			);
			const writeChunk = stream._write.bind(stream);
			stream._write = (chunk, encoding, callback) => {
				setTimeout(
					() => writeChunk(chunk, encoding, callback),
					SPILL_WRITE_DELAY_MS,
				);
			};
			const writeChunks = stream._writev?.bind(stream);
			if (writeChunks !== undefined) {
				stream._writev = (chunks, callback) => {
					setTimeout(
						() => writeChunks(chunks, callback),
						SPILL_WRITE_DELAY_MS,
					);
				};
			}
			const write = stream.write.bind(stream);
			stream.write = ((...args: Parameters<Fs.WriteStream["write"]>) => {
				const accepted = Reflect.apply(write, stream, args) as boolean;
				if (!accepted) spill.rejectedWrites++;
				return accepted;
			}) as Fs.WriteStream["write"];
			return stream;
		},
	};
});

const tempDirs: string[] = [];

afterEach(() => {
	spill.rejectedWrites = 0;
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("NodeExecutionEnv spill backpressure", () => {
	it("keeps the spill stream open past the exit grace period while a write " +
		"is pending", async () => {
		const root = join(
			tmpdir(),
			`gama-durable-env-spill-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		);
		mkdirSync(root, { recursive: true });
		tempDirs.push(root);
		const env = new NodeExecutionEnv({ cwd: root });
		const script =
			"process.stdout.write('a'.repeat(20));" +
			"setTimeout(() => process.stdout.write('b'.repeat(1000)), 200)";
		const command = `${JSON.stringify(process.execPath)} -e "${script}"`;

		let output = "";
		const result = getOrThrow(
			await env.exec(
				command,
				{
					spill: { afterBytes: 10, afterLines: 10 },
					onOutput: (text) => {
						output += text;
					},
				},
				BACKGROUND_CONTEXT,
			),
		);

		expect(spill.rejectedWrites).toBeGreaterThan(0);
		expect(output).toHaveLength(1020);
		expect(result.spillPath).toBeDefined();
		tempDirs.push(join(result.spillPath!, ".."));
		expect(
			getOrThrow(
				await env.readTextFile(result.spillPath!, BACKGROUND_CONTEXT),
			),
		).toBe(`${"a".repeat(20)}${"b".repeat(1000)}`);
	}, 10_000);
});
