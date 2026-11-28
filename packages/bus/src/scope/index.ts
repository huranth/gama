// SCOPE -----------------------------------------------------------------------

import type { Context, ContextKey } from "../types.ts";

// STATE KEYS ------------------------------------------------------------------

const ABORT_SIGNAL_CONTEXT_KEY: ContextKey<AbortSignal | undefined> =
	Object.freeze({
		token: Symbol("bus.abortSignal"),
	});

// VALUES ----------------------------------------------------------------------

export function createContextKey<T>(description: string): ContextKey<T> {
	return Object.freeze({ token: Symbol(description) });
}

// context value

export function withContextValue<T>(
	key: ContextKey<T>,
	value: T,
	parent: Context,
): Context {
	return new ContextValue(parent, key, value);
}

// CANCELLATION ----------------------------------------------------------------

function abortError(signal: AbortSignal): Error {
	const reason: unknown = signal.reason;
	return reason instanceof Error
		? reason
		: new DOMException("The operation was aborted", "AbortError");
}

// AWAITING --------------------------------------------------------------------

export function awaitWithContext<T>(
	promise: Promise<T>,
	context: Context,
): Promise<T> {
	const signal = context.abortSignal;
	if (signal === undefined) return promise;
	if (signal.aborted) return Promise.reject(abortError(signal));
	return new Promise<T>((resolve, reject) => {
		const onAbort = (): void => reject(abortError(signal));
		signal.addEventListener("abort", onAbort, { once: true });
		void promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener("abort", onAbort);
				reject(error);
			},
		);
	});
}

// abort signal

export function withAbortSignal(
	signal: AbortSignal,
	context: Context,
): Context {
	const parentSignal = context.abortSignal;
	const combined =
		parentSignal === undefined
			? signal
			: AbortSignal.any([parentSignal, signal]);
	return withContextValue(ABORT_SIGNAL_CONTEXT_KEY, combined, context);
}

// abort signal

export function withoutAbortSignal(context: Context): Context {
	return withContextValue(ABORT_SIGNAL_CONTEXT_KEY, undefined, context);
}

// with cancel

export function withCancel(context: Context): {
	readonly context: Context;
	readonly cancel: (reason?: unknown) => void;
} {
	const controller = new AbortController();
	return {
		context: withAbortSignal(controller.signal, context),
		cancel: (reason?: unknown) => controller.abort(reason),
	};
}

// CONTEXT CLASSES -------------------------------------------------------------

abstract class BaseContext implements Context {
	abstract value<T>(key: ContextKey<T>): T | undefined;
	abstract toString(): string;

	get abortSignal(): AbortSignal | undefined {
		return this.value(ABORT_SIGNAL_CONTEXT_KEY);
	}
}

// empty context

class EmptyContext extends BaseContext {
	readonly #name: string;

	constructor(name: string) {
		super();
		this.#name = name;
	}

	value<T>(_key: ContextKey<T>): T | undefined {
		return undefined;
	}

	toString(): string {
		return this.#name;
	}
}

// context value

class ContextValue<T> extends BaseContext {
	readonly #parent: Context;
	readonly #key: ContextKey<T>;
	readonly #value: T;

	constructor(parent: Context, key: ContextKey<T>, value: T) {
		super();
		this.#parent = parent;
		this.#key = key;
		this.#value = value;
	}

	value<Value>(key: ContextKey<Value>): Value | undefined {
		if (key.token === this.#key.token) return this.#value as unknown as Value;
		return this.#parent.value(key);
	}

	toString(): string {
		const description = this.#key.token.description ?? "anonymous";
		return `${this.#parent}.WithValue(${description})`;
	}
}

// ROOTS -----------------------------------------------------------------------

export const BACKGROUND_CONTEXT: Context = new EmptyContext(
	"[Context BACKGROUND_CONTEXT]",
);
