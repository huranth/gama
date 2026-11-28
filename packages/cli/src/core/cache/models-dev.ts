// MODELS DEV ------------------------------------------------------------------

import { normalizeModelId, requiresExplicitCache } from "@huranth/gama-ai";
import { isPositive } from "@huranth/gama-ai/utils/number";
import type { ModelsDevCatalog } from "../custom-provider.ts";

// TYPES -----------------------------------------------------------------------

export interface ModelsDevCacheHint {
	cacheControlFormat?: "anthropic";
	cachePriced: boolean;
}

// catalog model

type CatalogModel = NonNullable<ModelsDevCatalog[string]["models"]>[string];

// indexed entry

interface IndexedEntry {
	entry: CatalogModel;
	provider: ModelsDevCatalog[string];
}

// indexed map

type IndexedMap = Map<string, IndexedEntry | null>;

// STATE -----------------------------------------------------------------------

const indexByCatalog = new WeakMap<ModelsDevCatalog, IndexedMap>();

const indexByProvider = new WeakMap<
	ModelsDevCatalog,
	Map<string, IndexedMap>
>();

// HELPERS ---------------------------------------------------------------------

// below

function below(value: number, ceiling: number | undefined): boolean {
	if (ceiling === undefined) return true;
	if (!Number.isFinite(ceiling)) return true;

	return value < ceiling;
}

// anthropic sdk

function usesAnthropicSdk(npm: string | undefined): boolean {
	return typeof npm === "string" && npm.toLowerCase().includes("anthropic");
}

// cache priced

function isCachePriced(entry: CatalogModel): boolean {
	const cost = entry.cost;
	if (!cost) return false;

	const read = cost.cache_read;
	const write = cost.cache_write;
	const readDiscounted = isPositive(read) && below(read, cost.input);
	const writePriced = isPositive(write);

	return readDiscounted || writePriced;
}

// prefix match

function prefixMatch(
	index: IndexedMap,
	modelId: string,
): IndexedEntry | undefined {
	let best: IndexedEntry | undefined;
	let bestLength = 0;

	for (const [candidate, value] of index) {
		if (!value) continue;
		if (candidate.length <= bestLength) continue;
		if (!modelId.startsWith(candidate)) continue;

		const next = modelId[candidate.length];
		if (next !== undefined && next !== "-") continue;

		best = value;
		bestLength = candidate.length;
	}

	return best;
}

// lookup

function lookup(index: IndexedMap, modelId: string): IndexedEntry | undefined {
	const key = normalizeModelId(modelId);

	return index.get(key) ?? prefixMatch(index, key) ?? undefined;
}

// provider key

function providerKey(providerId: string): string {
	return providerId
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "");
}

// provider index

function providerIndex(
	catalog: ModelsDevCatalog,
	providerId: string,
): IndexedMap | undefined {
	const key = providerKey(providerId);
	if (!key) return undefined;

	let indexes = indexByProvider.get(catalog);
	if (!indexes) {
		indexes = new Map();
		indexByProvider.set(catalog, indexes);
	}

	const cached = indexes.get(key);
	if (cached) return cached;

	const provider = Object.entries(catalog).find(([id, entry]) => {
		return (
			providerKey(id) === key ||
			(typeof entry.id === "string" && providerKey(entry.id) === key) ||
			(typeof entry.name === "string" && providerKey(entry.name) === key)
		);
	})?.[1];
	if (!provider) return undefined;

	const index: IndexedMap = new Map();
	for (const [id, entry] of Object.entries(provider.models ?? {})) {
		const modelKey = normalizeModelId(id);
		if (modelKey && !index.has(modelKey))
			index.set(modelKey, { entry, provider });
	}

	indexes.set(key, index);

	return index;
}

// catalog index

function catalogIndex(catalog: ModelsDevCatalog): IndexedMap {
	const cached = indexByCatalog.get(catalog);
	if (cached) return cached;

	const index: IndexedMap = new Map();

	for (const provider of Object.values(catalog)) {
		for (const [id, entry] of Object.entries(provider.models ?? {})) {
			const key = normalizeModelId(id);
			const existing = index.get(key);
			if (key && existing === undefined) index.set(key, { entry, provider });
			else if (key && existing !== entry) index.set(key, null);
		}
	}

	indexByCatalog.set(catalog, index);

	return index;
}

// HINTS -----------------------------------------------------------------------

export function modelsDevCacheHint(
	catalog: ModelsDevCatalog | undefined,
	modelId: string,
	providerId?: string,
): ModelsDevCacheHint {
	if (!catalog) return { cachePriced: false };

	const index = providerId ? providerIndex(catalog, providerId) : undefined;
	const found = lookup(index ?? catalogIndex(catalog), modelId);
	if (!found) return { cachePriced: false };

	const native = usesAnthropicSdk(found.provider.npm);
	const explicit =
		native ||
		requiresExplicitCache({
			id: modelId,
			...(found.entry.family ? { family: found.entry.family } : {}),
		});

	return {
		...(explicit ? { cacheControlFormat: "anthropic" as const } : {}),
		cachePriced: isCachePriced(found.entry),
	};
}
