// CUSTOM PROVIDER -------------------------------------------------------------

import { readFile } from "node:fs/promises";

import {
	fetchModelsDevCatalog as fetchModelsDevCatalogFromApi,
	findModelsDevModelForProvider,
	type Model,
	type ModelCost,
	type ModelsDevCatalog,
	normalizeModelId,
	type ThinkingLevelMap,
} from "@huranth/gama-ai";
import { positiveNumber } from "@huranth/gama-ai/utils/number";

import { writeFileAtomicSync } from "../utils/atomic-write.ts";
import { readBodyWithin } from "../utils/body-limit.ts";
import { asRecord, stripJsonComments } from "../utils/json.ts";
import { PRIVATE_FILE_MODE } from "../utils/mode.ts";
import { stripBom } from "../utils/text.ts";
import { modelsDevCacheHint } from "./cache/models-dev.ts";
import { mapThinkingLevels, THINKING_LEVEL_OPTIONS } from "./defaults.ts";
import { getModelsDevCatalog } from "./models-dev.ts";

export type { ModelsDevCatalog } from "@huranth/gama-ai";

// TYPES -----------------------------------------------------------------------

export interface EndpointModel {
	id: string;
	name: string;
	cost?: ModelCost;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	thinkingLevelMap?: ThinkingLevelMap;
	input: ("text" | "image")[];
}

// resolved model

export interface ResolvedModel {
	id: string;
	name: string;
	cost?: ModelCost;
	contextWindow: number;
	maxTokens: number;
	reasoning: boolean;
	thinkingLevelMap?: ThinkingLevelMap;
	input: ("text" | "image")[];
	cacheControlFormat?: "anthropic" | "none";
	cachePriced: boolean;
}

// models options

export interface FetchModelsOptions {
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
	timeoutMs?: number;
	headers?: Record<string, string>;
	maxBytes?: number;
}

// json file

interface ModelsJsonFile {
	providers?: Record<string, unknown>;
}

// catalog model

type CatalogModel = NonNullable<ModelsDevCatalog[string]["models"]>[string];

// DEFAULTS --------------------------------------------------------------------

export const MODEL_METADATA_DEFAULTS = {
	contextWindow: 128_000,
	maxTokens: 16_384,
} as const;

export const DEFAULT_CONTEXT_WINDOW = MODEL_METADATA_DEFAULTS.contextWindow;

export const DEFAULT_MAX_TOKENS = MODEL_METADATA_DEFAULTS.maxTokens;

const DEFAULT_ENDPOINT_TIMEOUT_MS = 10_000;

const DEFAULT_ENDPOINT_MAX_BYTES = 8 * 1024 * 1024;

const MODELS_FILE_MODE = PRIVATE_FILE_MODE;

const ERROR_DETAIL_MAX_BYTES = 200;

const ERROR_DETAIL_MAX_CHARS = 200;

export const BASE_URL_REQUIRED_MESSAGE = "Base URL required";

const TOKENS_PER_MILLION = 1_000_000;

export const NO_PRICE: ModelCost = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
};

export const CUSTOM_PROVIDER_API = "openai-completions";

// has auth

function hasAuthorization(headers: Record<string, string>): boolean {
	return Object.keys(headers).some(
		(name) => name.toLowerCase() === "authorization",
	);
}

// cost rate

function readCostRate(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value >= 0)
		return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed) && parsed >= 0) return parsed;
	}
	return undefined;
}

// token rate

function readTokenRate(value: unknown): number | undefined {
	const rate = readCostRate(value);
	return rate !== undefined && rate > 0
		? rate * TOKENS_PER_MILLION
		: undefined;
}

// HELPERS ---------------------------------------------------------------------

function toModelCost(prices: {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}): ModelCost | undefined {
	if (prices.input === undefined && prices.output === undefined)
		return undefined;
	const base = prices.input ?? 0;
	return {
		input: base,
		output: prices.output ?? 0,
		cacheRead: prices.cacheRead ?? base,
		cacheWrite: prices.cacheWrite ?? base,
	};
}

// READER ----------------------------------------------------------------------

function readPricingCost(
	pricing: Record<string, unknown> | undefined,
): ModelCost | undefined {
	if (!pricing) return undefined;
	return toModelCost({
		input: readCostRate(pricing.input_usd_per_1m),
		output: readCostRate(pricing.output_usd_per_1m),
		cacheRead: readCostRate(pricing.cache_read_usd_per_1m),
		cacheWrite: readCostRate(pricing.cache_write_usd_per_1m),
	});
}

// token cost

