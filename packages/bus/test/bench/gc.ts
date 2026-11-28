// GC --------------------------------------------------------------------------

import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

// collect

export async function collectGarbage(): Promise<void> {
	assert.ok(global.gc, "benchmark worker requires --expose-gc");
	for (let attempt = 0; attempt < 3; attempt++) {
		await setImmediate();
		global.gc();
	}
}
