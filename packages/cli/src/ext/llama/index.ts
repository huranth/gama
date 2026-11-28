// LLAMA -----------------------------------------------------------------------

import { getAuthPath } from "../../config.ts";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "../../core/ext/types.ts";
import { AuthStorage } from "../../core/vault.ts";
import { errorMessage as toErrorMessage } from "../../utils/errors.ts";
import {
	formatBytes,
	LlamaClient,
	type LlamaModelInfo,
	normalizeLlamaServerUrl,
} from "./client.ts";
import { LLAMA_BASE_URL_ENV, REQUEST_TIMEOUT_MS } from "./constants.ts";
import {
	findHuggingFaceToken,
	HUGGING_FACE_URL,
	HuggingFaceClient,
} from "./huggingface.ts";
import {
	createLlamaProvider,
	DEFAULT_LLAMA_SERVER_URL,
	LLAMA_PROVIDER_ID,
} from "./provider.ts";
import { type LlamaUi, runWithProgress, showLlamaUi } from "./ui.ts";

// CONSTANTS -------------------------------------------------------------------

const LLAMA_NOT_CONFIGURED = `Set ${LLAMA_BASE_URL_ENV} for llama.cpp`;

// HELPERS ---------------------------------------------------------------------

function modelIsLoaded(model: LlamaModelInfo): boolean {
	return model.status.value === "loaded" || model.status.value === "sleeping";
}

// GUARDS ----------------------------------------------------------------------

function isConnectionError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const message = `${error.name} ${error.message}`.toLowerCase();
	return (
		message.includes("fetch failed") ||
		message.includes("timeout") ||
		message.includes("network")
	);
}

// HELPERS ---------------------------------------------------------------------

function connectionErrorMessage(error: unknown): string {
	if (isConnectionError(error)) return "Connect failed";
	return toErrorMessage(error);
}

// PARSE -----------------------------------------------------------------------

function parseHuggingFaceModel(value: string): {
	repository: string;
	quantization?: string;
} {
	const colon = value.indexOf(":", value.indexOf("/") + 1);
	return colon < 0
		? { repository: value }
		: {
				repository: value.slice(0, colon),
				quantization: value.slice(colon + 1),
			};
}

// server url

async function promptForServerUrl(
	ctx: ExtensionCommandContext,
): Promise<string | undefined> {
	const entered = await ctx.ui.input(
		"llama.cpp server URL",
		process.env[LLAMA_BASE_URL_ENV] ?? DEFAULT_LLAMA_SERVER_URL,
	);
	if (entered === undefined) return undefined;
	const trimmed = entered.trim();
	if (!trimmed) return undefined;
	return normalizeLlamaServerUrl(trimmed);
}

// WRITER ----------------------------------------------------------------------

async function saveServerUrl(serverUrl: string): Promise<void> {
	await AuthStorage.create(getAuthPath()).modify(
		LLAMA_PROVIDER_ID,
		async (current) => ({
			type: "api_key",
			key: current?.key ?? undefined,
			env: { ...current?.env, [LLAMA_BASE_URL_ENV]: serverUrl },
		}),
	);
}

// SETUP -----------------------------------------------------------------------

async function configuredClient(
	ctx: ExtensionCommandContext,
): Promise<LlamaClient | undefined> {
	let result = await ctx.modelRegistry.getProviderAuth(LLAMA_PROVIDER_ID);
	if (!result) {
		if (!ctx.hasUI) {
			ctx.ui.notify(LLAMA_NOT_CONFIGURED, "warning");
			return undefined;
		}

		const serverUrl = await promptForServerUrl(ctx);
		if (!serverUrl) return undefined;
		await saveServerUrl(serverUrl);
		ctx.ui.notify(`Server saved: ${serverUrl}`);
		result = await ctx.modelRegistry.getProviderAuth(LLAMA_PROVIDER_ID);
		if (!result) {
			ctx.ui.notify(LLAMA_NOT_CONFIGURED, "warning");
			return undefined;
		}
	}

	const configuredUrl = result.env?.[LLAMA_BASE_URL_ENV];
	const serverUrl = normalizeLlamaServerUrl(
		typeof configuredUrl === "string" && configuredUrl
			? configuredUrl
			: (result.auth.baseUrl ?? ""),
	);
	return new LlamaClient(serverUrl, result.auth.apiKey);
}

// llama extension

