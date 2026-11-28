// REGISTRY --------------------------------------------------------------------

import { defaultProviderAuthContext as defaultAuthContext } from "./auth/context.ts";
import { InMemoryCredentialStore } from "./auth/credential-store.ts";
import {
	type AuthResolutionOverrides,
	ModelsError,
	readCredential,
	resolveProviderAuth,
} from "./auth/resolve.ts";
import type {
	AuthCheck,
	AuthContext,
	AuthOperationOptions,
	AuthResult,
	Credential,
	CredentialStore,
	ProviderAuth,
} from "./auth/types.ts";
import {
	InMemoryModelsStore,
	type ModelsStore,
	type ModelsStoreEntry,
} from "./registry-store.ts";
import type {
	AnyModel,
	Api,
	ApiStreamOptions,
	AssistantImages,
	AssistantMessage,
	ClassifierApi,
	ClassifierContext,
	ClassifierModel,
	ClassifierOptions,
	ClassifierResult,
	Context,
	DeferredCancelOptions,
	DeferredFetchOptions,
	DeferredHandle,
	ImageApi,
	ImageModel,
	ImagesContext,
	ImagesOptions,
	Model,
	ModelThinkingLevel,
	ModelType,
	ModelTypeMap,
	ProviderClassifier,
	ProviderHeaders,
	ProviderImages,
	ProviderRequestOptions,
	ProviderStreams,
	ReplyStream,
	SimpleStreamOptions,
	TranscriptContext,
	Usage,
} from "./types.ts";
import { operationSignal, raceWithAbortSignal } from "./utils/abort.ts";
import {
	assertChatModel,
	assertClassifierModel,
	assertImageModel,
	classifierErrorResult,
	getModelType,
	imageErrorResult,
	isModelType,
} from "./utils/model-operations.ts";
import { normalizeContext } from "./utils/transcript.ts";
import { lazyStream } from "./wire/lazy.ts";

export { ModelsError, type ModelsErrorCode } from "./auth/resolve.ts";

export { getModelType, isModelType } from "./utils/model-operations.ts";

// REFRESH ---------------------------------------------------------------------

export interface ModelsPublication {
	persist?: ModelsStoreEntry | null;
	update?: () => void;
}

// models context

export interface RefreshModelsContext {
	credential?: Credential;
	stored?: Readonly<ModelsStoreEntry>;
	publish(publication: ModelsPublication): Promise<boolean>;
	allowNetwork: boolean;
	force?: boolean;
	signal: AbortSignal;
}

// refresh options

export interface ModelsRefreshOptions {
	allowNetwork?: boolean;
	providers?: readonly string[];
	force?: boolean;
	signal?: AbortSignal;
}

// refresh result

export interface ModelsRefreshResult {
	aborted: boolean;
	errors: ReadonlyMap<string, Error>;
}

// request transforms

export interface ModelsRequestTransforms {
	transformHeaders?: (
		headers: ProviderHeaders,
	) => ProviderHeaders | Promise<ProviderHeaders>;
}

// api stream

export type ModelsApiStreamOptions<TApi extends Api> = ApiStreamOptions<TApi> &
	ModelsRequestTransforms;

// simple stream

export type ModelsSimpleStreamOptions = SimpleStreamOptions &
	ModelsRequestTransforms;

// fetch options

export type ModelsDeferredFetchOptions = DeferredFetchOptions &
	ModelsRequestTransforms;

// cancel options

export type ModelsDeferredCancelOptions = DeferredCancelOptions &
	ModelsRequestTransforms;

// images options

export type ModelsImagesOptions = ImagesOptions & ModelsRequestTransforms;

// classifier options

export type ModelsClassifierOptions = ClassifierOptions &
	ModelsRequestTransforms;

// provider model

type ProviderModel<TApi extends Api> =
	| Model<TApi>
	| ImageModel<ImageApi>
	| ClassifierModel<ClassifierApi>;

// CONTRACTS -------------------------------------------------------------------

export interface Provider<TApi extends Api = Api> {
	readonly id: string;
	readonly name: string;

	readonly baseUrl?: string;
	readonly headers?: ProviderHeaders;

	readonly auth: ProviderAuth;

	getModels(): readonly Model<TApi>[];

	getAllModels?(): readonly ProviderModel<TApi>[];

	refreshModels?(context: RefreshModelsContext): Promise<void>;

	filterModels?(
		models: readonly Model<TApi>[],
		credential: Credential | undefined,
	): readonly Model<TApi>[];

	filterAllModels?(
		models: readonly ProviderModel<TApi>[],
		credential: Credential | undefined,
	): readonly ProviderModel<TApi>[];

	stream<T extends TApi>(
		model: Model<T>,
		context: TranscriptContext,
		options?: ApiStreamOptions<T>,
	): ReplyStream;

	streamSimple(
		model: Model<TApi>,
		context: TranscriptContext,
		options?: SimpleStreamOptions,
	): ReplyStream;
	fetchDeferred?(
		model: Model<TApi>,
		handle: DeferredHandle,
		options?: DeferredFetchOptions,
	): ReplyStream;
	cancelDeferred?(
		model: Model<TApi>,
		handle: DeferredHandle,
		options?: DeferredCancelOptions,
	): Promise<void>;

