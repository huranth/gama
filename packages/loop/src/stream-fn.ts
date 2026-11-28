// STREAM FN -------------------------------------------------------------------

import { noStreamFunction } from "./errors.ts";
import type { StreamFn } from "./types.ts";

let defaultStreamFn: StreamFn | undefined;

// stream fn

export function setDefaultStreamFn(streamFn: StreamFn | undefined): void {
	defaultStreamFn = streamFn;
}

// stream fn

export function getDefaultStreamFn(): StreamFn {
	if (!defaultStreamFn) {
		throw noStreamFunction();
	}

	return defaultStreamFn;
}