function readTokenCost(
	record: Record<string, unknown> | undefined,
): ModelCost | undefined {
	if (!record) return undefined;
	return toModelCost({
		input: readTokenRate(record.prompt ?? record.input_cost_per_token),
		output: readTokenRate(record.completion ?? record.output_cost_per_token),
		cacheRead: readTokenRate(
			record.input_cache_read ?? record.cache_read_input_token_cost,
		),
		cacheWrite: readTokenRate(
			record.input_cache_write ?? record.cache_creation_input_token_cost,
		),
	});
}

// endpoint cost

function readEndpointCost(
	entry: Record<string, unknown>,
): ModelCost | undefined {
	const pricing = asRecord(entry.pricing);
	return (
		readPricingCost(pricing) ?? readTokenCost(pricing) ?? readTokenCost(entry)
	);
}

// dev cost

function readDevCost(entry: CatalogModel | undefined): ModelCost | undefined {
	const cost = entry?.cost;
	if (!cost) return undefined;
	return toModelCost({
		input: readCostRate(cost.input),
		output: readCostRate(cost.output),
		cacheRead: readCostRate(cost.cache_read),
		cacheWrite: readCostRate(cost.cache_write),
	});
}

// known cost

function knownCost(cost: ModelCost | undefined): ModelCost | undefined {
	return cost && (cost.input > 0 || cost.output > 0) ? cost : undefined;
}

// shared reasoning

function sharedReasoning(
	entries: readonly CatalogModel[],
): boolean | undefined {
	let value: boolean | undefined;
	for (const entry of entries) {
		if (typeof entry.reasoning !== "boolean") continue;
		if (value === undefined) value = entry.reasoning;
		else if (value !== entry.reasoning) return undefined;
	}
	return value;
}

// reasoning metadata

function readReasoningMetadata(value: unknown): {
	reasoning?: boolean;
	thinkingLevelMap?: ThinkingLevelMap;
} {
	if (typeof value === "boolean") return { reasoning: value };
	const record = asRecord(value);
	if (!record) return {};

	const efforts = Array.isArray(record.efforts) ? record.efforts : undefined;
	const supported = new Map<string, string>();
	for (const effort of efforts ?? []) {
		if (typeof effort !== "string") continue;
		const name = effort.trim().toLowerCase();
		const level = THINKING_LEVEL_OPTIONS.find((entry) => entry === name);
		if (level !== undefined && level !== "off") supported.set(level, effort);
	}
	const thinkingLevelMap = mapThinkingLevels((level) => {
		if (level === "off") {
			if (record.can_disable === true) return "none";
			if (record.can_disable === false) return null;
			return undefined;
		}
		if (!efforts) return undefined;
		return supported.get(level) ?? null;
	});
	return { reasoning: true, thinkingLevelMap };
}

// image modality

function hasImageModality(value: unknown): boolean {
	return (
		Array.isArray(value) &&
		value.some(
			(entry) => typeof entry === "string" && entry.includes("image"),
		)
	);
}

// first positive

function firstPositive(...values: unknown[]): number | undefined {
	for (const value of values) {
		const number = positiveNumber(value);
		if (number !== undefined) return number;
	}

	return undefined;
}

// first number

function firstNumber(...values: unknown[]): number | undefined {
	for (const value of values) {
		const candidate = typeof value === "string" ? Number(value) : value;
		const positive = positiveNumber(candidate);
		if (positive !== undefined) return Math.floor(positive);
	}

	return undefined;
}

// READER ----------------------------------------------------------------------

export function readEndpointModelMetadata(
	entry: Record<string, unknown>,
): Omit<EndpointModel, "id" | "name"> {
	const topProvider =
		asRecord(entry.top_provider) ?? asRecord(entry.topProvider);
	const limits = asRecord(entry.limits);
	const meta = asRecord(entry.meta);
	const architecture = asRecord(entry.architecture);
	const cost = readEndpointCost(entry);
	const reasoningMetadata = readReasoningMetadata(entry.reasoning);
	const reasoning =
		reasoningMetadata.reasoning ??
		(typeof entry.supports_reasoning === "boolean"
			? entry.supports_reasoning
			: undefined);
	const supportsImages =
		hasImageModality(entry.input_modalities) ||
		hasImageModality(architecture?.input_modalities);

	return {
		...(cost ? { cost } : {}),
		contextWindow: firstNumber(
			entry.context_length,
			entry.context_window,
			entry.contextWindow,
			entry.max_model_len,
			entry.max_context_length,
			topProvider?.context_length,
			limits?.context,
			meta?.n_ctx_train,
		),
		maxTokens: firstNumber(
			entry.max_output_tokens,
			entry.max_completion_tokens,
			entry.max_tokens,
			entry.maxTokens,
			topProvider?.max_completion_tokens,
			limits?.output,
		),
		reasoning,
		...(reasoningMetadata.thinkingLevelMap
			? { thinkingLevelMap: reasoningMetadata.thinkingLevelMap }
			: {}),
		input: supportsImages ? ["text", "image"] : ["text"],
	};
}