	generateImages?(
		model: ImageModel<ImageApi>,
		context: ImagesContext,
		options?: ImagesOptions,
	): Promise<AssistantImages>;

	classify?(
		model: ClassifierModel<ClassifierApi>,
		context: ClassifierContext,
		options?: ClassifierOptions,
	): Promise<ClassifierResult>;
}

// models

export interface Models {
	getProviders(): readonly Provider[];
	getProvider(id: string): Provider | undefined;

	getModels(provider?: string): readonly Model<Api>[];

	getModel(provider: string, id: string): Model<Api> | undefined;

	getModelsOfType<TType extends ModelType>(
		type: TType,
		provider?: string,
	): readonly ModelTypeMap[TType][];

	getModelOfType<TType extends ModelType>(
		type: TType,
		provider: string,
		id: string,
	): ModelTypeMap[TType] | undefined;

	getAllModels(provider?: string): readonly AnyModel[];

	refresh(options?: ModelsRefreshOptions): Promise<ModelsRefreshResult>;

	checkAuth(
		providerId: string,
		options?: AuthOperationOptions,
	): Promise<AuthCheck | undefined>;

	getAvailable(
		providerId?: string,
		options?: AuthOperationOptions,
	): Promise<readonly Model<Api>[]>;

	getAvailableOfType<TType extends ModelType>(
		type: TType,
		providerId?: string,
		options?: AuthOperationOptions,
	): Promise<readonly ModelTypeMap[TType][]>;

	getAllAvailable(
		providerId?: string,
		options?: AuthOperationOptions,
	): Promise<readonly AnyModel[]>;

	getAuth(
		providerId: string,
		overrides?: AuthResolutionOverrides,
	): Promise<AuthResult | undefined>;
	getAuth(
		model: AnyModel,
		overrides?: AuthResolutionOverrides,
	): Promise<AuthResult | undefined>;

	stream<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: ModelsApiStreamOptions<TApi>,
	): ReplyStream;

	complete<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: ModelsApiStreamOptions<TApi>,
	): Promise<AssistantMessage>;

	streamSimple(
		model: Model<Api>,
		context: Context,
		options?: ModelsSimpleStreamOptions,
	): ReplyStream;
	completeSimple(
		model: Model<Api>,
		context: Context,
		options?: ModelsSimpleStreamOptions,
	): Promise<AssistantMessage>;
	streamDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredFetchOptions,
	): ReplyStream;
	fetchDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredFetchOptions,
	): Promise<AssistantMessage>;
	cancelDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredCancelOptions,
	): Promise<void>;

	generateImages(
		model: ImageModel<ImageApi>,
		context: ImagesContext,
		options?: ModelsImagesOptions,
	): Promise<AssistantImages>;

	classify(
		model: ClassifierModel<ClassifierApi>,
		context: ClassifierContext,
		options?: ModelsClassifierOptions,
	): Promise<ClassifierResult>;
}

// mutable models

export interface MutableModels extends Models {
	setProvider(provider: Provider): void;
	deleteProvider(id: string): void;
	clearProviders(): void;
}

// models options

export interface CreateModelsOptions {
	credentials?: CredentialStore;
	modelsStore?: ModelsStore;
	authContext?: AuthContext;
	onModelError?: (providerId: string, error: Error) => void;
}

// provider options

export interface CreateProviderOptions<TApi extends Api = Api> {
	id: string;
	name?: string;
	baseUrl?: string;
	headers?: ProviderHeaders;
	auth: ProviderAuth;
	models: readonly ProviderModel<TApi>[];
	fetchModels?: (
		context: RefreshModelsContext,
	) => Promise<readonly ProviderModel<TApi>[]>;
	filterModels?: (
		models: readonly Model<TApi>[],
		credential: Credential | undefined,
	) => readonly Model<TApi>[];
	filterAllModels?: (
		models: readonly ProviderModel<TApi>[],
		credential: Credential | undefined,
	) => readonly ProviderModel<TApi>[];
	api?: ProviderStreams | Partial<Record<TApi, ProviderStreams>>;
	images?: Partial<Record<ImageApi, ProviderImages>>;
	classifiers?: Partial<Record<ClassifierApi, ProviderClassifier>>;
}

// CONSTANTS -------------------------------------------------------------------

const KNOWN_MODEL_TYPES: Record<ModelType, true> = {
	chat: true,
	image: true,
	classifier: true,
};

const PER_MILLION = 1_000_000;

const MODELS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const EXTENDED_THINKING_LEVELS: ModelThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

// HELPERS ---------------------------------------------------------------------

function unsupportedFeature(provider: string, feature: string): ModelsError {
	return new ModelsError(
		"provider",
		`Provider ${provider} does not support ${feature}`,
	);
}

// known type

function hasKnownModelType(model: AnyModel): boolean {
	return Object.hasOwn(KNOWN_MODEL_TYPES, getModelType(model));
}

// model types

