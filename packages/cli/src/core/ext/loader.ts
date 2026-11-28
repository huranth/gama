// LOADER ----------------------------------------------------------------------

import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { Provider } from "@huranth/gama-ai";
import type { KeyId } from "@huranth/gama-tui";
import type { createJiti } from "jiti";
import {
	CONFIG_DIR_NAME,
	getAgentDir,
	isBunBinary,
	isBundledNode,
} from "../../config.ts";
import { errorMessage } from "../../utils/errors.ts";
import { resolvePath } from "../../utils/paths.ts";
import { createEventBus, type EventBus } from "../event-bus.ts";
import type { ExecOptions } from "../exec.ts";
import { execCommand } from "../exec.ts";
import type {
	ModelRouteRequest,
	VirtualModelDefinition,
} from "../fake-models.ts";
import { resolveExtensionEntries } from "../gama-manifest.ts";
import {
	createSyntheticSourceInfo,
	getSyntheticPathSource,
	isSyntheticPath,
} from "../origin.ts";
import { time } from "../timings.ts";
import type {
	EntryRenderer,
	Extension,
	ExtensionAPI,
	ExtensionFactory,
	ExtensionRuntime,
	ExtensionVirtualModel,
	HandlerFn,
	LoadExtensionsResult,
	MarkdownTransformer,
	MessageRenderer,
	ProviderConfig,
	RegisteredCommand,
	ToolDefinition,
	ToolRendererResolver,
} from "./types.ts";
import { STALE_CONTEXT_MESSAGE } from "./types.ts";

// TYPES -----------------------------------------------------------------------

// cache token

interface ExtensionCacheToken {
	cwd: string;
	generation: number;
}

// RUNTIME ---------------------------------------------------------------------

const require = createRequire(import.meta.url);

const isNodeSeaBinary =
	("sea" in process.features && process.features.sea === true) ||
	process.getBuiltinModule("node:sea")?.isSea() === true;

const isTypeScriptSourceRuntime =
	!isBunBinary && path.extname(fileURLToPath(import.meta.url)) === ".ts";

const usesEmbeddedModules = isBunBinary || isNodeSeaBinary || isBundledNode;

const UNKNOWN_PATH = "<unknown>";

// HELPERS ---------------------------------------------------------------------

function once<T>(load: () => T): () => T {
	let value: T | undefined;

	return () => {
		value ??= load();
		return value;
	};
}

const getCreateJiti = once(
	(): Promise<typeof createJiti> =>
		(usesEmbeddedModules
			? import("./jiti-static-loader.ts")
			: import("./jiti-loader.ts")
		).then((module) => module.createJiti),
);

const getVirtualModules = once(
	(): Promise<Record<string, unknown>> =>
		import("./virtual-modules.ts").then((module) => module.VIRTUAL_MODULES),
);

const getAliases = once((): Record<string, string> => {
	const __dirname = path.dirname(fileURLToPath(import.meta.url));
	const entryExtension = isTypeScriptSourceRuntime ? ".ts" : ".js";
	const packageIndex = path.resolve(
		__dirname,
		"../..",
		`index${entryExtension}`,
	);

	const typeboxEntry = require.resolve("typebox");
	const typeboxCompileEntry = require.resolve("typebox/compile");
	const typeboxValueEntry = require.resolve("typebox/value");

	const packagesRoot = path.resolve(__dirname, "../../../../");
	const resolveWorkspaceOrImport = (
		workspaceRelativePath: string,
		specifier: string,
	): string => {
		const workspacePath = path.join(packagesRoot, workspaceRelativePath);
		if (fs.existsSync(workspacePath)) {
			return workspacePath;
		}
		return fileURLToPath(import.meta.resolve(specifier));
	};

	const gamaCodingAgentEntry = packageIndex;
	const gamaAgentCoreEntry = resolveWorkspaceOrImport(
		"agent/dist/index.js",
		"@huranth/gama-agent-core",
	);
	const gamaTuiEntry = resolveWorkspaceOrImport(
		"tui/dist/index.js",
		"@huranth/gama-tui",
	);
	const gamaAiCompatEntry = resolveWorkspaceOrImport(
		"ai/dist/compat.js",
		"@huranth/gama-ai/compat",
	);
	const gamaAiProvidersEntry = resolveWorkspaceOrImport(
		"ai/dist/providers/all.js",
		"@huranth/gama-ai/catalog/all",
	);

	return {
		"@huranth/gama-harness": gamaCodingAgentEntry,
		"@huranth/gama-agent-core": gamaAgentCoreEntry,
		"@huranth/gama-tui": gamaTuiEntry,
		"@huranth/gama-ai/catalog/all": gamaAiProvidersEntry,
		"@huranth/gama-ai/compat": gamaAiCompatEntry,
		"@huranth/gama-ai": gamaAiCompatEntry,
		typebox: typeboxEntry,
		"typebox/compile": typeboxCompileEntry,
		"typebox/value": typeboxValueEntry,
		"@sinclair/typebox": typeboxEntry,
		"@sinclair/typebox/compile": typeboxCompileEntry,
		"@sinclair/typebox/value": typeboxValueEntry,
	};
});

