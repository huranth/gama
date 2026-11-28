// RUNNER ----------------------------------------------------------------------

import { createExpectAssertions, type ExpectLike } from "./assertions.ts";
import { createStorageConformance } from "./conform.ts";
import type { StorageConformanceProvider } from "./types.ts";

// conformance runner

export interface StorageConformanceRunner {
	readonly describe: (name: string, suite: () => void) => unknown;
	readonly expect: ExpectLike;
	readonly it: (name: string, test: () => Promise<void>) => unknown;
}

// storage conformance

export function registerStorageConformance(
	runner: StorageConformanceRunner,
	name: string,
	withStorage: StorageConformanceProvider,
): void {
	const cases = createStorageConformance({
		assertions: createExpectAssertions(runner.expect),
		withStorage,
	});
	runner.describe(name, () => {
		for (const testCase of cases) {
			runner.it(testCase.name, testCase.run);
		}
	});
}