function withKnownModelTypes(entry: ModelsStoreEntry): ModelsStoreEntry {
	return { ...entry, models: entry.models.filter(hasKnownModelType) };
}

// credential fingerprint

async function credentialFingerprint(
	providerId: string,
	credential: Credential | undefined,
): Promise<string> {
	const identity = credential?.key ?? "";
	const prefix = `${providerId.length}:${providerId}`;
	const input = `${prefix}:${identity.length}:${identity}`;
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(input),
	);

	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

// stored models

function usableStoredModels(
	entry: ModelsStoreEntry | undefined,
	credentialId: string,
	hasCredential: boolean,
	now: number,
): ModelsStoreEntry | undefined {
	if (!entry || entry.checkedAt === undefined) return undefined;
	if (now - entry.checkedAt > MODELS_MAX_AGE_MS) return undefined;
	if (entry.credentialId === undefined)
		return hasCredential ? undefined : entry;

	return entry.credentialId === credentialId ? entry : undefined;
}

// has api

export function hasApi<TApi extends Api>(
	model: AnyModel,
	api: TApi,
): model is Model<TApi> {
	return isModelType(model, "chat") && model.api === api;
}

// are equal

export function modelsAreEqual(
	a: AnyModel | null | undefined,
	b: AnyModel | null | undefined,
): boolean {
	if (!a || !b) return false;
	return (
		getModelType(a) === getModelType(b) &&
		a.id === b.id &&
		a.provider === b.provider
	);
}

// calculate cost

export function calculateCost(model: AnyModel, usage: Usage): Usage["cost"] {
	const inputTokens = usage.input + usage.cacheRead + usage.cacheWrite;
	let rates = model.cost;
	let matchedThreshold = -1;

	for (const tier of model.cost.tiers ?? []) {
		const aboveThreshold = inputTokens > tier.inputTokensAbove;
		const newerTier = tier.inputTokensAbove > matchedThreshold;

		if (aboveThreshold && newerTier) {
			rates = tier;
			matchedThreshold = tier.inputTokensAbove;
		}
	}

	const longWrite = Math.min(usage.cacheWrite, usage.cacheWrite1h ?? 0);
	const shortWrite = usage.cacheWrite - longWrite;

	usage.cost.input = (rates.input / PER_MILLION) * usage.input;
	usage.cost.output = (rates.output / PER_MILLION) * usage.output;
	usage.cost.cacheRead = (rates.cacheRead / PER_MILLION) * usage.cacheRead;

	usage.cost.cacheWrite =
		(rates.cacheWrite * shortWrite + rates.input * 2 * longWrite) /
		PER_MILLION;

	usage.cost.total =
		usage.cost.input +
		usage.cost.output +
		usage.cost.cacheRead +
		usage.cost.cacheWrite;

	return usage.cost;
}

// thinking levels

export function getSupportedThinkingLevels<TApi extends Api>(
	model: Model<TApi>,
): ModelThinkingLevel[] {
	if (!model.reasoning) return ["off"];

	return EXTENDED_THINKING_LEVELS.filter((level) => {
		const mapped = model.thinkingLevelMap?.[level];
		if (mapped === null) return false;
		if (level === "xhigh" || level === "max") return mapped !== undefined;
		return true;
	});
}

// merge headers

export function mergeHeaders(
	base: ProviderHeaders | undefined,
	override: ProviderHeaders | undefined,
): ProviderHeaders | undefined {
	if (!base && !override) return undefined;
	const merged = { ...base };
	for (const [name, value] of Object.entries(override ?? {})) {
		const lowerName = name.toLowerCase();
		for (const existingName of Object.keys(merged)) {
			if (existingName.toLowerCase() === lowerName)
				delete merged[existingName];
		}
		merged[name] = value;
	}
	return merged;
}

// thinking level

export function clampThinkingLevel<TApi extends Api>(
	model: Model<TApi>,
	level: ModelThinkingLevel,
): ModelThinkingLevel {
	const availableLevels = getSupportedThinkingLevels(model);
	if (availableLevels.includes(level)) return level;

	const requestedIndex = EXTENDED_THINKING_LEVELS.indexOf(level);
	if (requestedIndex === -1) return availableLevels[0] ?? "off";

	for (let i = requestedIndex; i < EXTENDED_THINKING_LEVELS.length; i++) {
		const candidate = EXTENDED_THINKING_LEVELS[i];

		if (availableLevels.includes(candidate)) return candidate;
	}

	for (let i = requestedIndex - 1; i >= 0; i--) {
		const candidate = EXTENDED_THINKING_LEVELS[i];

		if (availableLevels.includes(candidate)) return candidate;
	}

	return availableLevels[0] ?? "off";
}

// reasoning effort

export function resolveReasoningEffort<TApi extends Api>(
	model: Model<TApi>,
	level: ModelThinkingLevel | undefined,
): Exclude<ModelThinkingLevel, "off"> | undefined {
	const clamped = level ? clampThinkingLevel(model, level) : undefined;

	return clamped === "off" ? undefined : clamped;
}

// FACADES ---------------------------------------------------------------------

// bind operation

function bindOperation<
	TModel extends { api: string },
	TImplementation,
	TContext,
	TOptions,
	TResult,