// models config

async function readModelsConfig(
	modelsPath: string,
): Promise<ModelsJsonFile | undefined> {
	try {
		const content = await readFile(modelsPath, "utf-8");
		const parsed = JSON.parse(stripJsonComments(stripBom(content)));
		return asRecord(parsed) ? (parsed as ModelsJsonFile) : {};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return undefined;
	}
}

// unreachable

function unreachable(url: string): Error {
	return new Error(`Unreachable: ${url}`);
}

// response text

async function readResponseText(
	response: Response,
	maxBytes: number,
): Promise<string> {
	const result = await readBodyWithin(response, maxBytes);
	if (!result.ok) throw new Error("Response too large");

	return new TextDecoder().decode(result.bytes);
}

// WRITER ----------------------------------------------------------------------

function writeModelsConfig(modelsPath: string, config: ModelsJsonFile): void {
	writeFileAtomicSync(
		modelsPath,
		`${JSON.stringify(config, null, 2)}\n`,
		MODELS_FILE_MODE,
	);
}

// SETTINGS --------------------------------------------------------------------

export async function saveCustomProviderModels(
	modelsPath: string,
	providerId: string,
	definition: Record<string, unknown>,
): Promise<void> {
	const config = (await readModelsConfig(modelsPath)) ?? {};
	config.providers = { ...(config.providers ?? {}), [providerId]: definition };
	writeModelsConfig(modelsPath, config);
}

// custom provider

export async function deleteCustomProvider(
	modelsPath: string,
	providerId: string,
): Promise<boolean> {
	const config = await readModelsConfig(modelsPath);
	const providers = config?.providers;
	if (!providers || !(providerId in providers)) return false;
	delete providers[providerId];
	writeModelsConfig(modelsPath, config);
	return true;
}

// base url

export async function saveProviderBaseUrl(
	modelsPath: string,
	providerId: string,
	baseUrl: string,
): Promise<void> {
	const config = (await readModelsConfig(modelsPath)) ?? {};
	const providers = { ...(config.providers ?? {}) };
	const existing = asRecord(providers[providerId]) ?? {};
	providers[providerId] = { ...existing, baseUrl };
	config.providers = providers;
	writeModelsConfig(modelsPath, config);
}

// base url

