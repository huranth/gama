// TIMINGS ---------------------------------------------------------------------

import { BRAND } from "../config.ts";

interface TimingNamespace {
	timings: Array<{ label: string; ms: number }>;
	lastTime: number;
}

// timing label

type TimingLabel = "main" | "extensions";

const TIMING_ENV = BRAND.env.timing;

const DIVIDER_PAD = 8;

const timingNamespaces = new Map<TimingLabel, TimingNamespace>();

// namespace

function createNamespace(): TimingNamespace {
	return { timings: [], lastTime: Date.now() };
}

// reset timings

export function resetTimings(namespace: TimingLabel = "main"): void {
	if (!isEnabled()) return;

	timingNamespaces.set(namespace, createNamespace());
}

// print timings

export function printTimings(): void {
	if (!isEnabled()) return;

	for (const [name, bucket] of timingNamespaces) {
		printTimingGroup(`Startup Timings: ${name}`, bucket.timings);
	}
}

// time

export function time(label: string, namespace: TimingLabel = "main"): void {
	if (!isEnabled()) return;

	const now = Date.now();
	const bucket = ensureNamespace(namespace);

	bucket.timings.push({ label, ms: now - bucket.lastTime });
	bucket.lastTime = now;
}

// is enabled

function isEnabled(): boolean {
	return process.env[TIMING_ENV] === "1";
}

// ensure namespace

function ensureNamespace(namespace: TimingLabel): TimingNamespace {
	const existing = timingNamespaces.get(namespace);
	if (existing) return existing;

	const bucket = createNamespace();
	timingNamespaces.set(namespace, bucket);

	return bucket;
}

// RENDER ----------------------------------------------------------------------

function printTimingGroup(
	title: string,
	timings: TimingNamespace["timings"],
): void {
	const printableTimings = timings.filter((timing) => timing.ms >= 0);
	if (printableTimings.length === 0) return;

	let total = 0;

	console.error(`\n--- ${title} ---`);

	for (const timing of printableTimings) {
		total += timing.ms;
		console.error(`  ${timing.label}: ${timing.ms}ms`);
	}

	console.error(`  TOTAL: ${total}ms`);
	console.error(`${"-".repeat(title.length + DIVIDER_PAD)}\n`);
}