>(
	implementations: Partial<Record<string, TImplementation>>,
	providerId: string,
	label: string,
	run: (
		implementation: TImplementation,
		model: TModel,
		context: TContext,
		options: TOptions | undefined,
	) => Promise<TResult>,
	fail: (model: TModel, error: ModelsError) => TResult,
): (model: TModel, context: TContext, options?: TOptions) => Promise<TResult> {
	return async (model, context, options) => {
		const implementation = implementations[model.api];

		if (!implementation) {
			return fail(
				model,
				new ModelsError(
					"provider",
					`Provider ${providerId} has no ${label} implementation for ` +
						`"${model.api}"`,
				),
			);
		}

		return run(implementation, model, context, options);
	};
}

export function createProvider<TApi extends Api = Api>(
	input: CreateProviderOptions<TApi>,
): Provider<TApi> {
	const single =
		input.api && typeof (input.api as ProviderStreams).stream === "function"
			? (input.api as ProviderStreams)
			: undefined;
	const byApi =
		single || !input.api
			? undefined
			: (input.api as Partial<Record<string, ProviderStreams>>);
	const images = input.images as
		| Partial<Record<string, ProviderImages>>
		| undefined;
	const classifiers = input.classifiers as
		| Partial<Record<string, ProviderClassifier>>
		| undefined;
	const streams = single
		? [single]
		: Object.values(byApi ?? {}).filter((entry) => entry !== undefined);
	const imageImplementations = Object.values(images ?? {}).filter(
		(entry) => entry !== undefined,
	);
	const classifierImplementations = Object.values(classifiers ?? {}).filter(
		(entry) => entry !== undefined,
	);
	if (
		streams.length === 0 &&
		imageImplementations.length === 0 &&
		classifierImplementations.length === 0
	) {
		throw new Error(`Missing provider api: ${input.id}`);
	}

	const baselineModels = input.models;
	let dynamicModels: readonly ProviderModel<TApi>[] = [];
	const fetchModels = input.fetchModels;
	const currentModels = (): readonly ProviderModel<TApi>[] => {
		const merged = [...baselineModels];

		for (const model of dynamicModels) {
			const sameModel = (entry: ProviderModel<TApi>) =>
				getModelType(entry) === getModelType(model) &&
				entry.id === model.id;
			const index = merged.findIndex(sameModel);

			if (index >= 0) merged[index] = model;
			else merged.push(model);
		}

		return merged;
	};
	const apiFor = (model: Model<Api>): ProviderStreams | undefined =>
		single ?? byApi?.[model.api];

	const dispatch = (
		model: Model<Api>,
		run: (streams: ProviderStreams) => ReplyStream,
	): ReplyStream => {
		const streams = apiFor(model);
		if (!streams) {
			return lazyStream(model, async () => {
				throw new ModelsError(
					"stream",
					`Provider ${input.id} has no API implementation for ` +
						`"${model.api}"`,
				);
			});
		}
		return run(streams);
	};

	const provider: Provider<TApi> = {
		id: input.id,
		name: input.name ?? input.id,
		baseUrl: input.baseUrl,
		headers: input.headers,
		auth: input.auth,
		getModels: () =>
			currentModels().filter((model): model is Model<TApi> =>
				isModelType(model, "chat"),
			),
		getAllModels: currentModels,
		refreshModels: fetchModels
			? async (context) => {
					if (context.stored) {
						const restored = context.stored.models
							.filter((model) => model.provider === input.id)
							.map((model) => model as ProviderModel<TApi>);
						if (
							!(await context.publish({
								update: () => {
									dynamicModels = restored;
								},
							}))
						) {
							return;
						}
					}
					if (!context.allowNetwork || context.signal.aborted) return;
					const fetched = await fetchModels(context);
					if (context.signal.aborted) return;
					const refreshed = fetched.filter(hasKnownModelType);
					await context.publish({
						persist: { models: refreshed, checkedAt: Date.now() },
						update: () => {
							dynamicModels = refreshed;
						},
					});
				}
			: undefined,
		filterModels: input.filterModels,
		filterAllModels: input.filterAllModels,
		stream: (model, context, options) =>
			dispatch(model, (streams) => streams.stream(model, context, options)),
		streamSimple: (model, context, options) =>
			dispatch(model, (streams) =>
				streams.streamSimple(model, context, options),
			),
	};

	if (streams.some((entry) => entry.fetchDeferred !== undefined)) {
		provider.fetchDeferred = (model, handle, options) =>
			lazyStream(model, async () => {
				const implementation = apiFor(model);

				if (!implementation?.fetchDeferred) {
					throw new ModelsError(
						"provider",
						`Provider ${input.id} does not support deferred responses ` +
							`for "${model.api}"`,
					);
				}
				return implementation.fetchDeferred(model, handle, options);
			});
	}

	if (streams.some((entry) => entry.cancelDeferred !== undefined)) {
		provider.cancelDeferred = async (model, handle, options) => {
			const implementation = apiFor(model);

			if (!implementation?.cancelDeferred) {
				throw new ModelsError(
					"provider",
					`Provider ${input.id} cannot cancel deferred responses for ` +
						`"${model.api}"`,
				);
			}
			await implementation.cancelDeferred(model, handle, options);
		};
	}

	if (images && imageImplementations.length > 0) {
		provider.generateImages = bindOperation(
			images,
			input.id,
			"image generation",
			(implementation, model, context, options) =>
				implementation.generateImages(model, context, options),
			(model, error) => imageErrorResult(model, error),
		);
	}

	if (classifiers && classifierImplementations.length > 0) {
		provider.classify = bindOperation(
			classifiers,
			input.id,
			"classifier",
			(implementation, model, context, options) =>
				implementation.classify(model, context, options),
			(model, error) => classifierErrorResult(model, error),
		);
	}

	return provider;
}

