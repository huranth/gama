// DELTA TRAVERSAL -------------------------------------------------------------

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { track } from "../src/patch/index.ts";

// TYPES -----------------------------------------------------------------------

type Point = { x: number; y: number; pressure: number };

// drawing

type Drawing = {
	strokes: { id: number; color: string; width: number; points: Point[] }[];
};

// mode

type Mode = "raw" | "proxy" | "delta";

// option value

function optionValue(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (value === undefined || value.startsWith("--"))
		throw new Error(`Missing value for ${name}`);
	return value;
}

// CONSTANTS -------------------------------------------------------------------

const MiB = 1024 * 1024;

// gc

async function gc(): Promise<void> {
	if (!global.gc) throw new Error("run with --expose-gc");
	for (let i = 0; i < 4; i++) {
		await setImmediate();
		global.gc();
	}
	await setImmediate();
}

// fixture

function fixture(strokes: number, points: number): Drawing {
	return {
		strokes: Array.from({ length: strokes }, (_, id) => ({
			id,
			color: id % 2 ? "#405060" : "#102030",
			width: 2,
			points: Array.from({ length: points }, (_, p) => ({
				x: p * 3 + (id % 127),
				y: p * 7 + (id % 131),
				pressure: (p % 10) / 10,
			})),
		})),
	};
}

// membrane

function membrane<T extends object>(input: T): T {
	const cache = new WeakMap<object, object>();
	const wrap = (value: object): object => {
		const existing = cache.get(value);
		if (existing) return existing;
		const proxy = new Proxy(value, {
			get(target, key, receiver) {
				const child: unknown = Reflect.get(target, key, receiver);
				return child !== null && typeof child === "object"
					? wrap(child)
					: child;
			},
		});
		cache.set(value, proxy);
		return proxy;
	};
	return wrap(input) as T;
}

// setup

function setup(mode: Mode, input: Drawing): { state: Drawing; finish(): void } {
	if (mode === "delta") {
		const tracker = track(input);
		const change = tracker.beginChange();
		return {
			state: change.state,
			finish() {
				tracker.adopt(change.prepare());
			},
		};
	}
	return { state: mode === "proxy" ? membrane(input) : input, finish() {} };
}

// prepare

function prepare(mode: Mode, strokes: number, points: number) {
	return setup(mode, fixture(strokes, points));
}

// traverse

function traverse(state: Drawing): number {
	let sum = 0;
	const strokes = state.strokes;
	for (let s = 0; s < strokes.length; s++) {
		const points = strokes[s].points;
		for (let p = 0; p < points.length; p++) {
			const point = points[p];
			sum += point.x + point.y + point.pressure;
		}
	}
	return sum;
}

// warm

function warm(mode: Mode): void {
	const t = prepare(mode, 10, 10);
	for (let i = 0; i < 10; i++) {
		traverse(t.state);
	}
	t.finish();
}

// sources

function sources() {
	return Object.fromEntries(
		[
			"../src/patch/index.ts",
			"../src/patch/tracker.ts",
			"../src/patch/draft.ts",
			"../src/patch/diff.ts",
			"../src/patch/revision-validator.ts",
			"../src/patch/apply-immutable-trusted.ts",
			"./delta-traversal.bench.ts",
		].map((path) => [
			path,
			createHash("sha256")
				.update(readFileSync(new URL(path, import.meta.url)))
				.digest("hex"),
		]),
	);
}

// measure

async function measure(
	mode: Mode,
	strokes: number,
	points: number,
	trial: number,
) {
	warm(mode);
	await gc();
	const empty = process.memoryUsage().heapUsed;
	const t = prepare(mode, strokes, points);
	await gc();
	const ready = process.memoryUsage().heapUsed;
	const start = performance.now();
	const checksum = traverse(t.state);
	const coldMs = performance.now() - start;
	const afterColdBeforeGc = process.memoryUsage().heapUsed;
	await gc();
	const afterCold = process.memoryUsage().heapUsed;
	const warmMs: number[] = [];
	for (let i = 0; i < 3; i++) {
		const begin = performance.now();
		const check = traverse(t.state);
		warmMs.push(performance.now() - begin);
		assert.equal(check, checksum);
	}
	let expected = 0;
	for (let s = 0; s < strokes; s++) {
		for (let p = 0; p < points; p++) {
			expected += p * 10 + (s % 127) + (s % 131) + (p % 10) / 10;
		}
	}
	assert.ok(
		Math.abs(expected - checksum) < Math.max(1, Math.abs(expected)) * 1e-9,
	);
	await gc();
	const retained = process.memoryUsage().heapUsed;
	assert.equal(t.state.strokes.length, strokes);
	t.finish();
	return {
		mode,
		strokes,
		points,
		trial,
		coldMs,
		warmMs,
		checksum,
		readyMiB: (ready - empty) / MiB,
		afterColdMiB: (afterCold - empty) / MiB,
		retainedMiB: (retained - empty) / MiB,
		lazyProxyMiB: (afterCold - ready) / MiB,
		sampledColdPeakMiB: (afterColdBeforeGc - empty) / MiB,
		maxRssMiB: process.resourceUsage().maxRSS / 1024,
		sourceHashes: sources(),
	};
}
if (process.argv.includes("--worker")) {
	const c = JSON.parse(process.argv.at(-1)!) as {
		mode: Mode;
		strokes: number;
		points: number;
		trial: number;
	};
	console.log(
		JSON.stringify(await measure(c.mode, c.strokes, c.points, c.trial)),
	);
} else {
	const quick = process.argv.includes("--quick");
	const output =
		optionValue("--out") ?? join(tmpdir(), "delta-traversal.json");
	const selected = new Set(
		(optionValue("--modes") ?? "raw,proxy,delta").split(","),
	);
	for (const mode of selected)
		if (!["raw", "proxy", "delta"].includes(mode))
			throw new Error(`unknown mode: ${mode}`);
	const hashes = sources();
	const results: Awaited<ReturnType<typeof measure>>[] = [];
	const failures: unknown[] = [];
	for (let trial = 0; trial < (quick ? 1 : 3); trial++) {
		const modes: Mode[] =
			trial % 2 ? ["delta", "proxy", "raw"] : ["raw", "proxy", "delta"];
		for (const mode of modes) {
			if (!selected.has(mode)) continue;
			assert.deepStrictEqual(
				sources(),
				hashes,
				"source changed during benchmark",
			);
			const config = {
				mode,
				strokes: quick ? 200 : 20000,
				points: 100,
				trial,
			};
			const child = spawnSync(
				process.execPath,
				[
					"--expose-gc",
					"--max-old-space-size=8192",
					fileURLToPath(import.meta.url),
					"--worker",
					JSON.stringify(config),
				],
				{ encoding: "utf8", timeout: 180000, maxBuffer: 5 * MiB },
			);
			assert.deepStrictEqual(
				sources(),
				hashes,
				"source changed during benchmark",
			);
			if (child.status !== 0)
				failures.push({
					config,
					error: String(child.error ?? ""),
					stderr: child.stderr,
					stdout: child.stdout,
				});
			else results.push(JSON.parse(child.stdout));
			writeFileSync(
				output,
				JSON.stringify(
					{
						node: process.version,
						date: new Date().toISOString(),
						sourceHashes: hashes,
						results,
						failures,
					},
					null,
					2,
				),
			);
			console.log(
				`${trial} ${mode}: ${child.status === 0 ? "ok" : "FAILED"}`,
			);
		}
	}
	console.log(`Results: ${output}; failures: ${failures.length}`);
	if (failures.length) process.exitCode = 1;
}
