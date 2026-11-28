// MEMORY ----------------------------------------------------------------------

import type {
	AttributeValue,
	SpanAttributes,
	SpanOptions,
	SpanStatus,
	TelemetryContext,
	TelemetrySpan,
} from "./index.ts";
import { NOOP_TELEMETRY_CONTEXT } from "./noop.ts";

// TYPES -----------------------------------------------------------------------

export interface RecordedTelemetryEvent {
	readonly name: string;
	readonly attributes: Readonly<SpanAttributes>;
}

// telemetry span

export interface RecordedTelemetrySpan {
	readonly id: number;
	readonly parentId: number | null;
	readonly name: string;
	readonly attributes: Readonly<SpanAttributes>;
	readonly events: readonly RecordedTelemetryEvent[];
	readonly status: SpanStatus;
	readonly settled: boolean;
	readonly endSequence?: number;
}

// telemetry event

interface MutableRecordedTelemetryEvent {
	name: string;
	attributes: SpanAttributes;
}

// mutable span

interface MutableRecordedTelemetrySpan {
	id: number;
	parentId: number | null;
	name: string;
	attributes: SpanAttributes;
	events: MutableRecordedTelemetryEvent[];
	status: SpanStatus;
	explicitStatus: boolean;
	settled: boolean;
	endSequence?: number;
}

// telemetry options

interface InMemoryTelemetryOptions {
	maxSpans?: number;
	maxEvents?: number;
}

// telemetry state

interface InMemoryTelemetryState {
	spans: MutableRecordedTelemetrySpan[];
	nextSpanId: number;
	nextEndSequence: number;
	maxSpans: number;
	maxEvents: number;
}

// CONSTANTS -------------------------------------------------------------------

const DEFAULT_MAX_SPANS = 10_000;

const DEFAULT_MAX_EVENTS = 1_000;

// LIMITS ----------------------------------------------------------------------

function limitOrDefault(value: number | undefined, fallback: number): number {
	return value && value > 0 ? value : fallback;
}

// drop oldest

function dropOldest<T>(items: T[], limit: number): void {
	if (items.length >= limit) {
		items.shift();
	}
}

// ATTRIBUTES ------------------------------------------------------------------

function copyAttributeValue(value: AttributeValue): AttributeValue {
	return Array.isArray(value) ? ([...value] as AttributeValue) : value;
}

// define attribute

function defineAttribute(
	attributes: SpanAttributes,
	name: string,
	value: AttributeValue,
): void {
	Object.defineProperty(attributes, name, {
		value: copyAttributeValue(value),
		enumerable: true,
		configurable: true,
		writable: true,
	});
}

// copy attributes

function copyAttributes(attributes?: SpanAttributes): SpanAttributes {
	const copy: SpanAttributes = {};
	if (!attributes) {
		return copy;
	}

	for (const [name, value] of Object.entries(attributes)) {
		if (value !== undefined && name !== "__proto__") {
			defineAttribute(copy, name, value);
		}
	}

	return copy;
}

// copy status

function copyStatus(status: SpanStatus): SpanStatus {
	if (status.status === "ok") return { status: "ok" };
	return status.error
		? {
				status: "error",
				error: { name: status.error.name, message: status.error.message },
			}
		: { status: "error" };
}

// error status

function automaticErrorStatus(error: unknown): SpanStatus {
	try {
		if (error instanceof Error) {
			return {
				status: "error",
				error: { name: error.name, message: error.message },
			};
		}
	} catch {
		// best effort
	}
	return { status: "error" };
}

// merge attributes

function mergeAttributes(
	current: SpanAttributes,
	attributes: SpanAttributes,
): SpanAttributes {
	const merged = copyAttributes(current);
	for (const [name, value] of Object.entries(attributes)) {
		if (value !== undefined && name !== "__proto__") {
			defineAttribute(merged, name, value);
		}
	}
	return merged;
}

// SPANS -----------------------------------------------------------------------

