// PROVIDER ATTRIBUTION --------------------------------------------------------

import type { Api, Model, ProviderHeaders } from "@huranth/gama-ai";
import { BRAND } from "../config.ts";
import { isInstallTelemetryEnabled } from "./ping.ts";
import type { SettingsStore } from "./settings.ts";

// TYPES -----------------------------------------------------------------------

interface AttributionMatch {
	provider?: string;
	hostIncludes?: string;
}

// attribution row

interface AttributionRow {
	match: AttributionMatch;
	headers: Record<string, string>;
	protocol?: "openrouter";
	requiresApi?: string;
}

// CONSTANTS -------------------------------------------------------------------

const ATTRIBUTION_ROWS: AttributionRow[] = [
	{
		match: { provider: "openrouter", hostIncludes: "openrouter.ai" },
		headers: { ...BRAND.headers.openRouter },
		protocol: "openrouter",
		requiresApi: "openai-completions",
	},
	{
		match: { provider: "nvidia", hostIncludes: "integrate.api.nvidia.com" },
		headers: { ...BRAND.headers.nvidia },
	},
	{
		match: {
			provider: "cloudflare-workers-ai",
			hostIncludes: "api.cloudflare.com",
		},
		headers: { ...BRAND.headers.cloudflare },
	},
	{
		match: {
			provider: "cloudflare-ai-gateway",
			hostIncludes: "gateway.ai.cloudflare.com",
		},
		headers: { ...BRAND.headers.cloudflare },
	},
];

// READER ----------------------------------------------------------------------

function matchesRow(model: Model<Api>, row: AttributionRow): boolean {
	const { provider, hostIncludes } = row.match;
	if (provider && model.provider === provider) return true;
	if (hostIncludes && model.baseUrl.includes(hostIncludes)) return true;
	return false;
}

// find row

function findRow(model: Model<Api>): AttributionRow | undefined {
	return ATTRIBUTION_ROWS.find((row) => matchesRow(model, row));
}

// DETECTION -------------------------------------------------------------------

export function isOpenRouterModel(model: Model<Api>): boolean {
	return findRow(model)?.protocol === "openrouter";
}

// provider slug

function providerSlug(value: unknown): string | undefined {
	if (typeof value !== "string" || value.trim().length === 0) return undefined;
	return value.trim().toLowerCase().replace(/\s+/g, "-");
}

// provider event

export function openRouterProviderFromEvent(data: unknown): string | undefined {
	if (!data || typeof data !== "object") return undefined;
	const metadata = (data as { openrouter_metadata?: unknown })
		.openrouter_metadata;
	if (!metadata || typeof metadata !== "object") return undefined;

	const endpoints = (metadata as { endpoints?: unknown }).endpoints;
	const available =
		endpoints && typeof endpoints === "object"
			? (endpoints as { available?: unknown }).available
			: undefined;
	if (Array.isArray(available)) {
		for (const endpoint of available) {
			if (!endpoint || typeof endpoint !== "object") continue;
			const entry = endpoint as { provider?: unknown; selected?: unknown };
			if (entry.selected !== true) continue;
			const provider = providerSlug(entry.provider);
			if (provider) return provider;
		}
	}

	const attempts = (metadata as { attempts?: unknown }).attempts;
	if (Array.isArray(attempts)) {
		for (let index = attempts.length - 1; index >= 0; index--) {
			const attempt = attempts[index];
			if (!attempt || typeof attempt !== "object") continue;
			const entry = attempt as { provider?: unknown; status?: unknown };
			if (entry.status !== 200) continue;
			const provider = providerSlug(entry.provider);
			if (provider) return provider;
		}
	}

	return undefined;
}

// HEADERS ---------------------------------------------------------------------

export function pinOpenRouterProvider<T extends Model<Api>>(
	model: T,
	provider: string,
): T {
	const row = findRow(model);
	if (!row || row.protocol !== "openrouter") return model;
	if (row.requiresApi && model.api !== row.requiresApi) return model;

	const compat = (model as Model<"openai-completions">).compat;
	return {
		...model,
		compat: {
			...compat,
			openRouterRouting: {
				...compat?.openRouterRouting,
				order: [provider],
				allow_fallbacks: compat?.openRouterRouting?.allow_fallbacks ?? true,
			},
		},
	};
}

// attribution headers

function getDefaultAttributionHeaders(
	model: Model<Api>,
	settingsManager: SettingsStore,
): Record<string, string> | undefined {
	if (!isInstallTelemetryEnabled(settingsManager)) {
		return undefined;
	}

	return findRow(model)?.headers;
}

// attribution headers

export function mergeProviderAttributionHeaders(
	model: Model<Api>,
	settingsManager: SettingsStore,
	...headerSources: Array<ProviderHeaders | undefined>
): ProviderHeaders | undefined {
	const merged: ProviderHeaders = {
		...getDefaultAttributionHeaders(model, settingsManager),
	};

	for (const headers of headerSources) {
		if (headers) {
			Object.assign(merged, headers);
		}
	}

	return Object.keys(merged).length > 0 ? merged : undefined;
}
