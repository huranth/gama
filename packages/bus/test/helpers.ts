// BUS HELPERS -----------------------------------------------------------------

export { createLoopbackServiceTransport } from "../src/peers/loopback.ts";

// clone json

export function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

// random

export function random(seed: number): () => number {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
		return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
	};
}

// alias free

export function expectAliasFree(value: unknown): void {
	const seen = new WeakMap<object, string>();
	const visit = (current: unknown, path: string): void => {
		if (current === null || typeof current !== "object") return;
		const previous = seen.get(current);
		if (previous !== undefined)
			throw new Error(`container at ${path} aliases ${previous}`);
		seen.set(current, path);
		if (Array.isArray(current)) {
			for (let index = 0; index < current.length; index++)
				visit(current[index], `${path}[${index}]`);
			return;
		}
		for (const key of Object.keys(current))
			visit((current as Record<string, unknown>)[key], `${path}.${key}`);
	};
	visit(value, "$root");
}
