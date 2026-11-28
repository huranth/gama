// UTIL ------------------------------------------------------------------------

import type { Context } from "@huranth/gama-bus";
import type { Cursor, Page } from "../types.ts";
import type { ModelRef } from "./types.ts";

// PAGING ----------------------------------------------------------------------

export const SCAN_PAGE_SIZE = 256;

// live statuses

export const LIVE_STATUSES = [
	"pending",
	"running",
	"waiting",
	"completing",
] as const;

// scan all

export async function scanAll<T>(
	scan: (cursor: Cursor | undefined) => Promise<Page<T, Cursor>>,
): Promise<T[]> {
	const items: T[] = [];
	let cursor: Cursor | undefined;
	do {
		const page = await scan(cursor);
		items.push(...page.items);
		cursor = page.next;
	} while (cursor !== undefined);
	return items;
}

// model message

export function modelMessage(ref: ModelRef | undefined): string {
	return ref === undefined
		? "No model is configured"
		: `Model ${ref.provider}/${ref.modelId} is not available`;
}

// closed error

export function closedError(): Error {
	return new Error("Harness is closed");
}

// waiters

export class Waiters<K, T> {
	readonly #sets = new Map<K, Set<PromiseWithResolvers<T>>>();

	add(key: K, context: Context): Promise<T> {
		const signal = context.abortSignal;
		if (signal?.aborted) return Promise.reject(signal.reason);

		const waiter = Promise.withResolvers<T>();
		const set = this.#sets.get(key) ?? new Set();
		this.#sets.set(key, set.add(waiter));

		if (signal !== undefined) {
			const onAbort = (): void => {
				set.delete(waiter);
				if (set.size === 0 && this.#sets.get(key) === set)
					this.#sets.delete(key);
				waiter.reject(signal.reason);
			};
			signal.addEventListener("abort", onAbort, { once: true });
			if (signal.aborted) onAbort();
			const detach = (): void =>
				signal.removeEventListener("abort", onAbort);
			waiter.promise.then(detach, detach);
		}

		return waiter.promise;
	}

	keys(): K[] {
		return [...this.#sets.keys()];
	}

	resolve(key: K, value: T): void {
		const set = this.#sets.get(key);
		this.#sets.delete(key);
		for (const waiter of set ?? []) {
			waiter.resolve(value);
		}
	}

	rejectAll(error: unknown): void {
		const sets = [...this.#sets.values()];
		this.#sets.clear();
		for (const set of sets) {
			for (const waiter of set) {
				waiter.reject(error);
			}
		}
	}
}