// IMPLEMENTATION --------------------------------------------------------------

export function createModels(options?: CreateModelsOptions): MutableModels {
	return new ModelsImpl(options);
}

// models impl

class ModelsImpl implements MutableModels {
	private providers = new Map<string, Provider>();
	private credentials: CredentialStore;
	private modelsStore: ModelsStore;
	private authContext: AuthContext;
	private onModelError?: (providerId: string, error: Error) => void;
	private refreshGenerations = new Map<string, number>();
	private refreshControllers = new Map<string, AbortController>();
	private publicationChains = new Map<string, Promise<unknown>>();

	constructor(options?: CreateModelsOptions) {
		this.credentials = options?.credentials ?? new InMemoryCredentialStore();
		this.modelsStore = options?.modelsStore ?? new InMemoryModelsStore();
		this.authContext = options?.authContext ?? defaultAuthContext();
		this.onModelError = options?.onModelError;
	}

	setProvider(provider: Provider): void {
		this.supersedeProviderRefresh(provider.id);
		this.providers.set(provider.id, provider);
	}

	deleteProvider(id: string): void {
		this.supersedeProviderRefresh(id);
		this.providers.delete(id);
	}

	clearProviders(): void {
		for (const id of new Set([
			...this.providers.keys(),
			...this.refreshControllers.keys(),
		])) {
			this.supersedeProviderRefresh(id);
		}
		this.providers.clear();
	}

	getProviders(): readonly Provider[] {
		return Array.from(this.providers.values());
	}

	getProvider(id: string): Provider | undefined {
		return this.providers.get(id);
	}

	getModels(provider?: string): readonly Model<Api>[] {
		return this.listModels(provider, (entry) => entry.getModels());
	}

	getAllModels(provider?: string): readonly AnyModel[] {
		return this.listModels(
			provider,
			(entry) => entry.getAllModels?.() ?? entry.getModels(),
		);
	}

	// state ----------------------------------------------------------------------

	private listModels<TModel>(
		provider: string | undefined,
		read: (entry: Provider) => readonly TModel[],
	): readonly TModel[] {
		if (provider !== undefined) {
			const entry = this.providers.get(provider);
			if (!entry) return [];

			try {
				return read(entry);
			} catch (error) {
				this.reportModelError(provider, error);
				return [];
			}
		}

		const models: TModel[] = [];

		for (const entry of this.providers.values()) {
			try {
				models.push(...read(entry));
			} catch (error) {
				this.reportModelError(entry.id, error);
			}
		}

		return models;
	}

	private reportModelError(providerId: string, error: unknown): void {
		const normalized =
			error instanceof Error ? error : new Error(String(error));
		this.onModelError?.(providerId, normalized);
	}

	getModelsOfType<TType extends ModelType>(
		type: TType,
		provider?: string,
	): readonly ModelTypeMap[TType][] {
		return this.getAllModels(provider).filter(
			(model): model is ModelTypeMap[TType] => isModelType(model, type),
		);
	}

	getModel(provider: string, id: string): Model<Api> | undefined {
		return this.getModels(provider).find((model) => model.id === id);
	}

	getModelOfType<TType extends ModelType>(
		type: TType,
		provider: string,
		id: string,
	): ModelTypeMap[TType] | undefined {
		return this.getModelsOfType(type, provider).find(
			(model) => model.id === id,
		);
	}

	// refresh --------------------------------------------------------------------

	private supersedeProviderRefresh(providerId: string): number {
		const generation = (this.refreshGenerations.get(providerId) ?? 0) + 1;
		this.refreshGenerations.set(providerId, generation);
		const previous = this.refreshControllers.get(providerId);
		if (previous) {
			this.refreshControllers.delete(providerId);
			previous.abort();
		}
		return generation;
	}

	private beginProviderRefresh(providerId: string): {
		generation: number;
		controller: AbortController;
	} {
		const generation = this.supersedeProviderRefresh(providerId);
		const controller = new AbortController();
		this.refreshControllers.set(providerId, controller);
		return { generation, controller };
	}

