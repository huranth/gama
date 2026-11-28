// RUNNER ----------------------------------------------------------------------

import type { AgentMessage, AgentTool } from "@huranth/gama-agent-core";
import {
	type Api,
	getCurrentSystemMessage,
	type ImageContent,
	type Model,
	type Provider,
	type ProviderHeaders,
} from "@huranth/gama-ai";
import type { KeyId } from "@huranth/gama-tui";
import { type Theme, theme } from "../../term/theme/theme.ts";
import { errorMessage as toErrorMessage } from "../../utils/errors.ts";
import type { ResourceDiagnostic } from "../diagnostics.ts";
import type { VirtualModelDefinition } from "../fake-models.ts";
import type { KeybindingsConfig } from "../hotkeys.ts";
import type { ScopedModel } from "../pick.ts";
import type { ModelRegistry } from "../roster.ts";
import type { SessionStore } from "../sessions.ts";
import {
	type BuildSystemPromptOptions,
	buildSystemPrompt,
	type NormalizedBuildSystemPromptOptions,
	normalizeBuildSystemPromptOptions,
} from "../system-prompt.ts";
import type {
	AgentBeforeSettleEvent,
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	BeforeProviderHeadersEvent,
	BeforeProviderRequestEvent,
	BoundaryContextPreview,
	BoundaryResult,
	CompactOptions,
	ContextEvent,
	ContextEventResult,
	ContextUsage,
	ContextWithSystemEvent,
	EntryRenderer,
	ExecuteToolOptions,
	Extension,
	ExtensionActions,
	ExtensionCommandContext,
	ExtensionCommandContextActions,
	ExtensionContext,
	ExtensionContextActions,
	ExtensionError,
	ExtensionEvent,
	ExtensionFlag,
	ExtensionMode,
	ExtensionRuntime,
	ExtensionShortcut,
	ExtensionToolContext,
	ExtensionUIContext,
	InputEvent,
	InputEventResult,
	InputSource,
	MarkdownTransformer,
	MessageEndEvent,
	MessageEndEventResult,
	MessageRenderer,
	ProviderConfig,
	RegisteredCommand,
	RegisteredTool,
	ReplacedSessionContext,
	ResolvedCommand,
	ResourcesDiscoverEvent,
	ResourcesDiscoverResult,
	SessionBeforeCompactResult,
	SessionBeforeForkResult,
	SessionBeforeSwitchResult,
	SessionBeforeTreeResult,
	SessionBoundaryDraft,
	SessionShutdownEvent,
	ToolCallEvent,
	ToolCallEventResult,
	ToolRenderers,
	ToolResultEvent,
	ToolResultEventResult,
	TurnEndEvent,
	UIPromptKind,
	UserBashEvent,
	UserBashEventResult,
} from "./types.ts";
import { STALE_CONTEXT_MESSAGE } from "./types.ts";

// TYPES -----------------------------------------------------------------------

type BuiltInKeyBindings = Partial<
	Record<KeyId, { keybinding: string; restrictOverride: boolean }>
>;

// combined result

interface BeforeAgentStartCombinedResult {
	messages: NonNullable<BeforeAgentStartEventResult["message"]>[];
	systemPromptOptions: NormalizedBuildSystemPromptOptions;
}

// emit event

type RunnerEmitEvent = Exclude<
	ExtensionEvent,
	| ToolCallEvent
	| ToolResultEvent
	| UserBashEvent
	| ContextEvent
	| ContextWithSystemEvent
	| BeforeProviderRequestEvent
	| BeforeProviderHeadersEvent
	| BeforeAgentStartEvent
	| MessageEndEvent
	| ResourcesDiscoverEvent
	| InputEvent
	| TurnEndEvent
	| AgentBeforeSettleEvent
>;

// before event

type SessionBeforeEvent = Extract<
	RunnerEmitEvent,
	{
		type:
			| "session_before_switch"
			| "session_before_fork"
			| "session_before_compact"
			| "session_before_tree";
	}
>;

// event result

type SessionBeforeEventResult =
	| SessionBeforeSwitchResult
	| SessionBeforeForkResult
	| SessionBeforeCompactResult
	| SessionBeforeTreeResult;

// emit result

type RunnerEmitResult<TEvent extends RunnerEmitEvent> = TEvent extends {
	type: "session_before_switch";
}
	? SessionBeforeSwitchResult | undefined
	: TEvent extends { type: "session_before_fork" }
		? SessionBeforeForkResult | undefined
		: TEvent extends { type: "session_before_compact" }
			? SessionBeforeCompactResult | undefined
			: TEvent extends { type: "session_before_tree" }
				? SessionBeforeTreeResult | undefined
				: undefined;

// HANDLERS --------------------------------------------------------------------

export type ExtensionErrorListener = (error: ExtensionError) => void;

// base event

type BoundaryBaseEvent =
	| Omit<TurnEndEvent, "entries" | "continue" | "context">
	| Omit<AgentBeforeSettleEvent, "entries" | "continue" | "context">;

// dispatch result

interface BoundaryDispatchResult {
	entries: SessionBoundaryDraft[];
	continue: boolean;
	context: BoundaryContextPreview;
	valid: boolean;
}

// HANDLERS --------------------------------------------------------------------

export type NewSessionHandler = (options?: {
	parentSession?: string;
	setup?: (sessionManager: SessionStore) => Promise<void>;
	withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
}) => Promise<{ cancelled: boolean }>;

// fork handler

export type ForkHandler = (
	entryId: string,
	options?: {
		position?: "before" | "at";
		withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
	},
) => Promise<{ cancelled: boolean }>;

// tree handler

export type NavigateTreeHandler = (
	targetId: string,
	options?: {
		summarize?: boolean;
		customInstructions?: string;
		replaceInstructions?: boolean;
		label?: string;
	},
) => Promise<{ cancelled: boolean }>;

