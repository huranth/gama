// EVENT STREAM ----------------------------------------------------------------

import type { AssistantMessage, AssistantMessageEvent } from "../types.ts";

// STREAM ----------------------------------------------------------------------

export function createReplyStream(): ReplyStream {
	return new ReplyStream();
}

// CLASSES ---------------------------------------------------------------------

export class EventStream<T, R = T> implements AsyncIterable<T> {
	private queue = new FifoQueue<T>();
	private waiting = new FifoQueue<(value: IteratorResult<T>) => void>();
	private done = false;
	private finalResultPromise: Promise<R>;
	private resolveFinalResult!: (result: R) => void;
	private rejectFinalResult!: (error: Error) => void;
	private settled = false;
	private isComplete: (event: T) => boolean;
	private extractResult: (event: T) => R;

	constructor(
		isComplete: (event: T) => boolean,
		extractResult: (event: T) => R,
	) {
		this.isComplete = isComplete;
		this.extractResult = extractResult;
		this.finalResultPromise = new Promise((resolve, reject) => {
			this.resolveFinalResult = resolve;
			this.rejectFinalResult = reject;
		});
	}

	push(event: T): void {
		if (this.done) return;

		if (this.isComplete(event)) {
			this.done = true;
			this.settled = true;
			this.resolveFinalResult(this.extractResult(event));
		}

		const waiter = this.waiting.dequeue();

		if (waiter) {
			waiter({ value: event, done: false });
			if (this.isComplete(event)) {
				while (this.waiting.length > 0) {
					this.waiting.dequeue()!({
						value: undefined as unknown as T,
						done: true,
					});
				}
			}
			return;
		}

		this.queue.enqueue(event);
	}

	end(result?: R): void {
		this.done = true;

		if (result !== undefined) {
			this.settled = true;
			this.resolveFinalResult(result);
		} else if (!this.settled) {
			this.settled = true;
			this.rejectFinalResult(new Error("No stream result"));
		}

		while (this.waiting.length > 0) {
			const waiter = this.waiting.dequeue()!;
			waiter({ value: undefined as unknown as T, done: true });
		}
	}

	async *[Symbol.asyncIterator](): AsyncIterator<T> {
		while (true) {
			if (this.queue.length > 0) {
				yield this.queue.dequeue()!;
			} else if (this.done) {
				return;
			} else {
				const next = new Promise<IteratorResult<T>>((resolve) => {
					this.waiting.enqueue(resolve);
				});

				const result = await next;
				if (result.done) return;

				yield result.value;
			}
		}
	}

	result(): Promise<R> {
		return this.finalResultPromise;
	}
}

// reply stream

export class ReplyStream extends EventStream<
	AssistantMessageEvent,
	AssistantMessage
> {
	constructor() {
		super(
			(event) => event.type === "done" || event.type === "error",
			(event) => {
				if (event.type === "done") {
					return event.message;
				} else if (event.type === "error") {
					return event.error;
				}
				throw new Error("Unexpected final event");
			},
		);
	}
}

// INTERNAL --------------------------------------------------------------------

class FifoQueue<T> {
	private incoming: T[] = [];
	private outgoing: T[] = [];

	get length(): number {
		return this.incoming.length + this.outgoing.length;
	}

	enqueue(value: T): void {
		this.incoming.push(value);
	}

	dequeue(): T | undefined {
		if (this.outgoing.length === 0) {
			while (this.incoming.length > 0) {
				this.outgoing.push(this.incoming.pop()!);
			}
		}
		return this.outgoing.pop();
	}
}