export function normalizeBaseUrl(raw: string): string {
	let value = raw.trim().replace(/^["']+|["']+$/g, "");
	if (!value) return "";
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;
	value = value.replace(/\/+$/g, "");
	value = value.replace(/\/models$/i, "");
	return value;
}

// provider id

export function deriveProviderId(baseUrl: string): string {
	let host = "";
	try {
		host = new URL(baseUrl).hostname;
	} catch {
		// bad url
		host = baseUrl;
	}
	const labels = host
		.toLowerCase()
		.split(".")
		.filter(
			(label) => label.length > 0 && label !== "api" && label !== "www",
		);
	if (labels.length > 1) labels.pop();
	const id = labels
		.join("-")
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "");
	return id || "custom";
}

// model override

export async function saveModelOverride(
	modelsPath: string,
	providerId: string,
	modelId: string,
	override: Record<string, unknown>,
): Promise<void> {
	for (const field of ["contextWindow", "maxTokens"] as const) {
		const value = override[field];
		if (
			value !== undefined &&
			(typeof value !== "number" ||
				!Number.isSafeInteger(value) ||
				value <= 0)
		) {
			throw new Error(`Invalid value: ${field}`);
		}
	}
	const config = (await readModelsConfig(modelsPath)) ?? {};
	const providers = { ...(config.providers ?? {}) };
	const existing = asRecord(providers[providerId]) ?? {};
	const modelOverrides = { ...(asRecord(existing.modelOverrides) ?? {}) };
	const existingOverride = asRecord(modelOverrides[modelId]) ?? {};
	modelOverrides[modelId] = { ...existingOverride, ...override };
	providers[providerId] = { ...existing, modelOverrides };
	config.providers = providers;
	writeModelsConfig(modelsPath, config);
}

// provider id

export function uniqueProviderId(
	base: string,
	existing: Iterable<string>,
): string {
	const taken = new Set(existing);
	if (!taken.has(base)) return base;
	for (let suffix = 2; ; suffix++) {
		const candidate = `${base}-${suffix}`;
		if (!taken.has(candidate)) return candidate;
	}
}

// entry id

function entryId(entry: unknown): string | undefined {
	if (typeof entry === "string") return entry.trim() || undefined;
	const record = asRecord(entry);
	if (!record) return undefined;
	for (const key of ["id", "name", "model"]) {
		const value = record[key];
		if (typeof value === "string" && value.trim() !== "") return value.trim();
	}
	return undefined;
}

// model entries

function modelEntries(payload: unknown): unknown[] {
	if (Array.isArray(payload)) return payload;
	const record = asRecord(payload);
	if (!record) return [];
	if (Array.isArray(record.data)) return record.data;
	if (Array.isArray(record.models)) return record.models;
	const data = asRecord(record.data);
	if (data && Array.isArray(data.models)) return data.models;
	return [];
}

// models payload

export function parseModelsPayload(payload: unknown): EndpointModel[] {
	const models: EndpointModel[] = [];
	const seen = new Set<string>();
	for (const entry of modelEntries(payload)) {
		const id = entryId(entry);
		if (!id || seen.has(id)) continue;
		seen.add(id);
		const record = asRecord(entry);
		const metadata: Omit<EndpointModel, "id" | "name"> = record
			? readEndpointModelMetadata(record)
			: { input: ["text"] };
		const name =
			record && typeof record.name === "string" && record.name.trim() !== ""
				? record.name.trim()
				: id;
		models.push({ id, name, ...metadata });
	}
	return models;
}

// dev catalog

export async function fetchModelsDevCatalog(
	options: FetchModelsOptions = {},
): Promise<ModelsDevCatalog | undefined> {
	if (options.fetchImpl) {
		return fetchModelsDevCatalogFromApi({
			fetchImpl: options.fetchImpl,
			signal: options.signal,
			timeoutMs: options.timeoutMs,
		});
	}
	return getModelsDevCatalog({ signal: options.signal });
}

// provider model

export async function rememberCustomProviderModel(
	modelsPath: string,
	model: {
		provider: string;
		id: string;
		name: string;
		input: readonly string[];
		cost: unknown;
		reasoning: boolean;
		thinkingLevelMap?: ThinkingLevelMap;
		contextWindow: number;
		maxTokens: number;
	},
): Promise<"added" | "already-known" | "not-custom"> {
	if (!model.provider.trim() || !model.id.trim()) return "not-custom";
	const config = await readModelsConfig(modelsPath);
	if (!config) return "not-custom";
	const providers = { ...(config.providers ?? {}) };
	const existing = asRecord(providers[model.provider]);
	if (!existing) return "not-custom";
	const models = Array.isArray(existing.models) ? [...existing.models] : [];
	if (models.some((entry) => asRecord(entry)?.id === model.id))
		return "already-known";
	const input = model.input.filter(
		(modality) => modality === "text" || modality === "image",
	);
	const cost =
		model.cost && typeof model.cost === "object" && !Array.isArray(model.cost)
			? { ...model.cost }
			: { ...NO_PRICE };
	models.push({
		id: model.id,
		name: model.name.trim() || model.id,
		input: input.length > 0 ? input : ["text"],
		cost,
		reasoning: model.reasoning,
		...(model.thinkingLevelMap
			? { thinkingLevelMap: model.thinkingLevelMap }
			: {}),
		...(Number.isFinite(model.contextWindow) && model.contextWindow > 0
			? { contextWindow: model.contextWindow }
			: {}),
		...(Number.isFinite(model.maxTokens) && model.maxTokens > 0
			? { maxTokens: model.maxTokens }
			: {}),
	});
	providers[model.provider] = { ...existing, models };
	config.providers = providers;
	writeModelsConfig(modelsPath, config);
	return "added";
}

// FETCH -----------------------------------------------------------------------

export async function fetchEndpointModels(
	baseUrl: string,
	apiKey: string,
	options: FetchModelsOptions = {},
): Promise<EndpointModel[]> {
	const normalized = normalizeBaseUrl(baseUrl);
	if (!normalized) throw new Error(BASE_URL_REQUIRED_MESSAGE);
	const fetchImpl = options.fetchImpl ?? fetch;
	const timeoutMs = options.timeoutMs ?? DEFAULT_ENDPOINT_TIMEOUT_MS;
	const maxBytes = options.maxBytes ?? DEFAULT_ENDPOINT_MAX_BYTES;
	let signal = options.signal;
	if (timeoutMs > 0) {
		const timeoutSignal = AbortSignal.timeout(timeoutMs);
		signal = options.signal
			? AbortSignal.any([options.signal, timeoutSignal])
			: timeoutSignal;
	}
	const candidates = [`${normalized}/models`];
	let origin: URL | undefined;

	try {
		origin = new URL(normalized);
	} catch {
		// bad data
	}

	const isOrigin =
		origin && (origin.pathname === "" || origin.pathname === "/");
	if (isOrigin) candidates.push(`${normalized}/v1/models`);

	let lastError: Error | undefined;

	for (const url of candidates) {
		let response: Response;
		try {
			const headers: Record<string, string> = {
				Accept: "application/json",
				...options.headers,
			};
			if (!hasAuthorization(headers))
				headers.Authorization = `Bearer ${apiKey}`;
			response = await fetchImpl(url, {
				method: "GET",
				headers,
				signal,
			});
		} catch (error) {
			if (options.signal?.aborted) throw error;
			lastError =
				signal?.aborted && timeoutMs > 0
					? new Error(`Timed out: ${url}`)
					: unreachable(url);
			continue;
		}
		if (!response.ok) {
			const detail = (
				await readResponseText(response, ERROR_DETAIL_MAX_BYTES).catch(
					() => {
						// no detail
						return "";
					},
				)
			)
				.trim()
				.slice(0, ERROR_DETAIL_MAX_CHARS);
			lastError = new Error(
				`HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
			);
			continue;
		}
		let text: string;
		try {
			text = await readResponseText(response, maxBytes);
		} catch (error) {
			lastError =
				error instanceof Error && /too large/i.test(error.message)
					? new Error(`Response too large: ${url}`)
					: unreachable(url);
			continue;
		}
		let payload: unknown;
		try {
			payload = JSON.parse(text);
		} catch {
			// bad json
			lastError = new Error(`Invalid JSON: ${url}`);
			continue;
		}
		const models = parseModelsPayload(payload);
		if (models.length > 0) return models;

		lastError = new Error(`No models: ${url}`);
	}

	throw lastError ?? new Error("Model fetch failed");
}

// resolve models

export function resolveModels(
	models: readonly EndpointModel[],
	builtinModels: readonly Model<any>[] = [],
	modelsDev?: ModelsDevCatalog,
	providerId?: string,
): ResolvedModel[] {
	const builtinById = new Map<string, Model<any>>();
	for (const model of builtinModels) {
		const key = model.id.toLowerCase();
		if (!builtinById.has(key)) builtinById.set(key, model);
	}
	const devById = new Map<string, CatalogModel[]>();
	for (const provider of Object.values(modelsDev ?? {})) {
		for (const [id, entry] of Object.entries(provider.models ?? {})) {
			const key = normalizeModelId(id);
			const entries = devById.get(key);
			if (!entries) devById.set(key, [entry]);
			else if (!entries.includes(entry)) entries.push(entry);
		}
	}
	return models.map((model) => {
		const builtin = builtinById.get(model.id.toLowerCase());
		const fallback = devById.get(normalizeModelId(model.id));
		const providerDev = providerId
			? findModelsDevModelForProvider(modelsDev, providerId, model.id)
			: undefined;
		const dev =
			providerDev ?? (fallback?.length === 1 ? fallback[0] : undefined);
		const devReasoning = fallback ? sharedReasoning(fallback) : undefined;
		const cache = modelsDevCacheHint(modelsDev, model.id, providerId);
		const cost =
			knownCost(model.cost) ?? knownCost(builtin?.cost) ?? readDevCost(dev);
		const contextWindow =
			firstPositive(
				model.contextWindow,
				dev?.limit?.context,
				builtin?.contextWindow,
			) ?? DEFAULT_CONTEXT_WINDOW;
		const maxTokens =
			firstPositive(
				model.maxTokens,
				dev?.limit?.output,
				builtin?.maxTokens,
			) ?? Math.min(DEFAULT_MAX_TOKENS, contextWindow);
		const devInput = dev?.modalities?.input;
		const devImages = Array.isArray(devInput) && devInput.includes("image");
		const input: ("text" | "image")[] =
			model.input.includes("image") || devImages
				? ["text", "image"]
				: ["text"];

		return {
			id: model.id,
			name: model.name,
			...(cost ? { cost } : {}),
			contextWindow,
			maxTokens,
			reasoning:
				model.reasoning ??
				dev?.reasoning ??
				devReasoning ??
				builtin?.reasoning ??
				false,
			thinkingLevelMap: model.thinkingLevelMap ?? builtin?.thinkingLevelMap,
			input: [...input],
			...(cache.cacheControlFormat
				? { cacheControlFormat: cache.cacheControlFormat }
				: {}),
			cachePriced: cache.cachePriced,
		};
	});
}