// CACHE -----------------------------------------------------------------------

let extensionCacheCwd: string | undefined;

let extensionCacheGeneration = 0;

const extensionCache = new Map<string, ExtensionFactory>();

// cache-api -------------------------------------------------------------------

export function clearExtensionCache(): void {
	extensionCache.clear();
	extensionCacheCwd = undefined;
	extensionCacheGeneration++;
}

// cache cwd

function useExtensionCacheCwd(cwd: string): ExtensionCacheToken {
	const resolvedCwd = resolvePath(cwd);
	if (extensionCacheCwd !== undefined && extensionCacheCwd !== resolvedCwd) {
		clearExtensionCache();
	}
	extensionCacheCwd = resolvedCwd;
	return { cwd: resolvedCwd, generation: extensionCacheGeneration };
}

// RUNTIME AND CACHE -----------------------------------------------------------

export function createExtensionRuntime(): ExtensionRuntime {
	const notInitialized = () => {
		throw new Error("Extension not loaded");
	};

	const state: { staleMessage?: string } = {};
	const eventBusUnsubscribers = new Set<() => void>();

	const assertActive = () => {
		if (state.staleMessage) throw new Error(state.staleMessage);
	};

	const runtime: ExtensionRuntime = {
		sendMessage: notInitialized,
		sendUserMessage: notInitialized,
		appendEntry: notInitialized,
		setSessionName: notInitialized,
		getSessionName: notInitialized,
		setLabel: notInitialized,
		getActiveTools: notInitialized,
		getAllTools: notInitialized,
		getSettings: notInitialized,
		setActiveTools: notInitialized,
		refreshTools: () => {},
		getCommands: notInitialized,
		setModel: () => Promise.reject(new Error("Extension not loaded")),
		getThinkingLevel: notInitialized,
		setThinkingLevel: notInitialized,
		flagValues: new Map(),
		pendingProviderRegistrations: [],
		pendingNativeProviderRegistrations: [],
		pendingVirtualModelRegistrations: [],
		createContext: notInitialized,
		assertActive,
		invalidate: (message) => {
			if (state.staleMessage) return;

			state.staleMessage = message ?? STALE_CONTEXT_MESSAGE;

			for (const unsubscribe of eventBusUnsubscribers) {
				unsubscribe();
			}
			eventBusUnsubscribers.clear();
		},
		trackEventBusSubscription: (unsubscribe) => {
			let active = true;

			const trackedUnsubscribe = () => {
				if (!active) return;

				active = false;
				eventBusUnsubscribers.delete(trackedUnsubscribe);
				unsubscribe();
			};

			eventBusUnsubscribers.add(trackedUnsubscribe);

			return trackedUnsubscribe;
		},
		registerProvider: (name, config, extensionPath = UNKNOWN_PATH) => {
			runtime.pendingProviderRegistrations.push({
				name,
				config,
				extensionPath,
			});
		},
		registerNativeProvider: (provider, extensionPath = UNKNOWN_PATH) => {
			runtime.pendingNativeProviderRegistrations.push({
				provider,
				extensionPath,
			});
		},
		unregisterProvider: (name) => {
			runtime.pendingProviderRegistrations =
				runtime.pendingProviderRegistrations.filter(
					(registration) => registration.name !== name,
				);
			runtime.pendingNativeProviderRegistrations =
				runtime.pendingNativeProviderRegistrations.filter(
					(registration) => registration.provider.id !== name,
				);
		},
		registerVirtualModel: (definition, extensionPath = UNKNOWN_PATH) => {
			runtime.pendingVirtualModelRegistrations.push({
				definition,
				extensionPath,
			});
		},
		unregisterVirtualModel: (provider, id) => {
			runtime.pendingVirtualModelRegistrations =
				runtime.pendingVirtualModelRegistrations.filter(
					({ definition }) =>
						definition.provider !== provider || definition.id !== id,
				);
		},
	};

	return runtime;
}