// session handler

export type SwitchSessionHandler = (
	sessionPath: string,
	options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
) => Promise<{ cancelled: boolean }>;

// reload handler

export type ReloadHandler = () => Promise<void>;

// shutdown handler

export type ShutdownHandler = () => void;

// CONSTANTS -------------------------------------------------------------------

const RESERVED_KEYS = [
	"app.interrupt",
	"app.clear",
	"app.exit",
	"app.suspend",
	"app.thinking.cycle",
	"app.model.cycleForward",
	"app.model.cycleBackward",
	"app.model.select",
	"app.tools.expand",
	"app.thinking.toggle",
	"app.editor.external",
	"app.message.copy",
	"app.message.followUp",
	"tui.input.submit",
	"tui.select.confirm",
	"tui.select.cancel",
	"tui.input.copy",
	"tui.editor.deleteToLineEnd",
] as const;

// HELPERS ---------------------------------------------------------------------

function snapshotEventHandlers(
	extensions: Extension[],
	event: ExtensionEvent["type"],
) {
	return extensions.map((ext) => ({
		ext,
		handlers: ext.handlers.get(event)?.slice() ?? [],
	}));
}

// same messages

function sameMessages(left: AgentMessage[], right: AgentMessage[]): boolean {
	return (
		left.length === right.length &&
		left.every((message, index) => message === right[index])
	);
}

// system messages

function restoreSystemMessages(
	current: AgentMessage[],
	visible: AgentMessage[],
	returned: AgentMessage[],
): AgentMessage[] {
	if (sameMessages(returned, visible)) return current;
	const head = getCurrentSystemMessage(current);
	return head ? [head, ...returned] : returned;
}

const buildBuiltinKeybindings = (
	resolvedKeybindings: KeybindingsConfig,
): BuiltInKeyBindings => {
	const builtinKeybindings = {} as BuiltInKeyBindings;

	for (const [keybinding, keys] of Object.entries(resolvedKeybindings)) {
		if (keys === undefined) continue;
		const keyList = Array.isArray(keys) ? keys : [keys];
		const restrictOverride = (RESERVED_KEYS as readonly string[]).includes(
			keybinding,
		);
		for (const key of keyList) {
			const normalizedKey = key.toLowerCase() as KeyId;
			const existing = builtinKeybindings[normalizedKey];
			if (existing?.restrictOverride && !restrictOverride) continue;
			builtinKeybindings[normalizedKey] = {
				keybinding,
				restrictOverride,
			};
		}
	}
	return builtinKeybindings;
};

// GUARDS ----------------------------------------------------------------------

function isUserBashEventResult(value: unknown): value is UserBashEventResult {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as Record<string, unknown>;
	const hasOperations = candidate.operations !== undefined;
	const hasResult = candidate.result !== undefined;
	if (hasOperations === hasResult) return false;

	if (hasOperations) {
		const operations = candidate.operations;
		if (typeof operations !== "object" || operations === null) return false;
		return typeof (operations as Record<string, unknown>).exec === "function";
	}

	const result = candidate.result;
	if (typeof result !== "object" || result === null) return false;
	const resultRecord = result as Record<string, unknown>;
	return (
		typeof resultRecord.output === "string" &&
		"exitCode" in resultRecord &&
		(resultRecord.exitCode === undefined ||
			typeof resultRecord.exitCode === "number") &&
		typeof resultRecord.cancelled === "boolean" &&
		typeof resultRecord.truncated === "boolean" &&
		(resultRecord.fullOutputPath === undefined ||
			typeof resultRecord.fullOutputPath === "string")
	);
}

// shutdown event

export async function emitSessionShutdownEvent(
	extensionRunner: PluginHost,
	event: SessionShutdownEvent,
): Promise<boolean> {
	if (extensionRunner.hasHandlers("session_shutdown")) {
		await extensionRunner.emit(event);
		return true;
	}
	return false;
}

// UI --------------------------------------------------------------------------

const noOpUIContext: ExtensionUIContext = {
	select: async () => undefined,
	confirm: async () => false,
	input: async () => undefined,
	notify: () => {},
	onTerminalInput: () => () => {},
	setStatus: () => {},
	setWorkingMessage: () => {},
	setWorkingVisible: () => {},
	setWorkingIndicator: () => {},
	setHiddenThinkingLabel: () => {},
	setWidget: () => {},
	setFooter: () => {},
	setHeader: () => {},
	setTitle: () => {},
	custom: async () => undefined as never,
	pasteToEditor: () => {},
	setEditorText: () => {},
	getEditorText: () => "",
	editor: async () => undefined,
	addAutocompleteProvider: () => {},
	setEditorComponent: () => {},
	getEditorComponent: () => undefined,
	get theme() {
		return theme;
	},
	getAllThemes: () => [],
	getTheme: () => undefined,
	setTheme: (_theme: string | Theme) => ({
		success: false,
		error: "UI not available",
	}),
	getToolsExpanded: () => false,
	setToolsExpanded: () => {},
};

// HOST ------------------------------------------------------------------------

export class PluginHost {
	// state ----------------------------------------------------------------------