export default function llamaExtension(gama: ExtensionAPI): void {
	const provider = createLlamaProvider();
	gama.registerProvider(provider.provider);

	const syncCatalog = async (
		ctx: ExtensionCommandContext,
		client: LlamaClient,
		catalog?: LlamaModelInfo[],
	): Promise<LlamaModelInfo[]> => {
		const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
		const current = catalog ?? (await client.list({ signal }));
		provider.setCatalog(current, client.serverUrl);
		const result = await ctx.modelRegistry.refresh({
			providers: [LLAMA_PROVIDER_ID],
			allowNetwork: true,
			signal,
		});
		if (result.aborted) throw new Error("Catalog timed out");
		const refreshError = result.errors.get(LLAMA_PROVIDER_ID);
		if (refreshError) throw refreshError;
		return current;
	};

	const loadModel = async (
		ctx: ExtensionCommandContext,
		ui: LlamaUi,
		client: LlamaClient,
		catalog: LlamaModelInfo[],
		target: LlamaModelInfo,
	): Promise<void> => {
		const loaded = catalog.filter(
			(model) => model.id !== target.id && modelIsLoaded(model),
		);
		let replace = false;
		if (loaded.length > 0) {
			const choice = await ui.select(
				`${loaded.length} model${loaded.length === 1 ? " is" : "s are"} ` +
					`loaded`,
				["Unload all and load", "Keep loaded and load", "Cancel"],
			);
			if (!choice || choice === "Cancel") return;
			replace = choice === "Unload all and load";
		}

		const restoreLoaded = async (): Promise<void> => {
			ctx.ui.notify("Restoring models");

			for (const model of loaded) {
				await client.loadAndWait(model.id, () => {});
			}

			await syncCatalog(ctx, client);
		};

		if (replace) {
			for (const model of loaded) {
				await client.unloadAndWait(model.id);
			}
		}

		try {
			const result = await runWithProgress(ui, {
				title: "Loading model",
				model: target.id,
				initialMessage: "Starting...",
				cancelTitle: "Stop loading?",
				cancelMessage: target.id,
				run: (signal, update) =>
					client.loadAndWait(target.id, update, signal),
				cancel: () => client.unload(target.id),
			});
			if (result.cancelled) {
				if (replace) await restoreLoaded();
				return;
			}

			const refreshed = await syncCatalog(ctx, client);
			const loadedModel = refreshed.find((model) => model.id === target.id);

			ctx.ui.notify(
				loadedModel?.status.value === "loaded"
					? `Loaded ${target.id}`
					: `Loading: ${target.id}`,
			);
		} catch (error) {
			if (replace) {
				try {
					await restoreLoaded();
				} catch {
					// best effort
				}
			}
			throw error;
		}
	};

	const unloadModel = async (
		ctx: ExtensionCommandContext,
		ui: LlamaUi,
		client: LlamaClient,
		model: LlamaModelInfo,
	): Promise<void> => {
		if (!(await ui.confirm("Unload model?", model.id))) return;

		await client.unloadAndWait(model.id);
		await syncCatalog(ctx, client);
		ctx.ui.notify(`Unloaded ${model.id}`);
	};

	const downloadModel = async (
		ctx: ExtensionCommandContext,
		ui: LlamaUi,
		client: LlamaClient,
	): Promise<void> => {
		const huggingFace = new HuggingFaceClient(await findHuggingFaceToken());
		const selected = await ui.searchModels((query, signal) =>
			huggingFace.search(query, signal),
		);
		if (!selected) return;
		const parsed = parseHuggingFaceModel(selected);
		ui.showStatus("Loading details", parsed.repository);
		const details = await huggingFace.details(parsed.repository);
		if (details.gated) {
			const approval =
				details.gated === "manual" ? "Approval required" : "Accept terms";
			const choice = await ui.select(
				`Hugging Face access required\n${details.id}\n\n${approval} at:\n` +
					`${HUGGING_FACE_URL}/${details.id}\n\n` +
					"The llama.cpp server needs HF_TOKEN with access",
				["Continue", "Back"],
			);
			if (choice !== "Continue") return;
		}
		let quantization = parsed.quantization;

		if (!quantization && details.quantizations.length > 0) {
			const options = details.quantizations.map((entry) => {
				const detail = [
					entry.size === undefined ? undefined : formatBytes(entry.size),
					entry.name === "Q4_K_M" ? "recommended" : undefined,
				]
					.filter((value): value is string => Boolean(value))
					.join(", ");
				return detail ? `${entry.name}, ${detail}` : entry.name;
			});
			const choice = await ui.select(
				`Select quantization\n${details.id}`,
				options,
			);
			if (!choice) return;
			quantization = details.quantizations[options.indexOf(choice)]?.name;
			if (!quantization) return;
		}

		const model = quantization ? `${details.id}:${quantization}` : details.id;
		const result = await runWithProgress(ui, {
			title: "Downloading model",
			model,
			initialMessage: "Starting...",
			cancelTitle: "Stop download?",
			cancelMessage: model,
			run: (signal, update) => client.downloadAndWait(model, update, signal),
			cancel: () => client.unload(model),
		});
		if (result.cancelled) return;
		await syncCatalog(ctx, client, result.value);
		ctx.ui.notify(`Downloaded ${model}`);
	};

	gama.registerCommand("llama", {
		description: "Manage llama.cpp router models",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("Interactive only", "warning");
				return;
			}
			const client = await configuredClient(ctx);
			if (!client) return;
			await showLlamaUi(ctx, async (ui) => {
				const readCatalog = async (): Promise<
					LlamaModelInfo[] | undefined
				> => {
					while (true) {
						try {
							return await syncCatalog(ctx, client);
						} catch (error) {
							if (
								(await ui.connectionError(
									client.serverUrl,
									connectionErrorMessage(error),
								)) === "close"
							) {
								return undefined;
							}
						}
					}
				};

				let catalog = await readCatalog();
				if (!catalog) return;
				while (true) {
					const action = await ui.showModels(client.serverUrl, catalog);
					if (action.type === "close") return;
					let actionError: unknown;
					try {
						if (action.type === "download")
							await downloadModel(ctx, ui, client);
						else if (modelIsLoaded(action.model))
							await unloadModel(ctx, ui, client, action.model);
						else if (action.model.status.value === "unloaded")
							await loadModel(ctx, ui, client, catalog, action.model);
						else
							ctx.ui.notify(
								`${action.model.id} is ${action.model.status.value}`,
								"warning",
							);
					} catch (error) {
						actionError = error;
					}
					const refreshed = await readCatalog();
					if (!refreshed) return;
					catalog = refreshed;
					if (actionError && !isConnectionError(actionError)) {
						ctx.ui.notify(
							actionError instanceof Error
								? actionError.message
								: String(actionError),
							"error",
						);
					}
				}
			});
		},
	});
}
