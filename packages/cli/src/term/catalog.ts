// CATALOG ---------------------------------------------------------------------

import type { ModelsRefreshResult } from "@huranth/gama-ai";
import { raceWithAbortSignal } from "@huranth/gama-ai/utils/abort";
import type { ModelHub } from "../core/model-run.ts";

// CONSTANTS -------------------------------------------------------------------

export const CATALOG_TIMEOUT_MS = 15_000;

// catalog runtime

type ModelCatalogRuntime = Pick<ModelHub, "refresh">;

// catalog refresh

interface ActiveModelCatalogRefresh {
	controller: AbortController;
	promise: Promise<ModelsRefreshResult>;
	waiters: number;
}

// model catalogs

export function refreshModelCatalogs(
	modelRuntime: ModelCatalogRuntime,
	signal: AbortSignal,
): Promise<ModelsRefreshResult> {
	return modelCatalogRefreshCoordinator.refresh(modelRuntime, signal);
}

// refresh coordinator

class ModelCatalogRefreshCoordinator {
	private readonly activeByRuntime = new WeakMap<
		ModelCatalogRuntime,
		ActiveModelCatalogRefresh
	>();

	refresh(
		modelRuntime: ModelCatalogRuntime,
		signal: AbortSignal,
	): Promise<ModelsRefreshResult> {
		signal.throwIfAborted();
		let active = this.activeByRuntime.get(modelRuntime);

		if (!active) {
			const controller = new AbortController();
			const operation = modelRuntime.refresh({ signal: controller.signal });
			const promise = raceWithAbortSignal(
				operation,
				controller.signal,
			).finally(() => {
				const current = this.activeByRuntime.get(modelRuntime);
				if (current?.controller === controller) {
					this.activeByRuntime.delete(modelRuntime);
				}
			});

			active = { controller, promise, waiters: 0 };
			this.activeByRuntime.set(modelRuntime, active);
		}

		active.waiters++;

		return raceWithAbortSignal(active.promise, signal).finally(() => {
			active.waiters--;
			if (
				active.waiters === 0 &&
				this.activeByRuntime.get(modelRuntime) === active
			) {
				this.activeByRuntime.delete(modelRuntime);
				active.controller.abort();
			}
		});
	}
}

const modelCatalogRefreshCoordinator = new ModelCatalogRefreshCoordinator();