	private extensions: Extension[];
	private runtime: ExtensionRuntime;
	private uiContext: ExtensionUIContext;
	private mode: ExtensionMode = "print";
	private cwd: string;
	private sessionManager: SessionStore;
	private modelRegistry: ModelRegistry;
	private errorListeners: Set<ExtensionErrorListener> = new Set();
	private getModel: () => Model<Api> | undefined = () => undefined;
	private getScopedModels: () => readonly ScopedModel[] = () => [];
	private isIdleFn: () => boolean = () => true;
	private getSignalFn: () => AbortSignal | undefined = () => undefined;
	private waitForIdleFn: () => Promise<void> = async () => {};
	private abortFn: () => void = () => {};
	private hasPendingMessagesFn: () => boolean = () => false;
	private getContextUsageFn: () => ContextUsage | undefined = () => undefined;
	private compactFn: (options?: CompactOptions) => void = () => {};
	private getSystemPromptFn: () => string = () => "";
	private getSystemPromptOptionsFn: () => BuildSystemPromptOptions = () =>
		normalizeBuildSystemPromptOptions({ cwd: this.cwd });
	private executeToolFn: ExtensionContextActions["executeTool"];
	private getCallableToolsFn: () => readonly AgentTool[] = () => [];
	private newSessionHandler: NewSessionHandler = async () => ({
		cancelled: false,
	});
	private forkHandler: ForkHandler = async () => ({ cancelled: false });
	private navigateTreeHandler: NavigateTreeHandler = async () => ({
		cancelled: false,
	});
	private switchSessionHandler: SwitchSessionHandler = async () => ({
		cancelled: false,
	});
	private reloadHandler: ReloadHandler = async () => {};
	private shutdownHandler: ShutdownHandler = () => {};
	private shortcutDiagnostics: ResourceDiagnostic[] = [];
	private commandDiagnostics: ResourceDiagnostic[] = [];
	private staleMessage: string | undefined;
	private nextUIPromptId = 0;
	private activeUIPrompts = new Map<
		number,
		{ kind: UIPromptKind; title?: string }
	>();
	private activeUIPrompt: { kind: UIPromptKind; title?: string } | undefined;

	// setup ----------------------------------------------------------------------

	constructor(
		extensions: Extension[],
		runtime: ExtensionRuntime,
		cwd: string,
		sessionManager: SessionStore,
		modelRegistry: ModelRegistry,
	) {
		this.extensions = extensions;
		this.runtime = runtime;
		this.uiContext = noOpUIContext;
		this.cwd = cwd;
		this.sessionManager = sessionManager;
		this.modelRegistry = modelRegistry;
	}

	bindCore(
		actions: ExtensionActions,
		contextActions: ExtensionContextActions,
		providerActions?: {
			registerProvider?: (name: string, config: ProviderConfig) => void;
			registerNativeProvider?: (provider: Provider) => void;
			unregisterProvider?: (name: string) => void;
			registerVirtualModel?: (definition: VirtualModelDefinition) => void;
			unregisterVirtualModel?: (provider: string, id: string) => void;
		},
	): void {
		this.runtime.sendMessage = actions.sendMessage;
		this.runtime.sendUserMessage = actions.sendUserMessage;
		this.runtime.appendEntry = actions.appendEntry;
		this.runtime.setSessionName = actions.setSessionName;
		this.runtime.getSessionName = actions.getSessionName;
		this.runtime.setLabel = actions.setLabel;
		this.runtime.getActiveTools = actions.getActiveTools;
		this.runtime.getAllTools = actions.getAllTools;
		this.runtime.getSettings = actions.getSettings;
		this.runtime.setActiveTools = actions.setActiveTools;
		this.runtime.refreshTools = actions.refreshTools;
		this.runtime.getCommands = actions.getCommands;
		this.runtime.setModel = actions.setModel;
		this.runtime.getThinkingLevel = actions.getThinkingLevel;
		this.runtime.setThinkingLevel = actions.setThinkingLevel;
		this.runtime.createContext = () => this.createContext();

		this.getModel = contextActions.getModel;
		this.getScopedModels = contextActions.getScopedModels;
		this.isIdleFn = contextActions.isIdle;
		this.getSignalFn = contextActions.getSignal;
		this.abortFn = contextActions.abort;
		this.hasPendingMessagesFn = contextActions.hasPendingMessages;
		this.shutdownHandler = contextActions.shutdown;
		this.getContextUsageFn = contextActions.getContextUsage;
		this.compactFn = contextActions.compact;
		this.getSystemPromptFn = contextActions.getSystemPrompt;
		this.getSystemPromptOptionsFn =
			contextActions.getSystemPromptOptions ??
			(() => normalizeBuildSystemPromptOptions({ cwd: this.cwd }));
		this.executeToolFn = contextActions.executeTool;
		this.getCallableToolsFn = contextActions.getCallableTools ?? (() => []);

		for (const { name, config, extensionPath } of this.runtime
			.pendingProviderRegistrations) {
			try {
				if (providerActions?.registerProvider) {
					providerActions.registerProvider(name, config);
				} else {
					this.modelRegistry.registerProvider(name, config);
				}
			} catch (err) {
				this.fail(extensionPath, "register_provider", err);
			}
		}
		this.runtime.pendingProviderRegistrations = [];

		for (const { provider, extensionPath } of this.runtime
			.pendingNativeProviderRegistrations) {
			try {
				if (providerActions?.registerNativeProvider) {
					providerActions.registerNativeProvider(provider);
				} else {
					this.modelRegistry.registerProvider(provider);
				}
			} catch (err) {
				this.fail(extensionPath, "register_provider", err);
			}
		}
		this.runtime.pendingNativeProviderRegistrations = [];

		const registerVirtualModel = (definition: VirtualModelDefinition) => {
			if (providerActions?.registerVirtualModel)
				providerActions.registerVirtualModel(definition);
			else this.modelRegistry.registerVirtualModel(definition);
		};

		for (const { definition, extensionPath } of this.runtime
			.pendingVirtualModelRegistrations) {
			try {
				registerVirtualModel(definition);
			} catch (err) {
				this.fail(extensionPath, "register_virtual_model", err);
			}
		}
		this.runtime.pendingVirtualModelRegistrations = [];

		this.runtime.registerProvider = (name, config) => {
			if (providerActions?.registerProvider) {
				providerActions.registerProvider(name, config);
				return;
			}
			this.modelRegistry.registerProvider(name, config);
		};
		this.runtime.registerNativeProvider = (provider) => {
			if (providerActions?.registerNativeProvider) {
				providerActions.registerNativeProvider(provider);
				return;
			}
			this.modelRegistry.registerProvider(provider);
		};
		this.runtime.unregisterProvider = (name) => {
			if (providerActions?.unregisterProvider) {
				providerActions.unregisterProvider(name);
				return;
			}
			this.modelRegistry.unregisterProvider(name);
		};
		this.runtime.registerVirtualModel = registerVirtualModel;
		this.runtime.unregisterVirtualModel = (provider, id) => {
			if (providerActions?.unregisterVirtualModel)
				providerActions.unregisterVirtualModel(provider, id);
			else this.modelRegistry.unregisterVirtualModel(provider, id);
		};
	}

