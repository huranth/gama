// NETWORK ENV -----------------------------------------------------------------

import { vi } from "vitest";

// allow network

export function allowNetwork(): void {
	vi.stubEnv("GAMA_OFFLINE", undefined);
}