// CONTEXT ---------------------------------------------------------------------

function createExtensionAPI(
	extension: Extension,
	runtime: ExtensionRuntime,
	cwd: string,
	eventBus: EventBus,
): { api: ExtensionAPI; commit: () => void; discard: () => void } {
	const pendingFlagValues = new Map<string, boolean | string>();
	const pendingRuntimeChanges: Array<() => void> = [];
	const loadingUnsubscribers: Array<() => void> = [];
	let state: "loading" | "active" | "failed" = "loading";
	const assertActive = () => {
		if (state === "failed") {
			throw new Error(`Extension load failed: ${extension.path}`);
		}
		runtime.assertActive();
	};
	const applyRuntimeChange = (change: () => void) => {
		if (state === "loading") pendingRuntimeChanges.push(change);
		else change();
	};
	const clearPending = () => {
		pendingFlagValues.clear();
		pendingRuntimeChanges.length = 0;
		loadingUnsubscribers.length = 0;
	};

	const api = {
		on(event: string, handler: HandlerFn): () => void {
			assertActive();
			const registeredHandler: HandlerFn = (...args) => handler(...args);
			const list = extension.handlers.get(event) ?? [];
			list.push(registeredHandler);
			extension.handlers.set(event, list);

			return () => {
				const handlers = extension.handlers.get(event);
				if (!handlers) return;
				const handlerIndex = handlers.indexOf(registeredHandler);
				if (handlerIndex === -1) return;
				handlers.splice(handlerIndex, 1);
				if (handlers.length === 0) extension.handlers.delete(event);
			};
		},

		registerTool(tool: ToolDefinition): void {
			assertActive();
			if (typeof tool.name !== "string" || tool.name.length === 0) {
				throw new Error(`Missing tool name: ${extension.path}`);
			}
			if (typeof tool.execute !== "function") {
				throw new Error(`Missing execute: ${tool.name}`);
			}
			if (
				typeof tool.parameters !== "object" ||
				tool.parameters === null ||
				Array.isArray(tool.parameters)
			) {
				throw new Error(`Missing parameters: ${tool.name}`);
			}
			extension.tools.set(tool.name, {
				definition: tool,
				sourceInfo: extension.sourceInfo,
			});
			runtime.refreshTools();
		},

		registerCommand(
			name: string,
			options: Omit<RegisteredCommand, "name" | "sourceInfo">,
		): void {
			assertActive();
			if (typeof name !== "string" || name.length === 0) {
				throw new Error(`Missing command name: ${extension.path}`);
			}
			if (typeof options?.handler !== "function") {
				throw new Error(`Missing handler: ${name}`);
			}
			extension.commands.set(name, {
				name,
				sourceInfo: extension.sourceInfo,
				...options,
			});
		},

		registerShortcut(
			shortcut: KeyId,
			options: {
				description?: string;
				handler: (
					ctx: import("./types.ts").ExtensionContext,
				) => Promise<void> | void;
			},
		): void {
			assertActive();
			extension.shortcuts.set(shortcut, {
				shortcut,
				extensionPath: extension.path,
				...options,
			});
		},

		registerFlag(
			name: string,
			options: {
				description?: string;
				type: "boolean" | "string";
				default?: boolean | string;
			},
		): void {
			assertActive();
			if (
				options.default !== undefined &&
				typeof options.default !== options.type
			) {
				throw new Error(`Invalid flag default: ${name}`);
			}
			extension.flags.set(name, {
				name,
				extensionPath: extension.path,
				...options,
			});
			if (options.default !== undefined && !runtime.flagValues.has(name)) {
				if (state === "loading") {
					if (!pendingFlagValues.has(name))
						pendingFlagValues.set(name, options.default);
				} else {
					runtime.flagValues.set(name, options.default);
				}
			}
		},

		registerMessageRenderer<T>(
			customType: string,
			renderer: MessageRenderer<T>,
		): void {
			assertActive();
			extension.messageRenderers.set(
				customType,
				renderer as MessageRenderer,
			);
		},

		registerMarkdownTransformer(transformer: MarkdownTransformer): void {
			assertActive();
			extension.markdownTransformer = transformer;
		},

		registerEntryRenderer<T>(
			customType: string,
			renderer: EntryRenderer<T>,
		): void {
			assertActive();
			extension.entryRenderers ??= new Map();
			extension.entryRenderers.set(customType, renderer as EntryRenderer);
		},

		registerToolRenderer(resolver: ToolRendererResolver): void {
			assertActive();
			extension.toolRenderers ??= [];
			extension.toolRenderers.push(resolver);
		},

		getFlag(name: string): boolean | string | undefined {
			assertActive();
			if (!extension.flags.has(name)) return undefined;
			return runtime.flagValues.has(name)
				? runtime.flagValues.get(name)
				: pendingFlagValues.get(name);
		},

		sendMessage(message, options): void {
			assertActive();
			runtime.sendMessage(message, options);
		},

		sendUserMessage(content, options): void {
			assertActive();
			runtime.sendUserMessage(content, options);
		},

		appendEntry(customType: string, data?: unknown): void {
			assertActive();
			runtime.appendEntry(customType, data);
		},

		setSessionName(name: string): void {
			assertActive();
			runtime.setSessionName(name);
		},

		getSessionName(): string | undefined {
			assertActive();
			return runtime.getSessionName();
		},

		setLabel(entryId: string, label: string | undefined): void {
			assertActive();
			runtime.setLabel(entryId, label);
		},

		exec(command: string, args: string[], options?: ExecOptions) {
			assertActive();
			return execCommand(command, args, options?.cwd ?? cwd, options);
		},

		getActiveTools(): string[] {
			assertActive();
			return runtime.getActiveTools();
		},

		getAllTools() {
			assertActive();
			return runtime.getAllTools();
		},

		getSettings() {
			assertActive();
			return runtime.getSettings();
		},

		setActiveTools(toolNames: string[]): void {
			assertActive();
			runtime.setActiveTools(toolNames);
		},

		getCommands() {
			assertActive();
			return runtime.getCommands();
		},

		setModel(model) {
			assertActive();
			return runtime.setModel(model);
		},

		getThinkingLevel() {
			assertActive();
			return runtime.getThinkingLevel();
		},

		setThinkingLevel(level) {
			assertActive();
			runtime.setThinkingLevel(level);
		},

		registerProvider(
			providerOrName: Provider | string,
			config?: ProviderConfig,
		) {
			assertActive();
			if (typeof providerOrName === "string") {
				if (!config) throw new Error("Provider config required");
				applyRuntimeChange(() =>
					runtime.registerProvider(providerOrName, config, extension.path),
				);
				return;
			}
			applyRuntimeChange(() =>
				runtime.registerNativeProvider(providerOrName, extension.path),
			);
		},

		unregisterProvider(name: string) {
			assertActive();
			applyRuntimeChange(() =>
				runtime.unregisterProvider(name, extension.path),
			);
		},

		registerVirtualModel<TState>(model: ExtensionVirtualModel<TState>) {
			assertActive();
			const definition: VirtualModelDefinition = {
				...model,
				route: (request) =>
					model.route(
						request as ModelRouteRequest<TState>,
						runtime.createContext(),
					),
			};
			applyRuntimeChange(() =>
				runtime.registerVirtualModel(definition, extension.path),
			);
		},

		unregisterVirtualModel(provider: string, id: string) {
			assertActive();
			applyRuntimeChange(() => runtime.unregisterVirtualModel(provider, id));
		},

		events: {
			emit(channel, data) {
				assertActive();
				eventBus.emit(channel, data);
			},
			on(channel, handler) {
				assertActive();
				const unsubscribe = runtime.trackEventBusSubscription(
					eventBus.on(channel, handler),
				);
				if (state === "loading") loadingUnsubscribers.push(unsubscribe);
				return unsubscribe;
			},
		},
	} as ExtensionAPI;

	return {
		api,
		commit: () => {
			if (state !== "loading") return;
			runtime.assertActive();
			for (const [name, value] of pendingFlagValues) {
				if (!runtime.flagValues.has(name))
					runtime.flagValues.set(name, value);
			}
			for (const apply of pendingRuntimeChanges) {
				apply();
			}
			state = "active";
			clearPending();
		},
		discard: () => {
			if (state !== "loading") return;
			state = "failed";
			for (const unsubscribe of loadingUnsubscribers) {
				unsubscribe();
			}
			clearPending();
		},
	};
}