	bindCommandContext(actions?: ExtensionCommandContextActions): void {
		if (actions) {
			this.waitForIdleFn = actions.waitForIdle;
			this.newSessionHandler = actions.newSession;
			this.forkHandler = actions.fork;
			this.navigateTreeHandler = actions.navigateTree;
			this.switchSessionHandler = actions.switchSession;
			this.reloadHandler = actions.reload;
			return;
		}

		this.waitForIdleFn = async () => {};
		this.newSessionHandler = async () => ({ cancelled: false });
		this.forkHandler = async () => ({ cancelled: false });
		this.navigateTreeHandler = async () => ({ cancelled: false });
		this.switchSessionHandler = async () => ({ cancelled: false });
		this.reloadHandler = async () => {};
	}

	setUIContext(
		uiContext?: ExtensionUIContext,
		mode: ExtensionMode = "print",
	): void {
		this.uiContext = uiContext
			? this.wrapUIPromptContext(uiContext)
			: noOpUIContext;
		this.mode = mode;
	}

	private wrapUIPromptContext(ui: ExtensionUIContext): ExtensionUIContext {
		return {
			...ui,
			select: (title, options, opts) =>
				this.withUIPrompt("select", title, () =>
					ui.select(title, options, opts),
				),
			confirm: (title, message, opts) =>
				this.withUIPrompt("confirm", title, () =>
					ui.confirm(title, message, opts),
				),
			input: (title, placeholder, opts) =>
				this.withUIPrompt("input", title, () =>
					ui.input(title, placeholder, opts),
				),
			editor: (title, prefill) =>
				this.withUIPrompt("editor", title, () => ui.editor(title, prefill)),
			custom: (factory, options) =>
				this.withUIPrompt("custom", undefined, () =>
					ui.custom(factory, options),
				),
		};
	}

	private withUIPrompt<T>(
		kind: UIPromptKind,
		title: string | undefined,
		run: () => Promise<T>,
	): Promise<T> {
		const promptId = this.nextUIPromptId++;
		const firstPrompt = this.activeUIPrompts.size === 0;
		this.activeUIPrompts.set(promptId, { kind, title });
		if (firstPrompt) {
			this.activeUIPrompt = { kind, title };
			this.emitUIPromptEvent({
				type: "ui_prompt_start",
				reason: "ui_prompt",
				kind,
				...(title ? { title } : {}),
			});
		}

		let finished = false;
		const finish = () => {
			if (finished) return;
			finished = true;
			this.activeUIPrompts.delete(promptId);
			if (this.activeUIPrompts.size > 0) return;

			const prompt = this.activeUIPrompt ?? { kind, title };
			this.activeUIPrompt = undefined;
			this.emitUIPromptEvent({
				type: "ui_prompt_end",
				reason: "ui_prompt",
				kind: prompt.kind,
				...(prompt.title ? { title: prompt.title } : {}),
			});
		};

		try {
			return run().finally(finish);
		} catch (err) {
			finish();
			throw err;
		}
	}

	private emitUIPromptEvent(
		event: Extract<
			RunnerEmitEvent,
			{ type: "ui_prompt_start" | "ui_prompt_end" }
		>,
	): void {
		queueMicrotask(() => {
			void this.emit(event);
		});
	}

	getUIContext(): ExtensionUIContext {
		return this.uiContext;
	}

	hasUI(): boolean {
		return this.uiContext !== noOpUIContext;
	}

	// reader ---------------------------------------------------------------------

	getExtensionPaths(): string[] {
		return this.extensions.map((e) => e.path);
	}

	getAllRegisteredTools(): RegisteredTool[] {
		const toolsByName = new Map<string, RegisteredTool>();
		for (const ext of this.extensions) {
			for (const tool of ext.tools.values()) {
				if (!toolsByName.has(tool.definition.name)) {
					toolsByName.set(tool.definition.name, tool);
				}
			}
		}
		return Array.from(toolsByName.values()).sort((a, b) => {
			const left = a.definition.name;
			const right = b.definition.name;
			if (left === right) return 0;
			return left < right ? -1 : 1;
		});
	}

	getToolDefinition(
		toolName: string,
	): RegisteredTool["definition"] | undefined {
		for (const ext of this.extensions) {
			const tool = ext.tools.get(toolName);
			if (tool) {
				return tool.definition;
			}
		}
		return undefined;
	}

	getFlags(): Map<string, ExtensionFlag> {
		const allFlags = new Map<string, ExtensionFlag>();
		for (const ext of this.extensions) {
			for (const [name, flag] of ext.flags) {
				if (!allFlags.has(name)) {
					allFlags.set(name, flag);
				}
			}
		}
		return allFlags;
	}

	setFlagValue(name: string, value: boolean | string): void {
		this.runtime.flagValues.set(name, value);
	}

