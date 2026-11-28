// REPLICATED STATE ------------------------------------------------------------

import {
	applyImmutable,
	isBase,
	type Op,
	type Prepared,
	type Tracker,
	track,
} from "../patch/index.ts";
import { JsonRevisionValidator } from "../patch/revision-validator.ts";
import { BACKGROUND_CONTEXT } from "../scope/index.ts";
import type {
	AttachedReplicatedState,
	Context,
	JsonValue,
	MutableReplicatedState,
	ReplicatedState,
	ReplicatedStateDelivery,
	ReplicatedStateSource,
	ReplicatedStateSourceAttachment,
	ReplicatedStateSourceFrame,
	ReplicatedStateSourceOptions,
} from "../types.ts";
import {
	reportErrorAsync,
	reportSafely,
	throwCollectedErrors,
	toError,
} from "./errors.ts";
import { registerReplicatedStateInternals } from "./state-internals.ts";

// TYPES -----------------------------------------------------------------------

type StateListener<T> = (
	value: T,
	context: Context,
	delivery: ReplicatedStateDelivery,
) => void;

// state delivery

type StateDelivery<T> = {
	readonly value: T;
	readonly context: Context;
	readonly delivery: ReplicatedStateDelivery;
};

// source listener

type SourceListener = (
	ops: readonly Op[],
	sequence: number,
	context: Context,
) => void;

// publication

type Publication<T> = {
	readonly value: T;
	readonly ops: readonly Op[];
	readonly sequence: number;
	readonly context: Context;
};

// CONSTANTS -------------------------------------------------------------------

export const MAX_PENDING = 100;

const LISTENER_FAILURE = "Replicated state listeners failed";

// CONTEXT ---------------------------------------------------------------------

export function serviceDeliveryContext(): Context {
	return BACKGROUND_CONTEXT;
}

// GUARDS ----------------------------------------------------------------------

function assertCursor(cursor: number, kind: "snapshot" | "frame"): void {
	if (!Number.isSafeInteger(cursor))
		throw new TypeError(
			`Replicated state source ${kind} cursor must be a safe integer`,
		);
}

