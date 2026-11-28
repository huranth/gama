// PROBE TYPES -----------------------------------------------------------------

import type { TelemetryContext } from "../index.ts";
import type { RecordedTelemetrySpan } from "../memory.ts";

// adapter fixture

export interface TelemetryAdapterFixture extends AsyncDisposable {
	readonly context: TelemetryContext;
	getSpans(): Promise<readonly RecordedTelemetrySpan[]>;
}

// fixture factory

export type TelemetryAdapterFixtureFactory =
	() => Promise<TelemetryAdapterFixture>;

// conformance case

export interface TelemetryAdapterConformanceCase {
	readonly group: string;
	readonly name: string;
	run(): Promise<void>;
}