	private publishProviderModels(
		providerId: string,
		generation: number,
		signal: AbortSignal,
		publication: ModelsPublication,
		credentialId: string,
	): Promise<boolean> {
		const previous =
			this.publicationChains.get(providerId) ?? Promise.resolve();
		const isStale = () =>
			signal.aborted ||
			this.refreshGenerations.get(providerId) !== generation;

		const queued = (async () => {
			// previous failure
			await previous.catch(() => undefined);

			if (isStale()) return false;

			if (publication.persist === null) {
				await this.modelsStore.delete(providerId, { signal });
			} else if (publication.persist !== undefined) {
				const entry = structuredClone(publication.persist);
				entry.checkedAt ??= Date.now();
				entry.credentialId = credentialId;
				await this.modelsStore.write(providerId, entry, { signal });
			}

			if (isStale()) return false;

			publication.update?.();

			return true;
		})();
		// tail order
		const tail = queued.catch(() => undefined);
		this.publicationChains.set(providerId, tail);
		void tail.then(() => {
			if (this.publicationChains.get(providerId) === tail)
				this.publicationChains.delete(providerId);
		});
		return raceWithAbortSignal(queued, signal);
	}

	private async runProviderRefreshPhase(
		provider: Provider & Required<Pick<Provider, "refreshModels">>,
		credential: Credential | undefined,
		identity: Credential | undefined,
		allowNetwork: boolean,
		force: boolean | undefined,
		generation: number,
		signal: AbortSignal,
	): Promise<void> {
		const stored = await this.modelsStore.read(provider.id, { signal });
		const credentialId = await credentialFingerprint(provider.id, identity);
		const entry = stored
			? withKnownModelTypes(structuredClone(stored))
			: undefined;
		const models = usableStoredModels(
			entry,
			credentialId,
			identity !== undefined,
			Date.now(),
		);

		await provider.refreshModels({
			credential,
			stored: models,
			publish: (publication) =>
				this.publishProviderModels(
					provider.id,
					generation,
					signal,
					publication,
					credentialId,
				),
			allowNetwork,
			force: allowNetwork ? force : undefined,
			signal,
		});
	}

	async refresh(
		options: ModelsRefreshOptions = {},
	): Promise<ModelsRefreshResult> {
		const allowNetwork = options.allowNetwork ?? true;
		const callerSignal = operationSignal(options.signal);
		const errors = new Map<string, Error>();
		if (callerSignal.aborted) return { aborted: true, errors };
		const selected = options.providers
			? new Set(options.providers)
			: undefined;
		const refreshable = Array.from(this.providers.values()).filter(
			(
				provider,
			): provider is Provider & Required<Pick<Provider, "refreshModels">> =>
				provider.refreshModels !== undefined &&
				(!selected || selected.has(provider.id)),
		);

		const refresh = Promise.all(
			refreshable.map(async (provider) => {
				const { generation, controller } = this.beginProviderRefresh(
					provider.id,
				);
				const signal = AbortSignal.any([callerSignal, controller.signal]);

				const operation = (async () => {
					let storedCredential: Credential | undefined;
					let credentialError: unknown;

					try {
						storedCredential = await readCredential(
							this.credentials,
							provider.id,
							signal,
						);
					} catch (error) {
						credentialError = error;
					}

					await this.runProviderRefreshPhase(
						provider,
						storedCredential,
						storedCredential,
						false,
						undefined,
						generation,
						signal,
					);

					if (credentialError !== undefined) throw credentialError;
					if (!allowNetwork || signal.aborted) return;

					const credential = await this.resolveRefreshCredential(
						provider,
						storedCredential,
						signal,
					);
					if (!credential) return;
					await this.runProviderRefreshPhase(
						provider,
						credential,
						storedCredential,
						true,
						options.force,
						generation,
						signal,
					);
				})();

				try {
					await raceWithAbortSignal(operation, signal);
				} catch (error) {
					if (!signal.aborted) {
						errors.set(
							provider.id,
							error instanceof Error
								? error
								: new ModelsError(
										"model_source",
										`Model refresh failed for ${provider.id}`,
										{ cause: error },
									),
						);
					}
				} finally {
					if (this.refreshControllers.get(provider.id) === controller) {
						this.refreshControllers.delete(provider.id);
					}
				}
			}),
		);

		try {
			await raceWithAbortSignal(refresh, callerSignal);
		} catch (error) {
			if (!callerSignal.aborted) throw error;
		}

		return { aborted: callerSignal.aborted, errors: new Map(errors) };
	}

	// auth -----------------------------------------------------------------------

	private async resolveRefreshCredential(
		provider: Provider,
		stored: Credential | undefined,
		signal: AbortSignal,
	): Promise<Credential | undefined> {
		const apiKey = provider.auth.apiKey;
		if (!apiKey) return undefined;
		const credential = stored?.type === "api_key" ? stored : undefined;
		const result = await apiKey.resolve({
			ctx: this.authContext,
			credential,
			signal,
		});
		if (!result) return undefined;
		return { type: "api_key", key: result.auth.apiKey, env: result.env };
	}

