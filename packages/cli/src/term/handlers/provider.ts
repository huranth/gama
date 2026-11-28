// PROVIDER --------------------------------------------------------------------

// IMPORTS ---------------------------------------------------------------------

import { BRAND, getAuthPath, getModelsPath } from "../../config.ts";
import {
	CUSTOM_PROVIDER_API,
	deleteCustomProvider,
	deriveProviderId,
	fetchEndpointModels,
	fetchModelsDevCatalog,
	NO_PRICE,
	normalizeBaseUrl,
	resolveModels,
	saveCustomProviderModels,
	uniqueProviderId,
} from "../../core/custom-provider.ts";
import { isTruthyEnvFlag } from "../../core/ping.ts";
import { AuthStorage } from "../../core/vault.ts";
import { errorMessage } from "../../utils/errors.ts";
import type { TermApp } from "../app.ts";
import { BorderedLoader } from "../parts/bordered-loader.ts";
import type { ConnectProviderInput } from "../parts/connect-provider-dialog.ts";
import type { ProviderChoice } from "../parts/provider-selector.ts";
import { theme } from "../theme/theme.ts";

// API -------------------------------------------------------------------------

export function runProviderCommand(app: TermApp, argument?: string): void {
	const providers = configuredProviders(app);
	if (providers.length === 0) {
		app.showWarning("No providers configured");
		return;
	}
	if (argument) {
		const needle = argument.toLowerCase();
		const exact = providers.find(
			(provider) => provider.id.toLowerCase() === needle,
		);
		const partial = providers.filter((provider) =>
			provider.id.toLowerCase().includes(needle),
		);
		const match = exact ?? (partial.length === 1 ? partial[0] : undefined);
		if (match) {
			app.showEditProviderDialog(match.id);
			return;
		}
		app.showWarning("No provider match");
		return;
	}
	app.showProviderSelector(providers);
}

// SETUP -----------------------------------------------------------------------

function configuredProviders(app: TermApp): ProviderChoice[] {
	const runtime = app.session.modelRuntime;

	return runtime
		.getProviders()
		.flatMap((provider) => {
			const status = runtime.getProviderAuthStatus(provider.id);
			if (!status.configured) return [];

			return [
				{
					id: provider.id,
					baseUrl: provider.baseUrl,
					authLabel: status.label ?? status.source,
				},
			];
		})
		.sort((a, b) => a.id.localeCompare(b.id));
}

// API -------------------------------------------------------------------------

export async function deleteProvider(
	app: TermApp,
	providerId: string,
): Promise<void> {
	try {
		await deleteCustomProvider(getModelsPath(), providerId);
		await AuthStorage.create(getAuthPath()).delete(providerId);
		app.session.modelRuntime.unregisterProvider(providerId);
		await app.session.modelRuntime.refresh({ allowNetwork: false });
		if (app.session.model?.provider === providerId) {
			const fallback = app.session.modelRuntime.getAvailableSnapshot()[0];
			if (fallback) {
				await app.session.setModel(fallback, { persist: true });
			} else {
				app.session.clearModel();
			}
		}
		app.updateAvailableProviderCount();
		app.refreshModelIndicators();
		app.footer.invalidate();
		app.showStatus(`Deleted provider ${providerId}`, "success");
	} catch (error) {
		app.showError(errorMessage(error));
	}
}

// API -------------------------------------------------------------------------

export async function connectProvider(
	app: TermApp,
	input: ConnectProviderInput,
): Promise<void> {
	const controller = new AbortController();
	let closeLoader: (() => void) | undefined;
	const loader = new BorderedLoader(app.ui, theme, "Fetching models", {
		showCancelHint: false,
	});
	app.showSelector((done) => {
		closeLoader = done;
		loader.onAbort = () => {
			controller.abort();
			done();
			app.ui.requestRender();
		};
		return {
			component: loader,
			focus: loader,
			dispose: () => loader.dispose(),
		};
	});

	try {
		const endpointModels = await fetchEndpointModels(
			input.baseUrl,
			input.apiKey,
			{
				signal: controller.signal,
			},
		);
		if (controller.signal.aborted) return;
		if (endpointModels.length === 0) throw new Error("No models found");

		const builtinModels = [...app.session.modelRuntime.getModels()];

		const catalog = !isTruthyEnvFlag(process.env[BRAND.env.offline])
			? await fetchModelsDevCatalog({ signal: controller.signal }).catch(
					() => {
						// optional catalog
						return undefined;
					},
				)
			: undefined;
		if (controller.signal.aborted) return;

		const baseUrl = normalizeBaseUrl(input.baseUrl);
		const existingProviderIds = new Set([
			...builtinModels.map((model) => model.provider),
			...app.session.modelRuntime
				.getAvailableSnapshot()
				.map((model) => model.provider),
		]);
		const catalogProviderId = deriveProviderId(baseUrl);
		const resolved = resolveModels(
			endpointModels,
			builtinModels,
			catalog,
			catalogProviderId,
		);
		const providerId = uniqueProviderId(
			catalogProviderId,
			existingProviderIds,
		);
		const modelDefinitions = resolved.map((model) => ({
			id: model.id,
			name: model.name,
			input: model.input,
			cost: model.cost ?? NO_PRICE,
			reasoning: model.reasoning,
			thinkingLevelMap: model.thinkingLevelMap,
			contextWindow: model.contextWindow,
			maxTokens: model.maxTokens,
			...(model.cacheControlFormat
				? { compat: { cacheControlFormat: model.cacheControlFormat } }
				: {}),
		}));

		app.session.modelRuntime.registerProvider(providerId, {
			name: providerId,
			baseUrl,
			apiKey: input.apiKey,
			api: CUSTOM_PROVIDER_API,
			models: modelDefinitions,
		});
		await app.session.modelRuntime.refresh({ providers: [providerId] });
		if (controller.signal.aborted) return;

		let persistError: string | undefined;
		try {
			await saveCustomProviderModels(getModelsPath(), providerId, {
				name: providerId,
				baseUrl,
				api: CUSTOM_PROVIDER_API,
				models: modelDefinitions,
			});
			const authStorage = AuthStorage.create(getAuthPath());
			await authStorage.modify(providerId, async () => ({
				type: "api_key",
				key: input.apiKey,
			}));
		} catch (error) {
			persistError = errorMessage(error);
		}

		closeLoader?.();
		app.updateAvailableProviderCount();
		app.footer.invalidate();
		app.showStatus(`Connected ${providerId}`);
		if (persistError) {
			app.showWarning(`Provider not saved: ${persistError}`);
		}
		app.showModelSelector(undefined, providerId);
	} catch (error) {
		if (controller.signal.aborted) return;
		closeLoader?.();
		app.showError(errorMessage(error));
		app.showConnectProviderDialog(input);
	}
}
