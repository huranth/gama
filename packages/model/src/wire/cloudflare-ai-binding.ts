// CLOUDFLARE AI ---------------------------------------------------------------

import type { FetchFunction } from "../types.ts";

// ai binding

export interface AiBinding {
	aiGatewayLogId: string | null;
	fetch?(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

export const CLOUDFLARE_GATEWAY_BINDING_AUTH_SENTINEL =
	"cloudflare-gateway-binding";

// binding fetch

export function createAiBindingFetch(binding: AiBinding): FetchFunction {
	if (typeof binding.fetch !== "function") {
		throw new TypeError("AI binding does not expose fetch()");
	}
	const bindingFetch = binding.fetch.bind(binding);
	return (input, init) => bindingFetch(input, init);
}