	private async checkProviderAuth(
		provider: Provider,
		credential: Credential | undefined,
		signal: AbortSignal,
	): Promise<AuthCheck | undefined> {
		const apiKey = provider.auth.apiKey;
		if (!apiKey) return undefined;
		if (apiKey.check) {
			try {
				return await apiKey.check({
					ctx: this.authContext,
					credential,
					signal,
				});
			} catch (error) {
				throw new ModelsError(
					"auth",
					`API key auth check failed for provider ${provider.id}`,
					{
						cause: error,
					},
				);
			}
		}

		const resolution = await resolveProviderAuth(
			provider,
			this.credentials,
			this.authContext,
			{
				signal,
			},
		);
		return resolution
			? { source: resolution.source, type: "api_key" }
			: undefined;
	}

	checkAuth(
		providerId: string,
		options?: AuthOperationOptions,
	): Promise<AuthCheck | undefined> {
		const signal = operationSignal(options?.signal);
		const check = (async () => {
			signal.throwIfAborted();
			const provider = this.providers.get(providerId);
			if (!provider) return undefined;
			return this.checkProviderAuth(
				provider,
				await readCredential(this.credentials, providerId, signal),
				signal,
			);
		})();
		return raceWithAbortSignal(check, signal);
	}

	private async getAuthenticatedProviders(
		providerId: string | undefined,
		signal: AbortSignal,
	) {
		signal.throwIfAborted();
		const providers = providerId
			? [this.providers.get(providerId)].filter(
					(entry) => entry !== undefined,
				)
			: this.getProviders();
		const checks = await Promise.all(
			providers.map(async (provider) => {
				try {
					const credential = await readCredential(
						this.credentials,
						provider.id,
						signal,
					);
					const auth = await this.checkProviderAuth(
						provider,
						credential,
						signal,
					);

					return { provider, credential, auth };
				} catch (error) {
					if (providerId) throw error;

					// skip provider
					return { provider, credential: undefined, auth: undefined };
				}
			}),
		);

		return checks.filter((entry) => entry.auth !== undefined);
	}

	// available ------------------------------------------------------------------

	getAvailable(
		providerId?: string,
		options?: AuthOperationOptions,
	): Promise<readonly Model<Api>[]> {
		const signal = operationSignal(options?.signal);
		const available = (async () => {
			const providers = await this.getAuthenticatedProviders(
				providerId,
				signal,
			);
			return providers.flatMap(({ provider, credential }) => {
				const models = provider.getModels();
				return provider.filterModels?.(models, credential) ?? models;
			});
		})();
		return raceWithAbortSignal(available, signal);
	}

	async getAvailableOfType<TType extends ModelType>(
		type: TType,
		providerId?: string,
		options?: AuthOperationOptions,
	): Promise<readonly ModelTypeMap[TType][]> {
		return (await this.getAllAvailable(providerId, options)).filter(
			(model): model is ModelTypeMap[TType] => isModelType(model, type),
		);
	}

	getAllAvailable(
		providerId?: string,
		options?: AuthOperationOptions,
	): Promise<readonly AnyModel[]> {
		const signal = operationSignal(options?.signal);
		const available = (async () => {
			const providers = await this.getAuthenticatedProviders(
				providerId,
				signal,
			);
			return providers.flatMap(({ provider, credential }) => {
				const models = provider.getAllModels?.() ?? provider.getModels();
				if (provider.filterAllModels)
					return provider.filterAllModels(models, credential);
				if (!provider.filterModels) return models;

				const availableChatIds = new Set(
					provider
						.filterModels(provider.getModels(), credential)
						.map((model) => model.id),
				);

				return models.filter(
					(model) =>
						!isModelType(model, "chat") || availableChatIds.has(model.id),
				);
			});
		})();
		return raceWithAbortSignal(available, signal);
	}

	getAuth(
		providerId: string,
		overrides?: AuthResolutionOverrides,
	): Promise<AuthResult | undefined>;
	getAuth(
		model: AnyModel,
		overrides?: AuthResolutionOverrides,
	): Promise<AuthResult | undefined>;
	async getAuth(
		providerOrModel: string | AnyModel,
		overrides?: AuthResolutionOverrides,
	): Promise<AuthResult | undefined> {
		const signal = operationSignal(overrides?.signal);
		const providerId =
			typeof providerOrModel === "string"
				? providerOrModel
				: providerOrModel.provider;
		const provider = this.providers.get(providerId);
		if (!provider) return undefined;
		const result = await resolveProviderAuth(
			provider,
			this.credentials,
			this.authContext,
			{
				...overrides,
				signal,
			},
		);
		if (
			!result ||
			typeof providerOrModel === "string" ||
			!providerOrModel.headers
		)
			return result;
		return {
			...result,
			auth: {
				...result.auth,
				headers: mergeHeaders(result.auth.headers, providerOrModel.headers),
			},
		};
	}

	// guards ---------------------------------------------------------------------

	private requireProvider(model: AnyModel): Provider {
		const provider = this.providers.get(model.provider);
		if (!provider) {
			throw new ModelsError(
				"provider",
				`Unknown provider: ${model.provider}`,
			);
		}
		return provider;
	}

	private requireChatProvider(model: Model<Api>): Provider {
		assertChatModel(model);
		return this.requireProvider(model);
	}

