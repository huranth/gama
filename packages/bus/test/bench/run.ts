// RUN -------------------------------------------------------------------------

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runWorker } from "./child.ts";
import { average, median, range } from "./stats.ts";

// TYPES -----------------------------------------------------------------------

type Mode = "tracker";

// scenario

type Scenario =
	| "import"
	| "committed-read"
	| "draft-read"
	| "sparse"
	| "queue"
	| "sort"
	| "dense"
	| "unshift"
	| "watch-authority-control"
	| "watch-live-borrowed"
	| "watch-acquire-shared"
	| "watch-acquire-detached"
	| "watch-acquire-staggered"
	| "watch-lag"
	| "watch-catch-up"
	| "watch-catch-up-coalesced"
	| "watch-live-immutable";

// result

type Result = {
	mode: Mode;
	scenario: Scenario;
	size: number;
	trial: number;
	queueOperations: number;
	watchProfile: string | null;
	watchCount: number;
	watchUpdates: number;
	queuedBatchReferences: number;
	importMs: number;
	mutateMs: number;
	prepareMs: number;
	serializeMs: number;
	adoptMs: number;
	acquireMs: number;
	enqueueMs: number;
	deliveryMs: number;
	scenarioWorkMs: number;
	opBytes: number;
	operationCount: number;
	checksum: number;
	readyMiB: number;
	sampledAcquireMiB: number;
	sampledTransientMiB: number;
	retainedMiB: number;
	retainedOverReadyMiB: number;
	postAcquireRetainedMiB: number;
	postLagRetainedMiB: number;
	postDeliveryRetainedMiB: number;
	releasedRetainedMiB: number;
	maxRssMiB: number;
};

// failure

type Failure = {
	mode: Mode;
	scenario: Scenario;
	trial: number;
	stderr: string;
};

// CONSTANTS -------------------------------------------------------------------

const ordinaryScenarios: readonly Scenario[] = [
	"import",
	"committed-read",
	"draft-read",
	"sparse",
	"queue",
	"sort",
	"dense",
	"unshift",
];
const watchScenarios: readonly Scenario[] = [
	"watch-authority-control",
	"watch-live-borrowed",
	"watch-acquire-shared",
	"watch-acquire-detached",
	"watch-acquire-staggered",
	"watch-lag",
	"watch-catch-up",
	"watch-catch-up-coalesced",
	"watch-live-immutable",
];
const modes: readonly Mode[] = ["tracker"];
const quick = process.argv.includes("--quick");
const watchOnly = process.argv.includes("--watch-only");
const ordinaryOnly = process.argv.includes("--ordinary-only");
if (watchOnly && ordinaryOnly)
	throw new Error("Choose at most one scenario filter");
const scenarios = watchOnly
	? watchScenarios
	: ordinaryOnly
		? ordinaryScenarios
		: [...ordinaryScenarios, ...watchScenarios];
const size = quick ? 10_000 : 100_000;
const trials = quick ? 1 : 3;
const watchCount = quick ? 4 : 8;
const watchUpdates = quick ? 20 : 100;
const root = fileURLToPath(new URL("../../../..", import.meta.url));
const worker = fileURLToPath(new URL("./run.worker.ts", import.meta.url));
const nodeFlags = ["--expose-gc", "--max-old-space-size=4096"];
const results: Result[] = [];
const failures: Failure[] = [];

for (let trial = 0; trial < trials; trial++) {
	for (const scenario of scenarios) {
		for (const mode of modes) {
			const outcome = runWorker<Result>(worker, root, nodeFlags, [
				mode,
				scenario,
				String(size),
				String(trial),
				String(watchCount),
				String(watchUpdates),
			]);
			if (!outcome.ok) {
				const failure = {
					mode,
					scenario,
					trial,
					stderr: outcome.stderr,
				} satisfies Failure;
				failures.push(failure);
				console.log(JSON.stringify(failure));
				continue;
			}
			results.push(outcome.result);
			console.log(JSON.stringify(outcome.result));
		}
	}
}

const metricNames = [
	"importMs",
	"mutateMs",
	"prepareMs",
	"serializeMs",
	"adoptMs",
	"acquireMs",
	"enqueueMs",
	"deliveryMs",
	"scenarioWorkMs",
	"opBytes",
	"operationCount",
	"readyMiB",
	"sampledAcquireMiB",
	"sampledTransientMiB",
	"retainedMiB",
	"retainedOverReadyMiB",
	"postAcquireRetainedMiB",
	"postLagRetainedMiB",
	"postDeliveryRetainedMiB",
	"releasedRetainedMiB",
	"maxRssMiB",
] as const satisfies readonly (keyof Result)[];

const summary = scenarios.flatMap((scenario) =>
	modes.map((mode) => {
		const selected = results.filter(
			(result) => result.mode === mode && result.scenario === scenario,
		);
		const averages: Record<string, number | null> = {};
		const medians: Record<string, number | null> = {};
		const ranges: Record<string, readonly [number, number] | null> = {};
		for (const metric of metricNames) {
			const values = selected.map((result) => result[metric]);
			averages[metric] = average(values);
			medians[metric] = median(values);
			ranges[metric] = range(values);
		}
		return {
			mode,
			scenario,
			watchProfile: selected[0]?.watchProfile ?? null,
			watchCount: selected[0]?.watchCount ?? 0,
			watchUpdates: selected[0]?.watchUpdates ?? 0,
			averages,
			medians,
			ranges,
		};
	}),
);
const output = join(tmpdir(), "chord-delta-benchmark.json");
writeFileSync(
	output,
	JSON.stringify(
		{
			node: process.version,
			size,
			trials,
			watchCount,
			watchUpdates,
			results,
			failures,
			summary,
		},
		null,
		2,
	),
);
console.log(
	JSON.stringify({
		output,
		node: process.version,
		size,
		trials,
		watchCount,
		watchUpdates,
		failures: failures.length,
		summary,
	}),
);