// GUARDS ----------------------------------------------------------------------

function isCurrentCacheToken(
	cacheToken: ExtensionCacheToken | undefined,
): cacheToken is ExtensionCacheToken {
	return (
		cacheToken !== undefined &&
		extensionCacheCwd === cacheToken.cwd &&
		extensionCacheGeneration === cacheToken.generation
	);
}

// LOADING ---------------------------------------------------------------------

async function loadExtensionModule(
	extensionPath: string,
	cacheToken?: ExtensionCacheToken,
) {
	if (isCurrentCacheToken(cacheToken)) {
		const cachedFactory = extensionCache.get(extensionPath);
		if (cachedFactory) {
			return cachedFactory;
		}
	}

	const createJitiImpl = await getCreateJiti();
	const resolutionOptions = usesEmbeddedModules
		? { virtualModules: await getVirtualModules(), tryNative: false }
		: isTypeScriptSourceRuntime
			? { virtualModules: await getVirtualModules(), tsconfigPaths: true }
			: { alias: getAliases() };
	const jiti = createJitiImpl(import.meta.url, {
		moduleCache: false,
		...resolutionOptions,
	});

	const module = await jiti.import(extensionPath, { default: true });
	const factory = module as ExtensionFactory;
	if (typeof factory !== "function") {
		return undefined;
	}

	if (isCurrentCacheToken(cacheToken)) {
		extensionCache.set(extensionPath, factory);
	}

	return factory;
}