	private async applyAuth<
		TModel extends AnyModel,
		TOptions extends ProviderRequestOptions<TModel> & ModelsRequestTransforms,
	>(
		model: TModel,
		options: TOptions | undefined,
	): Promise<{
		requestModel: TModel;
		requestOptions: Omit<TOptions, "transformHeaders"> &
			ProviderRequestOptions<TModel>;
	}> {
		this.requireProvider(model);
		const resolution = await this.getAuth(model, {
			apiKey: options?.apiKey,
			env: options?.env,
			signal: options?.signal,
		});
		if (!resolution) {
			throw new ModelsError(
				"auth",
				`Provider is not configured: ${model.provider}`,
			);
		}
		const auth = resolution.auth;

		const apiKey = options?.apiKey ?? auth.apiKey;
		let headers = mergeHeaders(auth.headers, options?.headers);

		if (options?.transformHeaders) {
			headers = await options.transformHeaders(headers ?? {});
		}

		const hasEnv = resolution.env !== undefined || options?.env !== undefined;
		const env = hasEnv
			? { ...(resolution.env ?? {}), ...(options?.env ?? {}) }
			: undefined;
		const requestModel: TModel = auth.baseUrl
			? { ...model, baseUrl: auth.baseUrl }
			: model;
		const { transformHeaders: _transformHeaders, ...providerOptions } =
			options ?? {};
		const requestOptions = {
			...providerOptions,
			apiKey,
			headers,
			env,
		} as Omit<TOptions, "transformHeaders"> & ProviderRequestOptions<TModel>;

		return { requestModel, requestOptions };
	}

	// stream ---------------------------------------------------------------------

	stream<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: ModelsApiStreamOptions<TApi>,
	): ReplyStream {
		const transcript = normalizeContext(context);
		return lazyStream(model, async () => {
			const provider = this.requireChatProvider(model);
			const { requestModel, requestOptions } = await this.applyAuth(
				model,
				options as ModelsApiStreamOptions<Api> | undefined,
			);
			return provider.stream(
				requestModel,
				transcript,
				requestOptions as ApiStreamOptions<TApi>,
			);
		});
	}

	async complete<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: ModelsApiStreamOptions<TApi>,
	): Promise<AssistantMessage> {
		return this.stream(model, context, options).result();
	}

	streamSimple(
		model: Model<Api>,
		context: Context,
		options?: ModelsSimpleStreamOptions,
	): ReplyStream {
		const transcript = normalizeContext(context);
		return lazyStream(model, async () => {
			const provider = this.requireChatProvider(model);
			const { requestModel, requestOptions } = await this.applyAuth(
				model,
				options,
			);
			return provider.streamSimple(
				requestModel,
				transcript,
				requestOptions as SimpleStreamOptions,
			);
		});
	}

	async completeSimple(
		model: Model<Api>,
		context: Context,
		options?: ModelsSimpleStreamOptions,
	): Promise<AssistantMessage> {
		return this.streamSimple(model, context, options).result();
	}

	streamDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredFetchOptions,
	): ReplyStream {
		return lazyStream(model, async () => {
			const provider = this.requireChatProvider(model);
			if (!provider.fetchDeferred) {
				throw unsupportedFeature(model.provider, "deferred responses");
			}
			const { requestModel, requestOptions } = await this.applyAuth(
				model,
				options,
			);
			return provider.fetchDeferred(
				requestModel,
				handle,
				requestOptions as DeferredFetchOptions,
			);
		});
	}

	async fetchDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredFetchOptions,
	): Promise<AssistantMessage> {
		return this.streamDeferred(model, handle, options).result();
	}

	async cancelDeferred(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: ModelsDeferredCancelOptions,
	): Promise<void> {
		const provider = this.requireChatProvider(model);
		if (!provider.cancelDeferred) {
			throw unsupportedFeature(model.provider, "deferred responses");
		}
		const { requestModel, requestOptions } = await this.applyAuth(
			model,
			options,
		);
		await provider.cancelDeferred(requestModel, handle, requestOptions);
	}

	// media ----------------------------------------------------------------------

	async generateImages(
		model: ImageModel<ImageApi>,
		context: ImagesContext,
		options?: ModelsImagesOptions,
	): Promise<AssistantImages> {
		try {
			assertImageModel(model);
			const provider = this.requireProvider(model);
			if (!provider.generateImages) {
				throw unsupportedFeature(model.provider, "image generation");
			}
			const { requestModel, requestOptions } = await this.applyAuth(
				model,
				options,
			);
			return await provider.generateImages(
				requestModel,
				context,
				requestOptions,
			);
		} catch (error) {
			return imageErrorResult(model, error, options?.signal?.aborted);
		}
	}

	async classify(
		model: ClassifierModel<ClassifierApi>,
		context: ClassifierContext,
		options?: ModelsClassifierOptions,
	): Promise<ClassifierResult> {
		try {
			assertClassifierModel(model);
			const provider = this.requireProvider(model);
			if (!provider.classify) {
				throw unsupportedFeature(model.provider, "classification");
			}
			const { requestModel, requestOptions } = await this.applyAuth(
				model,
				options,
			);
			return await provider.classify(requestModel, context, requestOptions);
		} catch (error) {
			return classifierErrorResult(model, error, options?.signal?.aborted);
		}
	}
}