function createSpan(
	state: InMemoryTelemetryState,
	parent: MutableRecordedTelemetrySpan | undefined,
	options: SpanOptions,
): MutableRecordedTelemetrySpan {
	const name = options.name;
	const attributes = copyAttributes(options.attributes);
	return {
		id: state.nextSpanId++,
		parentId: parent?.id ?? null,
		name,
		attributes,
		events: [],
		status: { status: "ok" },
		explicitStatus: false,
		settled: false,
	};
}

// settle span

function settleSpan(
	state: InMemoryTelemetryState,
	span: MutableRecordedTelemetrySpan,
	failed: boolean,
	error?: unknown,
): void {
	if (span.settled) {
		return;
	}

	if (failed && !span.explicitStatus) {
		span.status = automaticErrorStatus(error);
	}

	span.settled = true;
	span.endSequence = state.nextEndSequence++;
}

// BEHAVIOR --------------------------------------------------------------------

function startInMemorySpan<T>(
	state: InMemoryTelemetryState,
	parent: MutableRecordedTelemetrySpan | undefined,
	options: SpanOptions,
	callback: (span: TelemetrySpan) => T | Promise<T>,
): Promise<T> {
	if (parent?.settled) {
		return NOOP_TELEMETRY_CONTEXT.startSpan(options, callback);
	}

	let recordedSpan: MutableRecordedTelemetrySpan;
	try {
		recordedSpan = createSpan(state, parent, options);
		dropOldest(state.spans, state.maxSpans);
		state.spans.push(recordedSpan);
	} catch {
		return NOOP_TELEMETRY_CONTEXT.startSpan(options, callback);
	}

	const span: TelemetrySpan = {
		startSpan: <Result>(
			childOptions: SpanOptions,
			childCallback: (child: TelemetrySpan) => Result | Promise<Result>,
		) => startInMemorySpan(state, recordedSpan, childOptions, childCallback),
		addEvent(name, attributes) {
			if (recordedSpan.settled) {
				return;
			}

			try {
				const event = { name, attributes: copyAttributes(attributes) };
				dropOldest(recordedSpan.events, state.maxEvents);
				recordedSpan.events.push(event);
			} catch {
				// best effort
			}
		},
		setAttributes(attributes) {
			if (recordedSpan.settled) {
				return;
			}

			try {
				recordedSpan.attributes = mergeAttributes(
					recordedSpan.attributes,
					attributes,
				);
			} catch {
				// best effort
			}
		},
		setStatus(status) {
			if (recordedSpan.settled) {
				return;
			}

			try {
				recordedSpan.status = copyStatus(status);
				recordedSpan.explicitStatus = true;
			} catch {
				// best effort
			}
		},
	};

	let result: T | Promise<T>;
	try {
		result = callback(span);
	} catch (error) {
		settleSpan(state, recordedSpan, true, error);
		return Promise.reject(error);
	}

	return Promise.resolve(result).then(
		(value) => {
			settleSpan(state, recordedSpan, false);
			return value;
		},
		(error: unknown) => {
			settleSpan(state, recordedSpan, true, error);
			throw error;
		},
	);
}

// PUBLIC ----------------------------------------------------------------------

export class InMemoryTelemetryContext implements TelemetryContext {
	private readonly state: InMemoryTelemetryState;

	constructor(options: InMemoryTelemetryOptions = {}) {
		this.state = {
			spans: [],
			nextSpanId: 1,
			nextEndSequence: 1,
			maxSpans: limitOrDefault(options.maxSpans, DEFAULT_MAX_SPANS),
			maxEvents: limitOrDefault(options.maxEvents, DEFAULT_MAX_EVENTS),
		};
	}

	startSpan<T>(
		options: SpanOptions,
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T> {
		return startInMemorySpan(this.state, undefined, options, callback);
	}

	getSpans(): readonly RecordedTelemetrySpan[] {
		return this.state.spans.map((span) => ({
			id: span.id,
			parentId: span.parentId,
			name: span.name,
			attributes: copyAttributes(span.attributes),
			events: span.events.map((event) => ({
				name: event.name,
				attributes: copyAttributes(event.attributes),
			})),
			status: copyStatus(span.status),
			settled: span.settled,
			...(span.endSequence === undefined
				? {}
				: { endSequence: span.endSequence }),
		}));
	}
}