// create extension

function createExtension(
	extensionPath: string,
	resolvedPath: string,
): Extension {
	const source = getSyntheticPathSource(extensionPath) ?? "local";
	const baseDir = isSyntheticPath(extensionPath)
		? undefined
		: path.dirname(resolvedPath);

	return {
		path: extensionPath,
		resolvedPath,
		sourceInfo: createSyntheticSourceInfo(extensionPath, { source, baseDir }),
		handlers: new Map(),
		tools: new Map(),
		messageRenderers: new Map(),
		entryRenderers: new Map(),
		commands: new Map(),
		flags: new Map(),
		shortcuts: new Map(),
	};
}

// initialize extension

async function initializeExtension(
	factory: ExtensionFactory,
	extensionPath: string,
	resolvedPath: string,
	cwd: string,
	eventBus: EventBus,
	runtime: ExtensionRuntime,
): Promise<Extension> {
	const extension = createExtension(extensionPath, resolvedPath);
	const load = createExtensionAPI(extension, runtime, cwd, eventBus);
	try {
		await factory(load.api);
		load.commit();
	} catch (error) {
		load.discard();
		throw error;
	}
	time(`${extensionPath} factory`, "extensions");

	return extension;
}

// load extension

async function loadExtension(
	extensionPath: string,
	cwd: string,
	eventBus: EventBus,
	runtime: ExtensionRuntime,
	cacheToken?: ExtensionCacheToken,
): Promise<{ extension: Extension | null; error: string | null }> {
	const resolvedPath = resolvePath(extensionPath, cwd, {
		normalizeUnicodeSpaces: true,
	});

	try {
		const factory = await loadExtensionModule(resolvedPath, cacheToken);
		time(`${extensionPath} module import`, "extensions");

		if (!factory) {
			return {
				extension: null,
				error:
					`Extension does not export a valid factory function: ` +
					`${extensionPath}`,
			};
		}

		const extension = await initializeExtension(
			factory,
			extensionPath,
			resolvedPath,
			cwd,
			eventBus,
			runtime,
		);

		return { extension, error: null };
	} catch (err) {
		const message = errorMessage(err);
		return { extension: null, error: `Failed to load extension: ${message}` };
	}
}

// extension factory

export async function loadExtensionFromFactory(
	factory: ExtensionFactory,
	cwd: string,
	eventBus: EventBus,
	runtime: ExtensionRuntime,
	extensionPath = "<inline>",
): Promise<Extension> {
	const resolvedCwd = resolvePath(cwd);
	return initializeExtension(
		factory,
		extensionPath,
		extensionPath,
		resolvedCwd,
		eventBus,
		runtime,
	);
}

