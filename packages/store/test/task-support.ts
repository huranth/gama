// TASK SUPPORT ----------------------------------------------------------------

import { createModels } from "@huranth/gama-ai";
import {
	type AnyTask,
	createRegistry,
	defineExtension,
	Harness,
	type HarnessSettings,
	type Registry,
	type RegistryReader,
	type Storage,
} from "@huranth/gama-durable";
import { context, flush } from "./session-support.ts";

// TYPES -----------------------------------------------------------------------

export type Deferred<T = void> = {
	readonly promise: Promise<T>;
	resolve(value: T): void;
	reject(error: unknown): void;
};

// deferred

export function deferred<T = void>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}

// aborted

export function aborted(signal: AbortSignal): Promise<never> {
	return new Promise((_, reject) => {
		if (signal.aborted) reject(signal.reason);
		signal.addEventListener("abort", () => reject(signal.reason), {
			once: true,
		});
	});
}

// eventually

export async function eventually(
	check: () => boolean | Promise<boolean>,
): Promise<void> {
	for (let attempt = 0; attempt < 200; attempt++) {
		if (await check()) return;
		await flush();
	}
	throw new Error("Condition was not reached");
}

// settled

export async function settled(promise: Promise<unknown>): Promise<boolean> {
	let done = false;
	promise.then(
		() => {
			done = true;
		},
		() => {
			done = true;
		},
	);
	await flush();
	return done;
}

// open tasks

export async function openTasks(
	storage: Storage,
	tasks: readonly AnyTask[],
	options: {
		readonly registry?: Registry;
		readonly now?: () => number;
		readonly settings?: HarnessSettings;
	} = {},
): Promise<{
	readonly harness: Harness;
	readonly registry: Registry;
	readonly reports: unknown[];
}> {
	const registry = options.registry ?? createRegistry();
	if (tasks.length > 0) {
		registry.install(defineExtension({ name: "tasks", tasks }));
	}

	const reports: unknown[] = [];
	const harness = await Harness.open(
		storage,
		{
			models: createModels(),
			registry,
			onReport: (error) => reports.push(error),
			...(options.now === undefined ? {} : { now: options.now }),
			...(options.settings === undefined
				? {}
				: { settings: options.settings }),
		},
		context,
	);
	return { harness, registry, reports };
}

// completed

export function completed<R>(result: R) {
	return {
		status: "terminal",
		outcome: { status: "completed", result },
	} as const;
}

// aborted with

export function abortedWith(reason: string) {
	return {
		status: "terminal",
		outcome: { status: "aborted", reason },
	} as const;
}

// counting reader

export function countingReader(
	registry: Registry,
): RegistryReader & { subscriptions(): number } {
	let count = 0;
	return {
		snapshot: () => registry.snapshot(),
		subscribe: (listener) => {
			count++;
			const unsubscribe = registry.subscribe(listener);
			let active = true;
			return () => {
				if (!active) return;
				active = false;
				count--;
				unsubscribe();
			};
		},
		subscriptions: () => count,
	};
}