	getFlagValues(): Map<string, boolean | string> {
		return new Map(this.runtime.flagValues);
	}

	getShortcuts(
		resolvedKeybindings: KeybindingsConfig,
	): Map<KeyId, ExtensionShortcut> {
		this.shortcutDiagnostics = [];
		const builtinKeybindings = buildBuiltinKeybindings(resolvedKeybindings);
		const extensionShortcuts = new Map<KeyId, ExtensionShortcut>();

		const addDiagnostic = (message: string, extensionPath: string) => {
			this.shortcutDiagnostics.push({
				type: "warning",
				message,
				path: extensionPath,
			});
			if (!this.hasUI()) {
				console.warn(message);
			}
		};

		for (const ext of this.extensions) {
			for (const [key, shortcut] of ext.shortcuts) {
				const normalizedKey = key.toLowerCase() as KeyId;

				const builtInKeybinding = builtinKeybindings[normalizedKey];
				if (builtInKeybinding?.restrictOverride === true) {
					addDiagnostic(
						`Shortcut conflicts with built-in, skipped`,
						shortcut.extensionPath,
					);
					continue;
				}

				if (builtInKeybinding?.restrictOverride === false) {
					addDiagnostic(
						`Shortcut conflicts with built-in, kept`,
						shortcut.extensionPath,
					);
				}

				const existingExtensionShortcut =
					extensionShortcuts.get(normalizedKey);
				if (existingExtensionShortcut) {
					addDiagnostic(
						`Shortcut conflict, using latest`,
						shortcut.extensionPath,
					);
				}
				extensionShortcuts.set(normalizedKey, shortcut);
			}
		}
		return extensionShortcuts;
	}

	getShortcutDiagnostics(): ResourceDiagnostic[] {
		return this.shortcutDiagnostics;
	}

	invalidate(message = STALE_CONTEXT_MESSAGE): void {
		if (!this.staleMessage) {
			this.staleMessage = message;
			this.runtime.invalidate(message);
		}
	}

	private assertActive(): void {
		if (this.staleMessage) {
			throw new Error(this.staleMessage);
		}
	}

	// errors ---------------------------------------------------------------------

	onError(listener: ExtensionErrorListener): () => void {
		this.errorListeners.add(listener);
		return () => this.errorListeners.delete(listener);
	}

	private fail(extensionPath: string, event: string, error: unknown): void {
		this.emitError({
			extensionPath,
			event,
			error: toErrorMessage(error),
			stack: error instanceof Error ? error.stack : undefined,
		});
	}

	emitError(error: ExtensionError): void {
		for (const listener of [...this.errorListeners]) {
			try {
				listener(error);
			} catch (listenerError) {
				console.error("Extension error listener failed:", listenerError);
			}
		}
	}

	hasHandlers(eventType: string): boolean {
		for (const ext of this.extensions) {
			const handlers = ext.handlers.get(eventType);
			if (handlers && handlers.length > 0) {
				return true;
			}
		}
		return false;
	}

	getMessageRenderer(customType: string): MessageRenderer | undefined {
		for (const ext of this.extensions) {
			const renderer = ext.messageRenderers.get(customType);
			if (renderer) {
				return renderer;
			}
		}
		return undefined;
	}

	getMarkdownTransformers(): MarkdownTransformer[] {
		return this.extensions.flatMap((ext) =>
			ext.markdownTransformer ? [ext.markdownTransformer] : [],
		);
	}

	resolveToolRenderers(
		toolName: string,
		base: () => ToolRenderers | undefined,
	): ToolRenderers | undefined {
		const resolvers = this.extensions.flatMap(
			(ext) => ext.toolRenderers ?? [],
		);
		const resolve = (index: number): ToolRenderers | undefined =>
			index < resolvers.length
				? resolvers[index](toolName, () => resolve(index + 1))
				: base();
		return resolve(0);
	}

	getEntryRenderer(customType: string): EntryRenderer | undefined {
		for (const ext of this.extensions) {
			const renderer = ext.entryRenderers?.get(customType);
			if (renderer) {
				return renderer;
			}
		}
		return undefined;
	}

	private resolveRegisteredCommands(): ResolvedCommand[] {
		const commands: RegisteredCommand[] = [];
		const counts = new Map<string, number>();

		for (const ext of this.extensions) {
			for (const command of ext.commands.values()) {
				commands.push(command);
				counts.set(command.name, (counts.get(command.name) ?? 0) + 1);
			}
		}

		const seen = new Map<string, number>();
		const takenInvocationNames = new Set<string>();

		return commands.map((command) => {
			const occurrence = (seen.get(command.name) ?? 0) + 1;
			seen.set(command.name, occurrence);

			let invocationName =
				(counts.get(command.name) ?? 0) > 1
					? `${command.name}:${occurrence}`
					: command.name;

			if (takenInvocationNames.has(invocationName)) {
				let suffix = occurrence;
				do {
					suffix++;
					invocationName = `${command.name}:${suffix}`;
				} while (takenInvocationNames.has(invocationName));
			}

			takenInvocationNames.add(invocationName);
			return {
				...command,
				invocationName,
			};
		});
	}

	getModelRegistry(): ModelRegistry {
		return this.modelRegistry;
	}

	getRegisteredCommands(): ResolvedCommand[] {
		this.commandDiagnostics = [];
		return this.resolveRegisteredCommands();
	}

	getCommandDiagnostics(): ResourceDiagnostic[] {
		return this.commandDiagnostics;
	}

	getCommand(name: string): ResolvedCommand | undefined {
		return this.resolveRegisteredCommands().find(
			(command) => command.invocationName === name,
		);
	}

	shutdown(): void {
		this.shutdownHandler();
	}

	getActiveTools(): string[] {
		this.assertActive();
		return this.runtime.getActiveTools();
	}