// extensions internal

async function loadExtensionsInternal(
	paths: string[],
	cwd: string,
	eventBus?: EventBus,
	runtime?: ExtensionRuntime,
	useCache = false,
): Promise<LoadExtensionsResult> {
	const extensions: Extension[] = [];
	const errors: Array<{ path: string; error: string }> = [];
	const warnings: Array<{ path: string; warning: string }> = [];
	const cacheToken = useCache ? useExtensionCacheCwd(cwd) : undefined;
	const resolvedCwd = cacheToken?.cwd ?? resolvePath(cwd);
	const resolvedEventBus = eventBus ?? createEventBus();
	const resolvedRuntime = runtime ?? createExtensionRuntime();

	for (const extPath of paths) {
		const { extension, error } = await loadExtension(
			extPath,
			resolvedCwd,
			resolvedEventBus,
			resolvedRuntime,
			cacheToken,
		);

		if (error) {
			errors.push({ path: extPath, error });
			continue;
		}

		if (extension) {
			extensions.push(extension);
		}
	}

	return {
		extensions,
		errors,
		warnings,
		runtime: resolvedRuntime,
	};
}

// load extensions

export async function loadExtensions(
	paths: string[],
	cwd: string,
	eventBus?: EventBus,
	runtime?: ExtensionRuntime,
): Promise<LoadExtensionsResult> {
	return loadExtensionsInternal(paths, cwd, eventBus, runtime);
}

// extensions cached

export async function loadExtensionsCached(
	paths: string[],
	cwd: string,
	eventBus?: EventBus,
	runtime?: ExtensionRuntime,
): Promise<LoadExtensionsResult> {
	return loadExtensionsInternal(paths, cwd, eventBus, runtime, true);
}

// DISCOVERY HELPERS -----------------------------------------------------------

function isExtensionFile(name: string): boolean {
	return name.endsWith(".ts") || name.endsWith(".js");
}

// SCANNING --------------------------------------------------------------------

function discoverExtensionsInDir(dir: string): string[] {
	if (!fs.existsSync(dir)) {
		return [];
	}

	const discovered: string[] = [];

	try {
		const entries = fs.readdirSync(dir, { withFileTypes: true });

		for (const entry of entries) {
			const entryPath = path.join(dir, entry.name);

			if (
				(entry.isFile() || entry.isSymbolicLink()) &&
				isExtensionFile(entry.name)
			) {
				discovered.push(entryPath);
				continue;
			}

			if (entry.isDirectory() || entry.isSymbolicLink()) {
				const manifestEntries = resolveExtensionEntries(entryPath);
				if (manifestEntries) {
					discovered.push(...manifestEntries);
				}
			}
		}
	} catch {
		// unreadable
		return [];
	}

	return discovered;
}

// DISCOVERY API ---------------------------------------------------------------

export async function discoverAndLoadExtensions(
	configuredPaths: string[],
	cwd: string,
	agentDir: string = getAgentDir(),
	eventBus?: EventBus,
): Promise<LoadExtensionsResult> {
	const resolvedCwd = resolvePath(cwd);
	const resolvedAgentDir = resolvePath(agentDir);
	const allPaths: string[] = [];
	const seen = new Set<string>();

	const addPaths = (paths: string[]) => {
		for (const p of paths) {
			const resolved = path.resolve(p);
			if (!seen.has(resolved)) {
				seen.add(resolved);
				allPaths.push(p);
			}
		}
	};

	const localExtDir = path.join(resolvedCwd, CONFIG_DIR_NAME, "extensions");
	addPaths(discoverExtensionsInDir(localExtDir));

	const globalExtDir = path.join(resolvedAgentDir, "extensions");
	addPaths(discoverExtensionsInDir(globalExtDir));

	for (const p of configuredPaths) {
		const resolved = resolvePath(p, resolvedCwd, {
			normalizeUnicodeSpaces: true,
		});
		const isDirectory =
			fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();

		if (isDirectory) {
			const entries = resolveExtensionEntries(resolved);
			if (entries) {
				addPaths(entries);
				continue;
			}

			addPaths(discoverExtensionsInDir(resolved));
			continue;
		}

		addPaths([resolved]);
	}

	return loadExtensions(allPaths, resolvedCwd, eventBus);
}
