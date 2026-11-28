// TELEMETRY -------------------------------------------------------------------

export type {
	RecordedTelemetryEvent,
	RecordedTelemetrySpan,
} from "./memory.ts";

export { InMemoryTelemetryContext } from "./memory.ts";

export { NOOP_TELEMETRY_CONTEXT } from "./noop.ts";

// attribute value

export type AttributeValue =
	| string
	| number
	| boolean
	| readonly string[]
	| readonly number[]
	| readonly boolean[];

// span attributes

export interface SpanAttributes {
	[name: string]: AttributeValue | undefined;
}

// span options

export interface SpanOptions {
	name: string;
	attributes?: SpanAttributes;
}

// span status

export type SpanStatus =
	| { status: "ok" }
	| { status: "error"; error?: { name: string; message: string } };

// telemetry context

export interface TelemetryContext {
	startSpan<T>(
		options: SpanOptions,
		callback: (span: TelemetrySpan) => T | Promise<T>,
	): Promise<T>;
}

// telemetry span

export interface TelemetrySpan extends TelemetryContext {
	addEvent(name: string, attributes?: SpanAttributes): void;
	setAttributes(attributes: SpanAttributes): void;
	setStatus(status: SpanStatus): void;
}