	// context --------------------------------------------------------------------

	createContext(): ExtensionContext {
		const runner = this;
		const getModel = this.getModel;
		const getScopedModels = this.getScopedModels;
		return {
			get ui() {
				runner.assertActive();
				return runner.uiContext;
			},
			get mode() {
				runner.assertActive();
				return runner.mode;
			},
			get hasUI() {
				runner.assertActive();
				return runner.hasUI();
			},
			get cwd() {
				runner.assertActive();
				return runner.cwd;
			},
			get sessionManager() {
				runner.assertActive();
				return runner.sessionManager;
			},
			get modelRegistry() {
				runner.assertActive();
				return runner.modelRegistry;
			},
			get model() {
				runner.assertActive();
				return getModel();
			},
			get scopedModels() {
				runner.assertActive();
				return getScopedModels();
			},
			get thinkingLevel() {
				runner.assertActive();
				return runner.runtime.getThinkingLevel();
			},
			isIdle: () => {
				runner.assertActive();
				return runner.isIdleFn();
			},
			get signal() {
				runner.assertActive();
				return runner.getSignalFn();
			},
			abort: () => {
				runner.assertActive();
				runner.abortFn();
			},
			hasPendingMessages: () => {
				runner.assertActive();
				return runner.hasPendingMessagesFn();
			},
			shutdown: () => {
				runner.assertActive();
				runner.shutdownHandler();
			},
			getContextUsage: () => {
				runner.assertActive();
				return runner.getContextUsageFn();
			},
			compact: (options) => {
				runner.assertActive();
				runner.compactFn(options);
			},
			getSystemPrompt: () => {
				runner.assertActive();
				return runner.getSystemPromptFn();
			},
		};
	}

	createToolContext(
		toolCallId: string,
		signal: AbortSignal | undefined,
	): ExtensionToolContext {
		const runner = this;
		return Object.defineProperties(
			this.createContext() as ExtensionToolContext,
			{
				tools: {
					get() {
						runner.assertActive();
						return runner.getCallableToolsFn();
					},
				},
				executeTool: {
					value: async (
						name: string,
						args: unknown,
						options: ExecuteToolOptions = {},
					) => {
						runner.assertActive();
						if (!runner.executeToolFn) {
							return {
								toolCall: {
									type: "toolCall",
									id: `${toolCallId}/0`,
									name,
									arguments: {},
								},
								result: {
									content: [
										{
											type: "text",
											text:
												"Nested tool calls are not available " +
												"in this context",
										},
									],
									details: {},
								},
								isError: true,
							};
						}
						return runner.executeToolFn(toolCallId, name, args, {
							...options,
							signal: options.signal ?? signal,
						});
					},
				},
			},
		);
	}

	createCommandContext(): ExtensionCommandContext {
		const context = Object.defineProperties(
			{},
			Object.getOwnPropertyDescriptors(this.createContext()),
		) as ExtensionCommandContext;
		context.getSystemPromptOptions = () => {
			this.assertActive();
			return this.getSystemPromptOptionsFn();
		};
		context.waitForIdle = () => {
			this.assertActive();
			return this.waitForIdleFn();
		};
		context.newSession = (options) => {
			this.assertActive();
			return this.newSessionHandler(options);
		};
		context.fork = (entryId, options) => {
			this.assertActive();
			return this.forkHandler(entryId, options);
		};
		context.navigateTree = (targetId, options) => {
			this.assertActive();
			return this.navigateTreeHandler(targetId, options);
		};
		context.switchSession = (sessionPath, options) => {
			this.assertActive();
			return this.switchSessionHandler(sessionPath, options);
		};
		context.reload = () => {
			this.assertActive();
			return this.reloadHandler();
		};
		return context;
	}

	// events ---------------------------------------------------------------------

