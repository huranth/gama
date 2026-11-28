// REGISTRY STORE --------------------------------------------------------------

import type { AnyModel } from "./types.ts";

// store entry

export interface ModelsStoreEntry {
	models: readonly AnyModel[];
	lastModified?: number;
	checkedAt?: number;
	credentialId?: string;
	etag?: string;
}

// operation options

export interface ModelsStoreOperationOptions {
	signal?: AbortSignal;
}

// models store

export interface ModelsStore {
	read(
		providerId: string,
		options?: ModelsStoreOperationOptions,
	): Promise<ModelsStoreEntry | undefined>;
	write(
		providerId: string,
		entry: ModelsStoreEntry,
		options?: ModelsStoreOperationOptions,
	): Promise<void>;
	delete(
		providerId: string,
		options?: ModelsStoreOperationOptions,
	): Promise<void>;
}

// check abort

function checkAbort(options?: ModelsStoreOperationOptions): void {
	options?.signal?.throwIfAborted();
}

// memory store

export class InMemoryModelsStore implements ModelsStore {
	private readonly entries = new Map<string, ModelsStoreEntry>();

	async read(
		providerId: string,
		options?: ModelsStoreOperationOptions,
	): Promise<ModelsStoreEntry | undefined> {
		checkAbort(options);

		const entry = this.entries.get(providerId);

		return entry ? structuredClone(entry) : undefined;
	}

	async write(
		providerId: string,
		entry: ModelsStoreEntry,
		options?: ModelsStoreOperationOptions,
	): Promise<void> {
		checkAbort(options);

		this.entries.set(providerId, structuredClone(entry));
	}

	async delete(
		providerId: string,
		options?: ModelsStoreOperationOptions,
	): Promise<void> {
		checkAbort(options);

		this.entries.delete(providerId);
	}
}
