// STREAM BUFFER ---------------------------------------------------------------

import { BYTES_PER_MB } from "./bytes.ts";

// CONSTANTS -------------------------------------------------------------------

export const MAX_STREAM_EVENT_CHARS = 32 * BYTES_PER_MB;

// GUARDS ----------------------------------------------------------------------

export function assertStreamEventSize(size: number): void {
	if (size <= MAX_STREAM_EVENT_CHARS) return;

	throw new Error(`Stream event exceeds ${MAX_STREAM_EVENT_CHARS} characters`);
}