	async emitBoundary(
		baseEvent: BoundaryBaseEvent,
		buildContext: (
			entries: SessionBoundaryDraft[],
		) => BoundaryContextPreview | Promise<BoundaryContextPreview>,
	): Promise<BoundaryDispatchResult> {
		const ctx = this.createContext();
		let entries: SessionBoundaryDraft[] = [];
		let shouldContinue = false;
		let context = await buildContext(entries);
		let valid = true;
		const abortedResult = (): BoundaryDispatchResult => ({
			entries: [],
			continue: false,
			context,
			valid: false,
		});

		if (ctx.signal?.aborted) return abortedResult();

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			baseEvent.type,
		)) {
			for (const handler of handlers) {
				const event = {
					...baseEvent,
					entries,
					continue: shouldContinue,
					context,
				} as TurnEndEvent | AgentBeforeSettleEvent;
				try {
					const handlerResult = (await handler(event, ctx)) as
						| BoundaryResult
						| undefined;
					if (handlerResult?.entries !== undefined)
						entries = handlerResult.entries;
					if (handlerResult?.continue !== undefined)
						shouldContinue = handlerResult.continue;
				} catch (err) {
					this.fail(ext.path, baseEvent.type, err);
				}

				if (ctx.signal?.aborted) return abortedResult();

				try {
					context = await buildContext(entries);
					valid = true;
				} catch (err) {
					valid = false;
					this.emitError({
						extensionPath: ext.path,
						event: baseEvent.type,
						error: `Invalid boundary entries: ${toErrorMessage(err)}`,
						stack: err instanceof Error ? err.stack : undefined,
					});
				}
			}
		}

		return valid
			? { entries, continue: shouldContinue, context, valid: true }
			: { entries: [], continue: false, context, valid: false };
	}

	private isSessionBeforeEvent(
		event: RunnerEmitEvent,
	): event is SessionBeforeEvent {
		return (
			event.type === "session_before_switch" ||
			event.type === "session_before_fork" ||
			event.type === "session_before_compact" ||
			event.type === "session_before_tree"
		);
	}

	async emit<TEvent extends RunnerEmitEvent>(
		event: TEvent,
	): Promise<RunnerEmitResult<TEvent>> {
		const ctx = this.createContext();
		let result: SessionBeforeEventResult | undefined;

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			event.type,
		)) {
			for (const handler of handlers) {
				try {
					const handlerResult = await handler(event, ctx);

					if (this.isSessionBeforeEvent(event) && handlerResult) {
						result = handlerResult as SessionBeforeEventResult;
						if (result.cancel) {
							return result as RunnerEmitResult<TEvent>;
						}
					}
				} catch (err) {
					this.fail(ext.path, event.type, err);
				}
			}
		}

		return result as RunnerEmitResult<TEvent>;
	}

	async emitMessageEnd(
		event: MessageEndEvent,
	): Promise<AgentMessage | undefined> {
		const ctx = this.createContext();
		let currentMessage = event.message;
		let modified = false;

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"message_end",
		)) {
			for (const handler of handlers) {
				try {
					const currentEvent: MessageEndEvent = {
						...event,
						message: currentMessage,
					};
					const handlerResult = (await handler(currentEvent, ctx)) as
						| MessageEndEventResult
						| undefined;
					if (!handlerResult?.message) continue;

					if (handlerResult.message.role !== currentMessage.role) {
						this.emitError({
							extensionPath: ext.path,
							event: "message_end",
							error: "Role mismatch",
						});
						continue;
					}

					currentMessage = handlerResult.message;
					modified = true;
				} catch (err) {
					this.fail(ext.path, "message_end", err);
				}
			}
		}

		return modified ? currentMessage : undefined;
	}

	async emitToolResult(
		event: ToolResultEvent,
	): Promise<ToolResultEventResult | undefined> {
		const ctx = this.createContext();
		const currentEvent: ToolResultEvent = { ...event };
		let modified = false;

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"tool_result",
		)) {
			for (const handler of handlers) {
				try {
					const handlerResult = (await handler(currentEvent, ctx)) as
						| ToolResultEventResult
						| undefined;
					if (!handlerResult) continue;

					if (handlerResult.content !== undefined) {
						currentEvent.content = handlerResult.content;
						if (handlerResult.structuredContent === undefined)
							delete currentEvent.structuredContent;
						modified = true;
					}
					if (handlerResult.details !== undefined) {
						currentEvent.details = handlerResult.details;
						modified = true;
					}
					if (handlerResult.structuredContent !== undefined) {
						currentEvent.structuredContent =
							handlerResult.structuredContent;
						modified = true;
					}
					if (handlerResult.isError !== undefined) {
						currentEvent.isError = handlerResult.isError;
						modified = true;
					}
					if (handlerResult.usage !== undefined) {
						currentEvent.usage = handlerResult.usage;
						modified = true;
					}
				} catch (err) {
					this.fail(ext.path, "tool_result", err);
				}
			}
		}

		if (!modified) {
			return undefined;
		}

		return {
			content: currentEvent.content,
			details: currentEvent.details,
			structuredContent: currentEvent.structuredContent,
			isError: currentEvent.isError,
			usage: currentEvent.usage,
		};
	}

	async emitToolCall(
		event: ToolCallEvent,
	): Promise<ToolCallEventResult | undefined> {
		const ctx = this.createContext();
		let result: ToolCallEventResult | undefined;

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"tool_call",
		)) {
			for (const handler of handlers) {
				try {
					const handlerResult = await handler(event, ctx);

					if (!handlerResult) continue;
					result = handlerResult as ToolCallEventResult;
					if (result.block) return result;
				} catch (err) {
					this.fail(ext.path, "tool_call", err);
				}
			}
		}

		return result;
	}

	async emitUserBash(
		event: UserBashEvent,
	): Promise<UserBashEventResult | undefined> {
		const ctx = this.createContext();

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"user_bash",
		)) {
			for (const handler of handlers) {
				try {
					const handlerResult = await handler(event, ctx);
					if (handlerResult === undefined) continue;
					if (!isUserBashEventResult(handlerResult)) {
						throw new Error("Invalid handler result");
					}
					return handlerResult;
				} catch (err) {
					this.fail(ext.path, "user_bash", err);
					throw err;
				}
			}
		}

		return undefined;
	}

	async emitContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
		const ctx = this.createContext();
		let currentMessages = structuredClone(messages);

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"context",
		)) {
			for (const handler of handlers) {
				try {
					const visibleMessages = currentMessages.filter(
						(message) => message.role !== "system",
					);
					const visibleSnapshot = visibleMessages.slice();
					const event: ContextEvent = {
						type: "context",
						messages: visibleMessages,
					};
					const handlerResult = (await handler(event, ctx)) as
						| ContextEventResult
						| undefined;

					const returned =
						handlerResult?.messages ??
						(sameMessages(visibleMessages, visibleSnapshot)
							? undefined
							: visibleMessages);
					if (!returned) continue;
					currentMessages = restoreSystemMessages(
						currentMessages,
						visibleSnapshot,
						returned,
					);
				} catch (err) {
					this.fail(ext.path, "context", err);
				}
			}
		}

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"context_with_system",
		)) {
			for (const handler of handlers) {
				try {
					const hadLeadingSystemMessage =
						currentMessages[0]?.role === "system";
					const event: ContextWithSystemEvent = {
						type: "context_with_system",
						messages: currentMessages,
					};
					const handlerResult = (await handler(event, ctx)) as
						| ContextEventResult
						| undefined;
					currentMessages = handlerResult?.messages ?? currentMessages;
					if (
						hadLeadingSystemMessage &&
						currentMessages[0]?.role !== "system"
					) {
						this.emitError({
							extensionPath: ext.path,
							event: "context_with_system",
							error:
								"Handler removed the leading system message; the " +
								"request has no prompt " +
								"or initial tool declarations. Keep it at index 0 or " +
								"replace a dropped " +
								"prefix with getCurrentSystemMessage()",
						});
					}
				} catch (err) {
					this.fail(ext.path, "context_with_system", err);
				}
			}
		}

		return currentMessages;
	}

	async emitBeforeProviderRequest(payload: unknown): Promise<unknown> {
		const ctx = this.createContext();
		let currentPayload = payload;

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"before_provider_request",
		)) {
			for (const handler of handlers) {
				try {
					const event: BeforeProviderRequestEvent = {
						type: "before_provider_request",
						payload: currentPayload,
					};
					const handlerResult = await handler(event, ctx);
					if (handlerResult !== undefined) {
						currentPayload = handlerResult;
					}
				} catch (err) {
					this.fail(ext.path, "before_provider_request", err);
				}
			}
		}

		return currentPayload;
	}

	async emitBeforeProviderHeaders(
		headers: ProviderHeaders,
	): Promise<ProviderHeaders> {
		const ctx = this.createContext();

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"before_provider_headers",
		)) {
			for (const handler of handlers) {
				try {
					const event: BeforeProviderHeadersEvent = {
						type: "before_provider_headers",
						headers,
					};
					await handler(event, ctx);
				} catch (err) {
					this.fail(ext.path, "before_provider_headers", err);
				}
			}
		}

		return headers;
	}

	async emitBeforeAgentStart(
		prompt: string,
		images: ImageContent[] | undefined,
		systemPromptOptions: BuildSystemPromptOptions,
	): Promise<BeforeAgentStartCombinedResult> {
		const currentOptions =
			normalizeBuildSystemPromptOptions(systemPromptOptions);
		const renderCurrentSystemPrompt = (): string =>
			buildSystemPrompt(currentOptions);
		const ctx = Object.defineProperties(
			{},
			Object.getOwnPropertyDescriptors(this.createContext()),
		) as ExtensionContext;
		ctx.getSystemPrompt = () => {
			this.assertActive();
			return renderCurrentSystemPrompt();
		};
		const messages: NonNullable<BeforeAgentStartEventResult["message"]>[] =
			[];

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"before_agent_start",
		)) {
			for (const handler of handlers) {
				try {
					const event: BeforeAgentStartEvent = {
						type: "before_agent_start",
						prompt,
						images,
						get systemPrompt() {
							return renderCurrentSystemPrompt();
						},
						systemPromptOptions: currentOptions,
					};
					const handlerResult = await handler(event, ctx);

					if (handlerResult) {
						const result = handlerResult as BeforeAgentStartEventResult;
						if (result.message) messages.push(result.message);
						if (result.systemPrompt !== undefined) {
							currentOptions.forceSystemPrompt = result.systemPrompt;
						}
					}
				} catch (err) {
					this.fail(ext.path, "before_agent_start", err);
				}
			}
		}

		return { messages, systemPromptOptions: currentOptions };
	}

	async emitResourcesDiscover(
		cwd: string,
		reason: ResourcesDiscoverEvent["reason"],
	): Promise<{
		skillPaths: Array<{ path: string; extensionPath: string }>;
		promptPaths: Array<{ path: string; extensionPath: string }>;
		themePaths: Array<{ path: string; extensionPath: string }>;
	}> {
		const ctx = this.createContext();
		const skillPaths: Array<{ path: string; extensionPath: string }> = [];
		const promptPaths: Array<{ path: string; extensionPath: string }> = [];
		const themePaths: Array<{ path: string; extensionPath: string }> = [];

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"resources_discover",
		)) {
			for (const handler of handlers) {
				try {
					const event: ResourcesDiscoverEvent = {
						type: "resources_discover",
						cwd,
						reason,
					};
					const handlerResult = await handler(event, ctx);
					const result = handlerResult as
						| ResourcesDiscoverResult
						| undefined;

					if (result?.skillPaths?.length) {
						skillPaths.push(
							...result.skillPaths.map((path) => ({
								path,
								extensionPath: ext.path,
							})),
						);
					}
					if (result?.promptPaths?.length) {
						promptPaths.push(
							...result.promptPaths.map((path) => ({
								path,
								extensionPath: ext.path,
							})),
						);
					}
					if (result?.themePaths?.length) {
						themePaths.push(
							...result.themePaths.map((path) => ({
								path,
								extensionPath: ext.path,
							})),
						);
					}
				} catch (err) {
					this.fail(ext.path, "resources_discover", err);
				}
			}
		}

		return { skillPaths, promptPaths, themePaths };
	}

	async emitInput(
		text: string,
		images: ImageContent[] | undefined,
		source: InputSource,
		streamingBehavior?: "steer" | "followUp",
	): Promise<InputEventResult> {
		const ctx = this.createContext();
		let currentText = text;
		let currentImages = images;

		for (const { ext, handlers } of snapshotEventHandlers(
			this.extensions,
			"input",
		)) {
			for (const handler of handlers) {
				try {
					const event: InputEvent = {
						type: "input",
						text: currentText,
						images: currentImages,
						source,
						streamingBehavior,
					};
					const result = (await handler(event, ctx)) as
						| InputEventResult
						| undefined;
					if (result?.action === "handled") return result;
					if (result?.action === "transform") {
						currentText = result.text;
						currentImages = result.images ?? currentImages;
					}
				} catch (err) {
					this.fail(ext.path, "input", err);
				}
			}
		}
		return currentText !== text || currentImages !== images
			? { action: "transform", text: currentText, images: currentImages }
			: { action: "continue" };
	}
}
