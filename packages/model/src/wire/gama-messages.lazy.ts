// GAMA MESSAGES ---------------------------------------------------------------

import type { ProviderStreams } from "../types.ts";
import { lazyApi } from "./lazy.ts";

export const gamaMessagesApi = (): ProviderStreams =>
	lazyApi(() => import("./gama-messages.ts"));
