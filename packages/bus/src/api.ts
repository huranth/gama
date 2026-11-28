// BUS API ---------------------------------------------------------------------

import { RemoteServiceBindingImpl } from "./peers/consumer.ts";
import { throwCollectedErrors } from "./peers/errors.ts";
import {
	attachReplicatedStateSource,
	MutableReplicatedStateImpl,
} from "./peers/state.ts";
import { FacetKernel } from "./plugins/host.ts";
import { disposeLoadedFacets } from "./plugins/loader.ts";
import type {
	AttachedReplicatedState,
	Facet,
	FacetHost,
	FacetLoader,
	FacetOptions,
	LoadedFacets,
	MutableReplicatedState,
	RemoteServiceBinding,
	RemoteServiceBindingOptions,
	RemoteServiceContract,
	ReplicatedStateSource,
	ReplicatedStateSourceOptions,
	Service,
} from "./types.ts";

// FACTORIES -------------------------------------------------------------------

export async function createFacetHost(
	options: FacetOptions,
): Promise<FacetHost> {
	const kernel = new FacetKernel(options);
	await kernel.activate();

	return Object.freeze({
		services: kernel.provider,
		reload: (facets: readonly Facet[]) => kernel.reload(facets),
		dispose: () => kernel.dispose(),
	});
}

// FACETS ----------------------------------------------------------------------

export function createStaticFacetLoader(facets: readonly Facet[]): FacetLoader {
	const loadedFacets = Object.freeze([...facets]);
	return {
		async load() {
			return { facets: loadedFacets, async dispose() {} };
		},
	};
}

// define facet

export function defineFacet(facet: Facet): Facet {
	return facet;
}

// SERVICES --------------------------------------------------------------------

export function defineService<T>(
	id: string,
	options: { readonly local: true },
): Service<T>;

export function defineService<T>(
	id: string,
	...options: [RemoteServiceContract<T>] extends [never]
		? readonly [options: never]
		: readonly [options?: { readonly local?: false }]
): Service<T>;

export function defineService(
	id: string,
	options?: { readonly local?: boolean },
): Service<unknown> {
	if (id.length === 0) {
		throw new TypeError("Service ID must not be empty");
	}

	if (id.startsWith("$chord.")) {
		throw new TypeError("Service IDs beginning with $chord. are reserved");
	}

	return Object.freeze({ id, local: options?.local ?? false });
}

// BINDINGS AND STATE ----------------------------------------------------------

export function createRemoteServiceBinding(
	options: RemoteServiceBindingOptions,
): RemoteServiceBinding {
	return new RemoteServiceBindingImpl(options);
}

// state source

function isReplicatedStateSource(
	value: object,
): value is ReplicatedStateSource<unknown> {
	return typeof (value as { readonly attach?: unknown }).attach === "function";
}

// replicated state

export function replicatedState<T>(
	source: ReplicatedStateSource<T>,
	options?: ReplicatedStateSourceOptions,
): AttachedReplicatedState<T>;

export function replicatedState<T extends object>(
	initial: T,
	options?: ReplicatedStateSourceOptions,
): MutableReplicatedState<T>;

export function replicatedState(
	initialOrSource: object | ReplicatedStateSource<unknown>,
	options?: ReplicatedStateSourceOptions,
): MutableReplicatedState<object> | AttachedReplicatedState<unknown> {
	if (isReplicatedStateSource(initialOrSource)) {
		return attachReplicatedStateSource(initialOrSource, options);
	}

	return new MutableReplicatedStateImpl(initialOrSource, options?.onError);
}

// LOADERS ---------------------------------------------------------------------

export function combineFacetLoaders(
	loaders: readonly FacetLoader[],
): FacetLoader {
	return {
		async load() {
			const loaded: LoadedFacets[] = [];

			try {
				for (const loader of loaders) {
					loaded.push(await loader.load());
				}
			} catch (error) {
				const cleanupErrors = await disposeLoadedFacets(loaded.reverse());
				throwCollectedErrors(
					[error, ...cleanupErrors],
					"Facet loading and cleanup failed",
				);
			}

			let disposed = false;

			return {
				facets: Object.freeze(loaded.flatMap(({ facets }) => facets)),
				async dispose() {
					if (disposed) return;
					disposed = true;

					const errors = await disposeLoadedFacets([...loaded].reverse());
					throwCollectedErrors(errors, "Failed to dispose loaded facets");
				},
			};
		},
	};
}
