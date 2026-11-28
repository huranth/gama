// SESSION TYPES ---------------------------------------------------------------

import type {
	AgentTool,
	Runner,
	ThinkingLevel,
} from "@huranth/gama-agent-core";
import type { ImageContent, Model } from "@huranth/gama-ai/compat";
import type { CacheWarmer } from "../cache/warmer.ts";
import type {
	ExtensionCommandContextActions,
	ExtensionErrorListener,
	ExtensionMode,
	ExtensionUIContext,
	InputSource,
	PluginHost,
	SessionStartEvent,
	ShutdownHandler,
	ToolDefinition,
} from "../ext/index.ts";
import type { ModelHub } from "../model-run.ts";
import type { ResourceLoader } from "../resource-loader.ts";
import type { QueuedInputDisposition } from "../session-runtime/queue.ts";
import type { SessionStore } from "../sessions.ts";
import type { SettingsStore } from "../settings.ts";

// CONSTRUCTION ----------------------------------------------------------------

export type SessionCacheWarmer = Pick<
	CacheWarmer,
	"cancel" | "status" | "onAgentSettled" | "onModeChanged" | "onWarmed"
>;

// session config

export interface AgentSessionConfig {
	agent: Runner;
	sessionManager: SessionStore;
	settingsManager: SettingsStore;
	cwd: string;
	scopedModels?: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>;
	resourceLoader: ResourceLoader;
	customTools?: ToolDefinition[];
	modelRuntime: ModelHub;
	cacheWarmer?: SessionCacheWarmer;
	initialActiveToolNames?: string[];
	includeAllExtensionToolsOnStart?: boolean;
	usesDefaultTools?: boolean;
	allowedToolNames?: string[];
	excludedToolNames?: string[];
	baseToolsOverride?: Record<string, AgentTool>;
	extensionRunnerRef?: { current?: PluginHost };
	sessionStartEvent?: SessionStartEvent;
	appendSystemPrompt?: string;
	onAbort?: () => void;
}

// extension bindings

export interface ExtensionBindings {
	uiContext?: ExtensionUIContext;
	mode?: ExtensionMode;
	commandContextActions?: ExtensionCommandContextActions;
	abortHandler?: () => void;
	shutdownHandler?: ShutdownHandler;
	onError?: ExtensionErrorListener;
}

// prompt disposition

export type PromptDisposition = QueuedInputDisposition | "started";

// prompt options

export interface PromptOptions {
	expandPromptTemplates?: boolean;
	images?: ImageContent[];
	streamingBehavior?: "steer" | "followUp";
	source?: InputSource;
	preflightResult?: (disposition: PromptDisposition) => void;
}

// mutation options

export interface ModelMutationOptions {
	persist?: boolean;
}

// cycle result

export interface ModelCycleResult {
	model: Model<any>;
	thinkingLevel: ThinkingLevel;
	isScoped: boolean;
}