// promise like

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return (
		((typeof value === "object" && value !== null) ||
			typeof value === "function") &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

// ATTACHMENT ------------------------------------------------------------------

export function attachReplicatedStateSource<T>(
	source: ReplicatedStateSource<T>,
	options: ReplicatedStateSourceOptions = {},
): AttachedReplicatedState<T> {
	const attachment = source.attach();
	try {
		const state = new AttachedReplicatedStateImpl(attachment, options);
		state.activate();
		return state;
	} catch (error) {
		try {
			attachment.dispose();
		} catch (disposeError) {
			throw new AggregateError(
				[error, disposeError],
				"Failed to attach replicated state source",
			);
		}
		throw error;
	}
}

// STATE SUBSCRIBER ------------------------------------------------------------

class StateSubscriber<T> {
	readonly #listener: StateListener<T>;
	readonly #reportError: (error: Error) => void;
	readonly #pending: StateDelivery<T>[] = [];
	#running = false;
	#started = false;
	#closed = false;

	constructor(
		listener: StateListener<T>,
		reportError: (error: Error) => void,
	) {
		this.#listener = listener;
		this.#reportError = reportError;
	}

	push(frame: StateDelivery<T>): void {
		if (this.#closed) return;
		if (this.#pending.length === MAX_PENDING) {
			const hydration = this.#started ? undefined : this.#pending[0];
			this.#pending.length = 0;
			if (hydration !== undefined) this.#pending.push(hydration);
		}
		this.#pending.push(frame);
	}

	drain(): void {
		if (this.#running || this.#closed) return;
		this.#running = true;
		for (
			let frame = this.#pending.shift();
			frame !== undefined;
			frame = this.#pending.shift()
		) {
			this.#started = true;
			try {
				const result: unknown = this.#listener(
					frame.value,
					frame.context,
					frame.delivery,
				);
				if (isPromiseLike(result)) {
					void Promise.resolve(result).then(
						() => this.#resume(),
						(error: unknown) => {
							this.#report(error);
							this.#resume();
						},
					);
					return;
				}
			} catch (error) {
				this.#report(error);
			}
		}
		this.#running = false;
	}

	clear(): void {
		this.#pending.length = 0;
	}

	close(): void {
		this.#closed = true;
		this.clear();
	}

	#resume(): void {
		this.#running = false;
		this.drain();
	}

	#report(error: unknown): void {
		reportSafely(this.#reportError, error);
	}
}

// STATE PUBLISHER -------------------------------------------------------------

class ReplicatedStatePublisher<T> {
	readonly #listeners = new Map<StateSubscriber<T>, number>();
	readonly #reportError: (error: Error) => void;
	readonly #sourceListeners = new Set<SourceListener>();
	readonly #publications: Publication<T>[] = [];
	#value: T;
	#sequence = 0;
	#delivering = false;

	constructor(
		initial: T,
		reportError: (error: Error) => void = reportErrorAsync,
	) {
		this.#value = initial;
		this.#reportError = reportError;
	}

	get value(): T {
		return this.#value;
	}

	snapshot(): { readonly value: T; readonly sequence: number } {
		return { value: this.#value, sequence: this.#sequence };
	}

	subscribe(listener: StateListener<T>): () => void {
		const { value, sequence } = this.snapshot();
		const subscriber = new StateSubscriber(listener, this.#reportError);
		this.#listeners.set(subscriber, sequence);
		subscriber.push({
			value,
			context: serviceDeliveryContext(),
			delivery: { kind: "hydrate", sequence },
		});
		subscriber.drain();
		return () => {
			subscriber.close();
			this.#listeners.delete(subscriber);
		};
	}

	subscribeSource(listener: SourceListener): () => void {
		this.#sourceListeners.add(listener);
		return () => this.#sourceListeners.delete(listener);
	}

	publish(value: T, ops: readonly Op[], context: Context): unknown[] {
		this.#value = value;
		this.#sequence += 1;
		this.#publications.push({
			value,
			ops,
			sequence: this.#sequence,
			context,
		});
		if (this.#delivering) return [];

		this.#delivering = true;
		const errors: unknown[] = [];
		try {
			for (
				let publication = this.#publications.shift();
				publication !== undefined;
				publication = this.#publications.shift()
			) {
				for (const listener of [...this.#sourceListeners]) {
					try {
						listener(
							publication.ops,
							publication.sequence,
							publication.context,
						);
					} catch (error) {
						errors.push(error);
					}
				}
				const delivery = {
					kind: "update",
					sequence: publication.sequence,
				} as const;
				for (const [subscriber, hydratedSequence] of [...this.#listeners]) {
					if (publication.sequence <= hydratedSequence) continue;
					subscriber.push({
						value: publication.value,
						context: publication.context,
						delivery,
					});
					subscriber.drain();
				}
			}
		} finally {
			this.#delivering = false;
		}
		return errors;
	}
}

// API -------------------------------------------------------------------------

export class MutableReplicatedStateImpl<T extends object>
	implements MutableReplicatedState<T>
{
	readonly #tracker: Tracker<T>;
	readonly #publisher: ReplicatedStatePublisher<T>;
	readonly #reportError: (error: Error) => void;
	#changing = false;

	constructor(
		initial: T,
		reportError: (error: Error) => void = reportErrorAsync,
	) {
		this.#tracker = track(initial);
		this.#reportError = reportError;
		this.#publisher = new ReplicatedStatePublisher(
			this.#tracker.value,
			reportError,
		);
		registerReplicatedStateInternals(this, {
			snapshot: () => this.#publisher.snapshot(),
			subscribe: (listener) => this.#publisher.subscribeSource(listener),
		});
	}

	get value(): T {
		return this.#tracker.value;
	}

	change(
		context: Context,
		mutate: Parameters<MutableReplicatedState<T>["change"]>[1],
	): void {
		if (this.#changing) throw new Error("Reentrant change");
		this.#changing = true;
		let prepared: Prepared<T>;
		try {
			const change = this.#tracker.beginChange();
			try {
				const outcome = (mutate as (draft: typeof change.state) => unknown)(
					change.state,
				);
				if (isPromiseLike(outcome)) {
					void Promise.resolve(outcome).catch((error: unknown) => {
						reportSafely(this.#reportError, error);
					});
					throw new TypeError(
						"Replicated state change callbacks must be synchronous",
					);
				}
				prepared = change.prepare();
			} catch (error) {
				change.abort();
				throw error;
			}
		} finally {
			this.#changing = false;
		}

		this.#tracker.adopt(prepared);
		if (prepared.ops.length === 0) return;
		throwCollectedErrors(
			this.#publisher.publish(prepared.value, prepared.ops, context),
			LISTENER_FAILURE,
		);
	}

	replace(context: Context, value: T): void {
		if (this.#changing) throw new Error("Reentrant replace");
		const prepared = this.#tracker.prepareReplace(value);
		this.#tracker.adopt(prepared);
		if (prepared.ops.length === 0) return;
		throwCollectedErrors(
			this.#publisher.publish(prepared.value, prepared.ops, context),
			LISTENER_FAILURE,
		);
	}

	subscribe(listener: StateListener<T>): () => void {
		return this.#publisher.subscribe(listener);
	}
}

// ATTACHED STATE --------------------------------------------------------------

class AttachedReplicatedStateImpl<T> implements AttachedReplicatedState<T> {
	readonly #publisher: ReplicatedStatePublisher<T>;
	readonly #attachment: ReplicatedStateSourceAttachment<T>;
	readonly #reportError: (error: Error) => void;
	#cursor: number;
	#disposed = false;

	constructor(
		attachment: ReplicatedStateSourceAttachment<T>,
		options: ReplicatedStateSourceOptions,
	) {
		const { snapshot } = attachment;
		assertCursor(snapshot.cursor, "snapshot");
		this.#attachment = attachment;
		this.#cursor = snapshot.cursor;
		this.#reportError = options.onError ?? reportErrorAsync;
		this.#publisher = new ReplicatedStatePublisher(snapshot.value, (error) =>
			this.#report(error),
		);
		registerReplicatedStateInternals(this, {
			snapshot: () => this.#publisher.snapshot(),
			subscribe: (listener) => this.#publisher.subscribeSource(listener),
		});
	}

	get value(): T {
		return this.#publisher.value;
	}

	subscribe(listener: StateListener<T>): () => void {
		return this.#publisher.subscribe(listener);
	}

	activate(): void {
		this.#attachment.activate((frame) => this.#receive(frame));
	}

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#attachment.dispose();
	}

	#receive(frame: ReplicatedStateSourceFrame<T>): void {
		if (this.#disposed) return;
		try {
			assertCursor(frame.cursor, "frame");
			const expected = this.#cursor + 1;
			if (frame.cursor !== expected) {
				throw new Error(`Cursor gap: ${frame.cursor}`);
			}
			this.#cursor = frame.cursor;
			const errors = this.#publisher.publish(
				frame.value,
				frame.ops,
				frame.context,
			);
			if (errors.length === 1) {
				this.#report(errors[0]);
			}

			if (errors.length > 1) {
				this.#report(new AggregateError(errors, LISTENER_FAILURE));
			}
		} catch (error) {
			this.#fail(toError(error));
		}
	}

	#fail(error: Error): void {
		if (this.#disposed) return;
		this.#disposed = true;
		try {
			this.#attachment.dispose();
		} catch (disposeError) {
			this.#report(
				new AggregateError(
					[error, disposeError],
					"Replicated state source contract failed",
				),
			);
			return;
		}
		this.#report(error);
	}

	#report(error: unknown): void {
		reportSafely(this.#reportError, error);
	}
}

// REPLICA ---------------------------------------------------------------------

export class ReplicatedStateReplica<T extends JsonValue = JsonValue>
	implements ReplicatedState<T>
{
	readonly #listeners = new Set<StateSubscriber<T>>();
	readonly #reportError: (error: Error) => void;
	readonly #validator = new JsonRevisionValidator();
	#value: T | undefined;
	#sequence: number | undefined;

	constructor(reportError: (error: Error) => void) {
		this.#reportError = reportError;
	}

	get value(): T | undefined {
		return this.#value;
	}

	subscribe(listener: StateListener<T>): () => void {
		const subscriber = new StateSubscriber(listener, this.#reportError);
		this.#listeners.add(subscriber);
		if (this.#value !== undefined) {
			subscriber.push({
				value: this.#value,
				context: serviceDeliveryContext(),
				delivery: { kind: "hydrate", sequence: this.#sequence! },
			});
			subscriber.drain();
		}
		return () => {
			subscriber.close();
			this.#listeners.delete(subscriber);
		};
	}

	hydrate(sequence: number, ops: readonly Op[], context: Context): void {
		let next: T;
		try {
			if (!isBase(ops)) throw new Error("Invalid snapshot");
			next = this.#validator.validate(applyImmutable<T>(undefined, ops));
		} catch (error) {
			this.clear();
			throw error;
		}
		this.#sequence = sequence;
		this.#value = next;
		this.#deliverAll(context, { kind: "hydrate", sequence });
	}

	update(sequence: number, ops: readonly Op[], context: Context): void {
		if (this.#sequence === undefined || this.#value === undefined) {
			throw new Error("Early update");
		}
		if (sequence !== this.#sequence + 1) {
			this.clear();
			throw new Error("Sequence gap");
		}
		let next: T;
		try {
			next = this.#validator.validate(applyImmutable(this.#value, ops));
		} catch (error) {
			this.clear();
			throw error;
		}
		this.#sequence = sequence;
		this.#value = next;
		this.#deliverAll(context, { kind: "update", sequence });
	}

	clear(): void {
		this.#value = undefined;
		this.#sequence = undefined;
		for (const subscriber of this.#listeners) {
			subscriber.clear();
		}
	}

	#deliverAll(context: Context, delivery: ReplicatedStateDelivery): void {
		if (this.#value === undefined) return;
		const frame = { value: this.#value, context, delivery };
		const subscribers = [...this.#listeners];
		for (const subscriber of subscribers) {
			subscriber.push(frame);
		}

		for (const subscriber of subscribers) {
			subscriber.drain();
		}
	}
}
