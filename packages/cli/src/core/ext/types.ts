// EXT TYPES -------------------------------------------------------------------

import type {
	AgentMessage,
	AgentTool,
	AgentToolCallOutcome,
	AgentToolResult,
	AgentToolUpdateCallback,
	ThinkingLevel,
	ToolExecutionMode,
} from "@huranth/gama-agent-core";
import type {
	AnyModel,
	Api,
	AssistantMessageEvent,
	ClassifierApi,
	ConstrainedSamplingConfig,
	ImageApi,
	ImageContent,
	JsonValue,
	Message,
	Model,
	Provider,
	ProviderClassifier,
	ProviderHeaders,
	ProviderId,
	ProviderImages,
	RefreshModelsContext,
	ReplyStream,
	SimpleStreamOptions,
	TextContent,
	ToolResultMessage,
	TranscriptContext,
	Usage,
} from "@huranth/gama-ai";
import type {
	AutocompleteItem,
	AutocompleteProvider,
	Component,
	EditorComponent,
	EditorTheme,
	KeyId,
	OverlayHandle,
	OverlayOptions,
	TUI,
} from "@huranth/gama-tui";
import type { Static, TSchema } from "typebox";
import type { Theme } from "../../term/theme/theme.ts";
import type { BashResult } from "../bash-executor.ts";
import type { CompactionPreparation, CompactionResult } from "../comp/index.ts";
import type { EventBus } from "../event-bus.ts";
import type { ExecOptions, ExecResult } from "../exec.ts";
import type {
	ModelRoute,
	ModelRouteRequest,
	VirtualModelDefinition,
} from "../fake-models.ts";
import type { ReadonlyFooterDataProvider } from "../footer-data-provider.ts";
import type { Keymap } from "../hotkeys.ts";
import type { CustomMessage } from "../msg.ts";
import type { SourceInfo } from "../origin.ts";
import type { ScopedModel } from "../pick.ts";
import type { ModelRegistry } from "../roster.ts";
import type {
	BranchSummaryEntry,
	CompactionEntry,
	ContextEditEntry,
	CustomEntry,
	ProjectedSessionEntry,
	ReadonlySessionManager,
	SessionEntry,
	SessionStore,
} from "../sessions.ts";
import type { Settings } from "../settings.ts";
import type { SlashCommandInfo } from "../slash-commands.ts";
import type {
	BuildSystemPromptOptions,
	NormalizedBuildSystemPromptOptions,
} from "../system-prompt.ts";
import type { BashOperations } from "../tools/bash.ts";
import type { EditToolDetails } from "../tools/edit.ts";
import type {
	BashToolDetails,
	BashToolInput,
	EditToolInput,
	FindToolDetails,
	FindToolInput,
	GrepToolDetails,
	GrepToolInput,
	LsToolDetails,
	LsToolInput,
	PowerShellToolDetails,
	PowerShellToolInput,
	ReadToolDetails,
	ReadToolInput,
	WriteToolInput,
} from "../tools/index.ts";

// re-exports ------------------------------------------------------------------

export type { ExecOptions, ExecResult } from "../exec.ts";

export type {
	BuildSystemPromptOptions,
	NormalizedBuildSystemPromptOptions,
} from "../system-prompt.ts";

export type { AgentToolResult, AgentToolUpdateCallback, ToolExecutionMode };

export type { AppKeybinding, Keymap } from "../hotkeys.ts";

// TYPES -----------------------------------------------------------------------

export interface ExtensionUIDialogOptions {
	signal?: AbortSignal;
	timeout?: number;
}

// widget placement

export type WidgetPlacement = "aboveEditor" | "belowEditor";

// widget options

export interface ExtensionWidgetOptions {
	placement?: WidgetPlacement;
}

// input handler

export type TerminalInputHandler = (
	data: string,
) => { consume?: boolean; data?: string } | undefined;

// indicator options

export interface WorkingIndicatorOptions {
	frames?: string[];
	intervalMs?: number;
}

// provider factory

export type AutocompleteProviderFactory = (
	current: AutocompleteProvider,
) => AutocompleteProvider;

// editor factory

export type EditorFactory = (
	tui: TUI,
	theme: EditorTheme,
	keybindings: Keymap,
) => EditorComponent;

// extension uicontext

export interface ExtensionUIContext {
	select(
		title: string,
		options: string[],
		opts?: ExtensionUIDialogOptions,
	): Promise<string | undefined>;

	confirm(
		title: string,
		message: string,
		opts?: ExtensionUIDialogOptions,
	): Promise<boolean>;

	input(
		title: string,
		placeholder?: string,
		opts?: ExtensionUIDialogOptions,
	): Promise<string | undefined>;

	notify(message: string, type?: "info" | "warning" | "error"): void;

	onTerminalInput(handler: TerminalInputHandler): () => void;

	setStatus(key: string, text: string | undefined): void;

	setWorkingMessage(message?: string): void;

	setWorkingVisible(visible: boolean): void;

	setWorkingIndicator(options?: WorkingIndicatorOptions): void;

	setHiddenThinkingLabel(label?: string): void;

	setWidget(
		key: string,
		content: string[] | undefined,
		options?: ExtensionWidgetOptions,
	): void;
	setWidget(
		key: string,
		content:
			| ((tui: TUI, theme: Theme) => Component & { dispose?(): void })
			| undefined,
		options?: ExtensionWidgetOptions,
	): void;

	setFooter(
		factory:
			| ((
					tui: TUI,
					theme: Theme,
					footerData: ReadonlyFooterDataProvider,
			  ) => Component & { dispose?(): void })
			| undefined,
	): void;

	setHeader(
		factory:
			| ((tui: TUI, theme: Theme) => Component & { dispose?(): void })
			| undefined,
	): void;

	setTitle(title: string): void;

	custom<T>(
		factory: (
			tui: TUI,
			theme: Theme,
			keybindings: Keymap,
			done: (result: T) => void,
		) =>
			| (Component & { dispose?(): void })
			| Promise<Component & { dispose?(): void }>,
		options?: {
			overlay?: boolean;
			overlayOptions?: OverlayOptions | (() => OverlayOptions);
			onHandle?: (handle: OverlayHandle) => void;
		},
	): Promise<T>;

	pasteToEditor(text: string): void;

	setEditorText(text: string): void;

	getEditorText(): string;

	editor(title: string, prefill?: string): Promise<string | undefined>;

	addAutocompleteProvider(factory: AutocompleteProviderFactory): void;

	setEditorComponent(factory: EditorFactory | undefined): void;

	getEditorComponent(): EditorFactory | undefined;

	readonly theme: Theme;

	getAllThemes(): { name: string; path: string | undefined }[];

	getTheme(name: string): Theme | undefined;

	setTheme(theme: string | Theme): { success: boolean; error?: string };

	getToolsExpanded(): boolean;

	setToolsExpanded(expanded: boolean): void;
}

// context usage

export interface ContextUsage {
	tokens: number | null;
	contextWindow: number;
	percent: number | null;
}

// compact options

export interface CompactOptions {
	customInstructions?: string;
	onComplete?: (result: CompactionResult) => void;
	onError?: (error: Error) => void;
}

// extension mode

export type ExtensionMode = "tui" | "rpc" | "json" | "print";

// CONTEXTS --------------------------------------------------------------------

export interface ExtensionContext {
	ui: ExtensionUIContext;
	mode: ExtensionMode;
	hasUI: boolean;
	cwd: string;
	sessionManager: ReadonlySessionManager;
	modelRegistry: ModelRegistry;
	model: Model<Api> | undefined;
	scopedModels: readonly ScopedModel[];
	thinkingLevel?: ThinkingLevel;
	isIdle(): boolean;
	signal: AbortSignal | undefined;
	abort(): void;
	hasPendingMessages(): boolean;
	shutdown(): void;
	getContextUsage(): ContextUsage | undefined;
	compact(options?: CompactOptions): void;
	getSystemPrompt(): string;
}

// tool options

export interface ExecuteToolOptions {
	signal?: AbortSignal;
	onUpdate?: AgentToolUpdateCallback;
}

// tool context

export interface ExtensionToolContext extends ExtensionContext {
	readonly tools: readonly AgentTool[];
	executeTool(
		name: string,
		args: unknown,
		options?: ExecuteToolOptions,
	): Promise<AgentToolCallOutcome>;
}

// outgoing message

export type OutgoingMessage<T = unknown> = Pick<
	CustomMessage<T>,
	"customType" | "content" | "display" | "details"
>;

// session context

export interface ReplacedSessionContext extends ExtensionCommandContext {
	sendMessage<T = unknown>(
		message: OutgoingMessage<T>,
		options?: {
			triggerTurn?: boolean;
			deliverAs?: "steer" | "followUp" | "nextTurn";
		},
	): Promise<void>;

	sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: {
			deliverAs?: "steer" | "followUp";
			expandPromptTemplates?: boolean;
		},
	): Promise<void>;
}

// result options

export interface ToolRenderResultOptions {
	expanded: boolean;
	isPartial: boolean;
}

// tool context

export interface ToolRenderContext<TState = any, TArgs = any> {
	args: TArgs;
	toolCallId: string;
	invalidate: () => void;
	lastComponent: Component | undefined;
	state: TState;
	cwd: string;
	executionStarted: boolean;
	argsComplete: boolean;
	isPartial: boolean;
	expanded: boolean;
	showImages: boolean;
	isError: boolean;
}

// tool exposure

export type ToolExposure =
	| "direct"
	| "model-only"
	| "codemode"
	| "deferred"
	| "hidden";

// TOOLS -----------------------------------------------------------------------

export interface ToolAnnotations {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
}

// tool namespace

export interface ToolNamespace {
	name: string;
	description?: string;
	instructions?: string;
}

// tool loadout

export interface ToolLoadout {
	readonly declared: readonly AgentTool[];
	readonly callable: readonly AgentTool[];
	readonly registered: readonly AgentTool[];
	getExposure(name: string): ToolExposure;
	getNamespace(name: string): ToolNamespace | undefined;
}

// loadout changes

export interface ToolLoadoutChanges {
	descriptions?: Readonly<Record<string, string>>;
	hiddenDeclarations?: readonly string[];
}

// tool definition

export interface ToolDefinition<
	TParams extends TSchema = TSchema,
	TDetails = unknown,
	TState = any,
> {
	name: string;
	label: string;
	description: string;
	promptSnippet?: string;
	promptGuidelines?: string[];
	parameters: TParams;
	constrainedSampling?: false | ConstrainedSamplingConfig;
	renderShell?: "default" | "self";

	prepareArguments?: (args: unknown) => Static<TParams>;

	outputSchema?: TSchema;

	exposure?: ToolExposure;

	namespace?: ToolNamespace;

	annotations?: ToolAnnotations;

	dispose?(): void;

	defaultActive?: boolean;

	prepareLoadout?: (loadout: ToolLoadout) => ToolLoadoutChanges | undefined;

	executionMode?: ToolExecutionMode;

	execute(
		toolCallId: string,
		params: Static<TParams>,
		signal: AbortSignal | undefined,
		onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
		ctx: ExtensionToolContext,
	): Promise<AgentToolResult<TDetails>>;

	renderCall?: (
		args: Static<TParams>,
		theme: Theme,
		context: ToolRenderContext<TState, Static<TParams>>,
	) => Component;

	renderResult?: (
		result: AgentToolResult<TDetails>,
		options: ToolRenderResultOptions,
		theme: Theme,
		context: ToolRenderContext<TState, Static<TParams>>,
	) => Component;
}

// tool definition

type AnyToolDefinition = ToolDefinition<any, any, any>;

// call renderers

export type CallRenderers<
	TParams extends TSchema = TSchema,
	TDetails = unknown,
	TState = any,
> = Pick<
	ToolDefinition<TParams, TDetails, TState>,
	"renderCall" | "renderResult"
>;

// tool renderers

export type ToolRenderers = Pick<
	AnyToolDefinition,
	"renderShell" | "renderCall" | "renderResult"
>;

// renderer resolver

export type ToolRendererResolver = (
	toolName: string,
	next: () => ToolRenderers | undefined,
) => ToolRenderers | undefined;

// EVENT SHAPES ----------------------------------------------------------------

// discover event

export interface ResourcesDiscoverEvent {
	type: "resources_discover";
	cwd: string;
	reason: "startup" | "reload";
}

// discover result

export interface ResourcesDiscoverResult {
	skillPaths?: string[];
	promptPaths?: string[];
	themePaths?: string[];
}

// session-events --------------------------------------------------------------

export interface SessionStartEvent {
	type: "session_start";
	reason: "startup" | "reload" | "new" | "resume" | "fork";
	previousSessionFile?: string;
}

// changed event

export interface SessionInfoChangedEvent {
	type: "session_info_changed";
	name: string | undefined;
}

// switch event

export interface SessionBeforeSwitchEvent {
	type: "session_before_switch";
	reason: "new" | "resume";
	targetSessionFile?: string;
}

// fork event

export interface SessionBeforeForkEvent {
	type: "session_before_fork";
	entryId: string;
	position: "before" | "at";
}

// compact event

export interface SessionBeforeCompactEvent {
	type: "session_before_compact";
	preparation: CompactionPreparation;
	branchEntries: SessionEntry[];
	customInstructions?: string;
	reason: "manual" | "threshold" | "overflow";
	willRetry: boolean;
	signal: AbortSignal;
}

// compact event

export interface SessionCompactEvent {
	type: "session_compact";
	compactionEntry: CompactionEntry;
	fromExtension: boolean;
	reason: "manual" | "threshold" | "overflow";
	willRetry: boolean;
}

// failed event

export interface SessionCompactFailedEvent {
	type: "session_compact_failed";
	reason: "manual" | "threshold" | "overflow";
	errorMessage?: string;
	aborted: boolean;
	willRetry: boolean;
	fromExtension: boolean;
}

// shutdown event

export interface SessionShutdownEvent {
	type: "session_shutdown";
	reason: "quit" | "reload" | "new" | "resume" | "fork";
	targetSessionFile?: string;
}

// tree preparation

export interface TreePreparation {
	targetId: string;
	oldLeafId: string | null;
	commonAncestorId: string | null;
	entriesToSummarize: SessionEntry[];
	userWantsSummary: boolean;
	customInstructions?: string;
	replaceInstructions?: boolean;
	label?: string;
}

// tree event

export interface SessionBeforeTreeEvent {
	type: "session_before_tree";
	preparation: TreePreparation;
	signal: AbortSignal;
}

// tree event

export interface SessionTreeEvent {
	type: "session_tree";
	newLeafId: string | null;
	oldLeafId: string | null;
	summaryEntry?: BranchSummaryEntry;
	fromExtension?: boolean;
}

// session event

export type SessionEvent =
	| SessionStartEvent
	| SessionInfoChangedEvent
	| SessionBeforeSwitchEvent
	| SessionBeforeForkEvent
	| SessionBeforeCompactEvent
	| SessionCompactEvent
	| SessionCompactFailedEvent
	| SessionShutdownEvent
	| SessionBeforeTreeEvent
	| SessionTreeEvent;

// context event

export interface ContextEvent {
	type: "context";
	messages: AgentMessage[];
}

// system event

export interface ContextWithSystemEvent {
	type: "context_with_system";
	messages: AgentMessage[];
}

// request event

export interface BeforeProviderRequestEvent {
	type: "before_provider_request";
	payload: unknown;
}

// headers event

export interface BeforeProviderHeadersEvent {
	type: "before_provider_headers";
	headers: ProviderHeaders;
}

// response event

export interface AfterProviderResponseEvent {
	type: "after_provider_response";
	status: number;
	headers: Record<string, string>;
}

// stream event

export interface ProviderStreamEvent {
	type: "provider_stream_event";
	provider: ProviderId;
	api: Api;
	model: string;
	data: unknown;
}

// agent event

export interface BeforeAgentStartEvent {
	type: "before_agent_start";
	prompt: string;
	images?: ImageContent[];
	readonly systemPrompt: string;
	systemPromptOptions: NormalizedBuildSystemPromptOptions;
}

// agent event

export interface AgentStartEvent {
	type: "agent_start";
}

// end event

export interface AgentEndEvent {
	type: "agent_end";
	messages: AgentMessage[];
}

// activity outcome

export type AgentActivityOutcome = "completed" | "aborted" | "error";

// entry draft

export interface CustomEntryDraft {
	type: "custom";
	customType: string;
	data?: unknown;
}

// entry draft

export interface CustomMessageEntryDraft {
	type: "custom_message";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	display: boolean;
	details?: unknown;
}

// entry draft

export interface ContextEditEntryDraft {
	type: "context_edit";
	targetId: string;
	replacement: ContextEditEntry["replacement"];
}

// entry draft

export interface CompactionEntryDraft {
	type: "compaction";
	summary: string;
	firstKeptEntryId: string | null;
	details?: unknown;
	usage?: Usage;
}

// boundary draft

export type SessionBoundaryDraft =
	| CustomEntryDraft
	| CustomMessageEntryDraft
	| ContextEditEntryDraft
	| CompactionEntryDraft;

// context preview

export interface BoundaryContextPreview {
	contextEntries: ProjectedSessionEntry[];
	contextMessages: AgentMessage[];
	llmMessages: Message[];
	pendingMessages: AgentMessage[];
	canContinue: boolean;
}

// boundary state

export interface BoundaryState {
	entries: SessionBoundaryDraft[];
	continue: boolean;
	context: BoundaryContextPreview;
	outcome: AgentActivityOutcome;
}

// boundary result

export interface BoundaryResult {
	entries?: SessionBoundaryDraft[];
	continue?: boolean;
}

// settle event

export interface AgentBeforeSettleEvent extends BoundaryState {
	type: "agent_before_settle";
}

// settled event

export interface AgentSettledEvent {
	type: "agent_settled";
}

// uiprompt kind

export type UIPromptKind = "select" | "confirm" | "input" | "editor" | "custom";

// uiprompt event

export interface UIPromptStartEvent {
	type: "ui_prompt_start";
	reason: "ui_prompt";
	kind: UIPromptKind;
	title?: string;
}

// end event

export interface UIPromptEndEvent {
	type: "ui_prompt_end";
	reason: "ui_prompt";
	kind: UIPromptKind;
	title?: string;
}

// turn event

export interface TurnStartEvent {
	type: "turn_start";
	turnIndex: number;
	timestamp: number;
}

// end event

export interface TurnEndEvent extends BoundaryState {
	type: "turn_end";
	turnIndex: number;
	message: AgentMessage;
	toolResults: ToolResultMessage[];
	messageEntryId: string;
	toolResultEntryIds: string[];
}

// message event

export interface MessageStartEvent {
	type: "message_start";
	message: AgentMessage;
}

// update event

export interface MessageUpdateEvent {
	type: "message_update";
	message: AgentMessage;
	assistantMessageEvent: AssistantMessageEvent;
}

// end event

export interface MessageEndEvent {
	type: "message_end";
	message: AgentMessage;
}

// execution event

export interface ToolExecutionStartEvent {
	type: "tool_execution_start";
	toolCallId: string;
	toolName: string;
	args: any;
	parentToolCallId?: string;
}

// update event

export interface ToolExecutionUpdateEvent {
	type: "tool_execution_update";
	toolCallId: string;
	toolName: string;
	args: any;
	partialResult: any;
	parentToolCallId?: string;
}

// end event

export interface ToolExecutionEndEvent {
	type: "tool_execution_end";
	toolCallId: string;
	toolName: string;
	result: any;
	isError: boolean;
	parentToolCallId?: string;
}

// select source

export type ModelSelectSource = "set" | "cycle" | "restore";

// select event

export interface ModelSelectEvent {
	type: "model_select";
	model: Model<Api>;
	previousModel: Model<Api> | undefined;
	source: ModelSelectSource;
}

// select event

export interface ThinkingLevelSelectEvent {
	type: "thinking_level_select";
	level: ThinkingLevel;
	previousLevel: ThinkingLevel;
}

// bash event

export interface UserBashEvent {
	type: "user_bash";
	command: string;
	excludeFromContext: boolean;
	cwd: string;
}

// input source

export type InputSource = "interactive" | "rpc" | "extension";

// input event

export interface InputEvent {
	type: "input";
	text: string;
	images?: ImageContent[];
	source: InputSource;
	streamingBehavior?: "steer" | "followUp";
}

// event result

export type InputEventResult =
	| { action: "continue" }
	| { action: "transform"; text: string; images?: ImageContent[] }
	| { action: "handled" };

// tool-events -----------------------------------------------------------------

interface ToolCallEventBase {
	type: "tool_call";
	toolCallId: string;
	parentToolCallId?: string;
}

// call event

export interface BashToolCallEvent extends ToolCallEventBase {
	toolName: "bash";
	input: BashToolInput;
}

// call event

export interface PowerShellToolCallEvent extends ToolCallEventBase {
	toolName: "powershell";
	input: PowerShellToolInput;
}

// call event

export interface ReadToolCallEvent extends ToolCallEventBase {
	toolName: "read";
	input: ReadToolInput;
}

// call event

export interface EditToolCallEvent extends ToolCallEventBase {
	toolName: "edit";
	input: EditToolInput;
}

// call event

export interface WriteToolCallEvent extends ToolCallEventBase {
	toolName: "write";
	input: WriteToolInput;
}

// call event

export interface GrepToolCallEvent extends ToolCallEventBase {
	toolName: "grep";
	input: GrepToolInput;
}

// call event

export interface FindToolCallEvent extends ToolCallEventBase {
	toolName: "find";
	input: FindToolInput;
}

// call event

export interface LsToolCallEvent extends ToolCallEventBase {
	toolName: "ls";
	input: LsToolInput;
}

// call event

export interface CustomToolCallEvent extends ToolCallEventBase {
	toolName: string;
	input: Record<string, unknown>;
}

// call event

export type ToolCallEvent =
	| BashToolCallEvent
	| PowerShellToolCallEvent
	| ReadToolCallEvent
	| EditToolCallEvent
	| WriteToolCallEvent
	| GrepToolCallEvent
	| FindToolCallEvent
	| LsToolCallEvent
	| CustomToolCallEvent;

// RESULTS ---------------------------------------------------------------------

interface ToolResultEventBase {
	type: "tool_result";
	toolCallId: string;
	parentToolCallId?: string;
	input: Record<string, unknown>;
	content: (TextContent | ImageContent)[];
	structuredContent?: JsonValue;
	isError: boolean;
	usage?: Usage;
}

// result event

export interface BashToolResultEvent extends ToolResultEventBase {
	toolName: "bash";
	details: BashToolDetails | undefined;
}

// result event

export interface PowerShellToolResultEvent extends ToolResultEventBase {
	toolName: "powershell";
	details: PowerShellToolDetails | undefined;
}

// result event

export interface ReadToolResultEvent extends ToolResultEventBase {
	toolName: "read";
	details: ReadToolDetails | undefined;
}

// result event

export interface EditToolResultEvent extends ToolResultEventBase {
	toolName: "edit";
	details: EditToolDetails | undefined;
}

// result event

export interface WriteToolResultEvent extends ToolResultEventBase {
	toolName: "write";
	details: undefined;
}

// result event

export interface GrepToolResultEvent extends ToolResultEventBase {
	toolName: "grep";
	details: GrepToolDetails | undefined;
}

// result event

export interface FindToolResultEvent extends ToolResultEventBase {
	toolName: "find";
	details: FindToolDetails | undefined;
}

// result event

export interface LsToolResultEvent extends ToolResultEventBase {
	toolName: "ls";
	details: LsToolDetails | undefined;
}

// result event

export interface CustomToolResultEvent extends ToolResultEventBase {
	toolName: string;
	details: unknown;
}

// result event

export type ToolResultEvent =
	| BashToolResultEvent
	| PowerShellToolResultEvent
	| ReadToolResultEvent
	| EditToolResultEvent
	| WriteToolResultEvent
	| GrepToolResultEvent
	| FindToolResultEvent
	| LsToolResultEvent
	| CustomToolResultEvent;

// EVENT UNION -----------------------------------------------------------------

export type ExtensionEvent =
	| ResourcesDiscoverEvent
	| SessionEvent
	| ContextEvent
	| ContextWithSystemEvent
	| BeforeProviderRequestEvent
	| BeforeProviderHeadersEvent
	| AfterProviderResponseEvent
	| ProviderStreamEvent
	| BeforeAgentStartEvent
	| AgentStartEvent
	| AgentEndEvent
	| AgentBeforeSettleEvent
	| AgentSettledEvent
	| UIPromptStartEvent
	| UIPromptEndEvent
	| TurnStartEvent
	| TurnEndEvent
	| MessageStartEvent
	| MessageUpdateEvent
	| MessageEndEvent
	| ToolExecutionStartEvent
	| ToolExecutionUpdateEvent
	| ToolExecutionEndEvent
	| ModelSelectEvent
	| ThinkingLevelSelectEvent
	| UserBashEvent
	| InputEvent
	| ToolCallEvent
	| ToolResultEvent;

// event result

export interface ContextEventResult {
	messages?: AgentMessage[];
}

// event result

export type TurnEndEventResult = BoundaryResult;

// event result

export type AgentBeforeSettleEventResult = BoundaryResult;

// event result

export type BeforeProviderRequestEventResult = unknown;

// event result

export interface ToolCallEventResult {
	block?: boolean;
	reason?: string;
	terminate?: boolean;
}

// event result

export type UserBashEventResult =
	| {
			operations: BashOperations;
			result?: never;
	  }
	| {
			operations?: never;
			result: BashResult;
	  };

// event result

export interface ToolResultEventResult {
	content?: (TextContent | ImageContent)[];
	details?: unknown;
	structuredContent?: JsonValue;
	isError?: boolean;
	usage?: Usage;
}

// event result

export interface MessageEndEventResult {
	message?: AgentMessage;
}

// event result

export interface BeforeAgentStartEventResult {
	message?: OutgoingMessage;
	systemPrompt?: string;
}

// switch result

export interface SessionBeforeSwitchResult {
	cancel?: boolean;
}

// fork result

export interface SessionBeforeForkResult {
	cancel?: boolean;
	skipConversationRestore?: boolean;
}

// compact result

export interface SessionBeforeCompactResult {
	cancel?: boolean;
	compaction?: CompactionResult;
}

// tree result

export interface SessionBeforeTreeResult {
	cancel?: boolean;
	summary?: {
		summary: string;
		details?: unknown;
		usage?: Usage;
	};
	customInstructions?: string;
	replaceInstructions?: boolean;
	label?: string;
}

// RENDER ----------------------------------------------------------------------

export interface MessageRenderOptions {
	expanded: boolean;
	outputPad: number;
}

// transform context

export interface MarkdownTransformContext {
	messageType: "user" | "assistant" | "assistant-thinking";
	isStreaming: boolean;
	availableWidth: number;
}

// markdown transformer

export type MarkdownTransformer = (
	markdown: string,
	context: MarkdownTransformContext,
) => string;

// entry options

export interface EntryRenderOptions {
	expanded: boolean;
}

// message renderer

export type MessageRenderer<T = unknown> = (
	message: CustomMessage<T>,
	options: MessageRenderOptions,
	theme: Theme,
) => Component | undefined;

// entry renderer

export type EntryRenderer<T = unknown> = (
	entry: CustomEntry<T>,
	options: EntryRenderOptions,
	theme: Theme,
) => Component | undefined;

// registered command

export interface RegisteredCommand {
	name: string;
	sourceInfo: SourceInfo;
	description?: string;
	getArgumentCompletions?: (
		argumentPrefix: string,
	) => AutocompleteItem[] | null | Promise<AutocompleteItem[] | null>;
	handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
}

// resolved command

export interface ResolvedCommand extends RegisteredCommand {
	invocationName: string;
}

// extension handler

export type ExtensionHandler<E, R = undefined> = (
	event: E,
	ctx: ExtensionContext,
	// biome-ignore lint/suspicious/noConfusingVoidType: void
) => Promise<R | void> | R | void;

// CONTEXTS AND API ------------------------------------------------------------

export interface ExtensionAPI {
	on(
		event: "resources_discover",
		handler: ExtensionHandler<
			ResourcesDiscoverEvent,
			ResourcesDiscoverResult
		>,
	): () => void;
	on(
		event: "session_start",
		handler: ExtensionHandler<SessionStartEvent>,
	): () => void;
	on(
		event: "session_info_changed",
		handler: ExtensionHandler<SessionInfoChangedEvent>,
	): () => void;
	on(
		event: "session_before_switch",
		handler: ExtensionHandler<
			SessionBeforeSwitchEvent,
			SessionBeforeSwitchResult
		>,
	): () => void;
	on(
		event: "session_before_fork",
		handler: ExtensionHandler<
			SessionBeforeForkEvent,
			SessionBeforeForkResult
		>,
	): () => void;
	on(
		event: "session_before_compact",
		handler: ExtensionHandler<
			SessionBeforeCompactEvent,
			SessionBeforeCompactResult
		>,
	): () => void;
	on(
		event: "session_compact",
		handler: ExtensionHandler<SessionCompactEvent>,
	): () => void;
	on(
		event: "session_compact_failed",
		handler: ExtensionHandler<SessionCompactFailedEvent>,
	): () => void;
	on(
		event: "session_shutdown",
		handler: ExtensionHandler<SessionShutdownEvent>,
	): () => void;
	on(
		event: "session_before_tree",
		handler: ExtensionHandler<
			SessionBeforeTreeEvent,
			SessionBeforeTreeResult
		>,
	): () => void;
	on(
		event: "session_tree",
		handler: ExtensionHandler<SessionTreeEvent>,
	): () => void;
	on(
		event: "context",
		handler: ExtensionHandler<ContextEvent, ContextEventResult>,
	): () => void;
	on(
		event: "context_with_system",
		handler: ExtensionHandler<ContextWithSystemEvent, ContextEventResult>,
	): () => void;
	on(
		event: "before_provider_request",
		handler: ExtensionHandler<
			BeforeProviderRequestEvent,
			BeforeProviderRequestEventResult
		>,
	): () => void;
	on(
		event: "before_provider_headers",
		handler: ExtensionHandler<BeforeProviderHeadersEvent>,
	): () => void;
	on(
		event: "after_provider_response",
		handler: ExtensionHandler<AfterProviderResponseEvent>,
	): () => void;
	on(
		event: "provider_stream_event",
		handler: ExtensionHandler<ProviderStreamEvent>,
	): () => void;
	on(
		event: "before_agent_start",
		handler: ExtensionHandler<
			BeforeAgentStartEvent,
			BeforeAgentStartEventResult
		>,
	): () => void;
	on(
		event: "agent_start",
		handler: ExtensionHandler<AgentStartEvent>,
	): () => void;
	on(event: "agent_end", handler: ExtensionHandler<AgentEndEvent>): () => void;
	on(
		event: "agent_before_settle",
		handler: ExtensionHandler<
			AgentBeforeSettleEvent,
			AgentBeforeSettleEventResult
		>,
	): () => void;
	on(
		event: "agent_settled",
		handler: ExtensionHandler<AgentSettledEvent>,
	): () => void;
	on(
		event: "ui_prompt_start",
		handler: ExtensionHandler<UIPromptStartEvent>,
	): () => void;
	on(
		event: "ui_prompt_end",
		handler: ExtensionHandler<UIPromptEndEvent>,
	): () => void;
	on(
		event: "turn_start",
		handler: ExtensionHandler<TurnStartEvent>,
	): () => void;
	on(
		event: "turn_end",
		handler: ExtensionHandler<TurnEndEvent, TurnEndEventResult>,
	): () => void;
	on(
		event: "message_start",
		handler: ExtensionHandler<MessageStartEvent>,
	): () => void;
	on(
		event: "message_update",
		handler: ExtensionHandler<MessageUpdateEvent>,
	): () => void;
	on(
		event: "message_end",
		handler: ExtensionHandler<MessageEndEvent, MessageEndEventResult>,
	): () => void;
	on(
		event: "tool_execution_start",
		handler: ExtensionHandler<ToolExecutionStartEvent>,
	): () => void;
	on(
		event: "tool_execution_update",
		handler: ExtensionHandler<ToolExecutionUpdateEvent>,
	): () => void;
	on(
		event: "tool_execution_end",
		handler: ExtensionHandler<ToolExecutionEndEvent>,
	): () => void;
	on(
		event: "model_select",
		handler: ExtensionHandler<ModelSelectEvent>,
	): () => void;
	on(
		event: "thinking_level_select",
		handler: ExtensionHandler<ThinkingLevelSelectEvent>,
	): () => void;
	on(
		event: "tool_call",
		handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>,
	): () => void;
	on(
		event: "tool_result",
		handler: ExtensionHandler<ToolResultEvent, ToolResultEventResult>,
	): () => void;
	on(
		event: "user_bash",
		handler: ExtensionHandler<UserBashEvent, UserBashEventResult>,
	): () => void;
	on(
		event: "input",
		handler: ExtensionHandler<InputEvent, InputEventResult>,
	): () => void;

	registerTool<
		TParams extends TSchema = TSchema,
		TDetails = unknown,
		TState = any,
	>(tool: ToolDefinition<TParams, TDetails, TState>): void;

	registerCommand(
		name: string,
		options: Omit<RegisteredCommand, "name" | "sourceInfo">,
	): void;

	registerShortcut(
		shortcut: KeyId,
		options: Omit<ExtensionShortcut, "shortcut" | "extensionPath">,
	): void;

	registerFlag(
		name: string,
		options:
			| {
					description?: string;
					type: "boolean";
					default?: boolean;
			  }
			| {
					description?: string;
					type: "string";
					default?: string;
			  },
	): void;

	getFlag(name: string): boolean | string | undefined;

	registerMessageRenderer<T = unknown>(
		customType: string,
		renderer: MessageRenderer<T>,
	): void;

	registerMarkdownTransformer(transformer: MarkdownTransformer): void;

	registerEntryRenderer<T = unknown>(
		customType: string,
		renderer: EntryRenderer<T>,
	): void;

	registerToolRenderer(resolver: ToolRendererResolver): void;

	sendMessage: SendMessageHandler;

	sendUserMessage: SendUserMessageHandler;

	appendEntry: AppendEntryHandler;

	setSessionName: SetSessionNameHandler;

	getSessionName: GetSessionNameHandler;

	setLabel: SetLabelHandler;

	exec(
		command: string,
		args: string[],
		options?: ExecOptions,
	): Promise<ExecResult>;

	getActiveTools: GetActiveToolsHandler;

	getAllTools: GetAllToolsHandler;

	getSettings: GetSettingsHandler;

	setActiveTools: SetActiveToolsHandler;

	getCommands: GetCommandsHandler;

	setModel: SetModelHandler;

	getThinkingLevel: GetThinkingLevelHandler;

	setThinkingLevel: SetThinkingLevelHandler;

	registerProvider(provider: Provider): void;
	registerProvider(name: string, config: ProviderConfig): void;

	unregisterProvider(name: string): void;

	registerVirtualModel<TState = unknown>(
		model: ExtensionVirtualModel<TState>,
	): void;

	unregisterVirtualModel(provider: string, id: string): void;

	events: EventBus;
}

// virtual model

export interface ExtensionVirtualModel<TState = unknown>
	extends Omit<VirtualModelDefinition<TState>, "route"> {
	route(
		request: ModelRouteRequest<TState>,
		ctx: ExtensionContext,
	): ModelRoute<TState> | Promise<ModelRoute<TState>>;
}

// PROVIDERS -------------------------------------------------------------------

export interface ProviderConfig {
	name?: string;
	baseUrl?: string;
	apiKey?: string;
	api?: Api;
	streamSimple?: (
		model: Model<Api>,
		context: TranscriptContext,
		options?: SimpleStreamOptions,
	) => ReplyStream;
	images?: Partial<Record<ImageApi, ProviderImages>>;
	classifiers?: Partial<Record<ClassifierApi, ProviderClassifier>>;
	headers?: Record<string, string>;
	authHeader?: boolean;
	models?: ProviderModelConfig[];
	refreshModels?(
		context: RefreshModelsContext,
	): Promise<ProviderModelConfig[]>;
}

// config base

interface ProviderModelConfigBase {
	id: string;
	name: string;
	api?: string;
	baseUrl?: string;
	input: ("text" | "image")[];
	inputLimits?: AnyModel["inputLimits"];
	cost: AnyModel["cost"];
	headers?: Record<string, string>;
}

// model config

export interface ProviderChatModelConfig extends ProviderModelConfigBase {
	type?: "chat";
	api?: Api;
	reasoning: boolean;
	thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
	promptCache?: Model<Api>["promptCache"];
	contextWindow: number;
	maxTokens: number;
	samplingParams?: Record<string, unknown>;
	compat?: Model<Api>["compat"];
}

// model config

export interface ProviderImageModelConfig extends ProviderModelConfigBase {
	type: "image";
	api?: ImageApi;
	output: ("text" | "image")[];
}

// model config

export interface ProviderClassifierModelConfig extends ProviderModelConfigBase {
	type: "classifier";
	api?: ClassifierApi;
	contextWindow: number;
}

// model config

export type ProviderModelConfig =
	| ProviderChatModelConfig
	| ProviderImageModelConfig
	| ProviderClassifierModelConfig;

// extension factory

export type ExtensionFactory = (gama: ExtensionAPI) => void | Promise<void>;

// inline extension

export type InlineExtension =
	| ExtensionFactory
	| {
			name: string;
			factory: ExtensionFactory;
			hidden?: boolean;
			replaceable?: boolean;
			builtin?: boolean;
	  };

// registered tool

export interface RegisteredTool {
	definition: ToolDefinition;
	sourceInfo: SourceInfo;
}

// extension flag

export interface ExtensionFlag {
	name: string;
	description?: string;
	type: "boolean" | "string";
	default?: boolean | string;
	extensionPath: string;
}

// extension shortcut

export interface ExtensionShortcut {
	shortcut: KeyId;
	description?: string;
	handler: (ctx: ExtensionContext) => Promise<void> | void;
	extensionPath: string;
}

// handler fn

export type HandlerFn = (...args: unknown[]) => Promise<unknown>;

// message handler

export type SendMessageHandler = <T = unknown>(
	message: OutgoingMessage<T>,
	options?: {
		triggerTurn?: boolean;
		deliverAs?: "steer" | "followUp" | "nextTurn";
	},
) => void;

// message handler

export type SendUserMessageHandler = (
	content: string | (TextContent | ImageContent)[],
	options?: {
		deliverAs?: "steer" | "followUp";
		expandPromptTemplates?: boolean;
	},
) => void;

// entry handler

export type AppendEntryHandler = <T = unknown>(
	customType: string,
	data?: T,
) => void;

// name handler

export type SetSessionNameHandler = (name: string) => void;

// name handler

export type GetSessionNameHandler = () => string | undefined;

// tools handler

export type GetActiveToolsHandler = () => string[];

// tool info

export type ToolInfo = Pick<
	ToolDefinition,
	"name" | "description" | "parameters" | "promptGuidelines"
> & {
	exposure: ToolExposure;
	namespace?: ToolNamespace;
	annotations?: ToolAnnotations;
	sourceInfo: SourceInfo;
};

// tools handler

export type GetAllToolsHandler = () => ToolInfo[];

// settings handler

export type GetSettingsHandler = () => Settings;

// commands handler

export type GetCommandsHandler = () => SlashCommandInfo[];

// tools handler

export type SetActiveToolsHandler = (toolNames: string[]) => void;

// tools handler

export type RefreshToolsHandler = () => void;

// model handler

export type SetModelHandler = (model: Model<Api>) => Promise<boolean>;

// level handler

export type GetThinkingLevelHandler = () => ThinkingLevel;

// level handler

export type SetThinkingLevelHandler = (level: ThinkingLevel) => void;

// label handler

export type SetLabelHandler = (
	entryId: string,
	label: string | undefined,
) => void;

// RUNTIME ---------------------------------------------------------------------

export interface ExtensionRuntimeState {
	flagValues: Map<string, boolean | string>;
	pendingProviderRegistrations: Array<{
		name: string;
		config: ProviderConfig;
		extensionPath: string;
	}>;
	pendingNativeProviderRegistrations: Array<{
		provider: Provider;
		extensionPath: string;
	}>;
	pendingVirtualModelRegistrations: Array<{
		definition: VirtualModelDefinition;
		extensionPath: string;
	}>;
	createContext: () => ExtensionContext;
	assertActive: () => void;
	invalidate: (message?: string) => void;
	trackEventBusSubscription: (unsubscribe: () => void) => () => void;
	registerProvider: (
		name: string,
		config: ProviderConfig,
		extensionPath?: string,
	) => void;
	registerNativeProvider: (provider: Provider, extensionPath?: string) => void;
	unregisterProvider: (name: string, extensionPath?: string) => void;
	registerVirtualModel: (
		definition: VirtualModelDefinition,
		extensionPath?: string,
	) => void;
	unregisterVirtualModel: (provider: string, id: string) => void;
}

// extension actions

export interface ExtensionActions {
	sendMessage: SendMessageHandler;
	sendUserMessage: SendUserMessageHandler;
	appendEntry: AppendEntryHandler;
	setSessionName: SetSessionNameHandler;
	getSessionName: GetSessionNameHandler;
	setLabel: SetLabelHandler;
	getActiveTools: GetActiveToolsHandler;
	getAllTools: GetAllToolsHandler;
	getSettings: GetSettingsHandler;
	setActiveTools: SetActiveToolsHandler;
	refreshTools: RefreshToolsHandler;
	getCommands: GetCommandsHandler;
	setModel: SetModelHandler;
	getThinkingLevel: GetThinkingLevelHandler;
	setThinkingLevel: SetThinkingLevelHandler;
}

// context actions

export interface ExtensionContextActions {
	getModel: () => Model<Api> | undefined;
	getScopedModels: () => readonly ScopedModel[];
	isIdle: () => boolean;
	getSignal: () => AbortSignal | undefined;
	abort: () => void;
	hasPendingMessages: () => boolean;
	shutdown: () => void;
	getContextUsage: () => ContextUsage | undefined;
	compact: (options?: CompactOptions) => void;
	getSystemPrompt: () => string;
	getSystemPromptOptions?: () => BuildSystemPromptOptions;
	executeTool?: (
		callerId: string,
		name: string,
		args: unknown,
		options: ExecuteToolOptions,
	) => Promise<AgentToolCallOutcome>;
	getCallableTools?: () => readonly AgentTool[];
}

// context actions

export interface ExtensionCommandContextActions {
	waitForIdle: () => Promise<void>;
	newSession: (options?: {
		parentSession?: string;
		setup?: (sessionManager: SessionStore) => Promise<void>;
		withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
	}) => Promise<{ cancelled: boolean }>;
	fork: (
		entryId: string,
		options?: {
			position?: "before" | "at";
			withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
		},
	) => Promise<{ cancelled: boolean }>;
	navigateTree: (
		targetId: string,
		options?: {
			summarize?: boolean;
			customInstructions?: string;
			replaceInstructions?: boolean;
			label?: string;
		},
	) => Promise<{ cancelled: boolean }>;
	switchSession: (
		sessionPath: string,
		options?: {
			withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
		},
	) => Promise<{ cancelled: boolean }>;
	reload: () => Promise<void>;
}

// command context

export interface ExtensionCommandContext
	extends ExtensionContext,
		ExtensionCommandContextActions {
	getSystemPromptOptions(): BuildSystemPromptOptions;
}

// extension runtime

export type ExtensionRuntime = ExtensionRuntimeState & ExtensionActions;

// extension

export interface Extension {
	path: string;
	resolvedPath: string;
	hidden?: boolean;
	replaceable?: boolean;
	sourceInfo: SourceInfo;
	handlers: Map<string, HandlerFn[]>;
	tools: Map<string, RegisteredTool>;
	messageRenderers: Map<string, MessageRenderer>;
	toolRenderers?: ToolRendererResolver[];
	markdownTransformer?: MarkdownTransformer;
	entryRenderers?: Map<string, EntryRenderer>;
	commands: Map<string, RegisteredCommand>;
	flags: Map<string, ExtensionFlag>;
	shortcuts: Map<KeyId, ExtensionShortcut>;
}

// extensions result

export interface LoadExtensionsResult {
	extensions: Extension[];
	errors: Array<{ path: string; error: string }>;
	warnings?: Array<{ path: string; warning: string }>;
	runtime: ExtensionRuntime;
}

// CONSTANTS -------------------------------------------------------------------

export const STALE_CONTEXT_MESSAGE = "Extension context expired, reload";

// extension error

export interface ExtensionError {
	extensionPath: string;
	event: string;
	error: string;
	stack?: string;
}

// HELPERS ---------------------------------------------------------------------

export function defineTool<
	TParams extends TSchema,
	TDetails = unknown,
	TState = any,
>(
	tool: ToolDefinition<TParams, TDetails, TState>,
): ToolDefinition<TParams, TDetails, TState> & AnyToolDefinition {
	return tool as ToolDefinition<TParams, TDetails, TState> & AnyToolDefinition;
}

// tool result

export function isBashToolResult(e: ToolResultEvent): e is BashToolResultEvent {
	return e.toolName === "bash";
}

// tool result

export function isPowerShellToolResult(
	e: ToolResultEvent,
): e is PowerShellToolResultEvent {
	return e.toolName === "powershell";
}

// tool result

export function isReadToolResult(e: ToolResultEvent): e is ReadToolResultEvent {
	return e.toolName === "read";
}

// tool result

export function isEditToolResult(e: ToolResultEvent): e is EditToolResultEvent {
	return e.toolName === "edit";
}

// tool result

export function isWriteToolResult(
	e: ToolResultEvent,
): e is WriteToolResultEvent {
	return e.toolName === "write";
}

// tool result

export function isGrepToolResult(e: ToolResultEvent): e is GrepToolResultEvent {
	return e.toolName === "grep";
}

// tool result

export function isFindToolResult(e: ToolResultEvent): e is FindToolResultEvent {
	return e.toolName === "find";
}

// tool result

export function isLsToolResult(e: ToolResultEvent): e is LsToolResultEvent {
	return e.toolName === "ls";
}

// event type

export function isToolCallEventType(
	toolName: "bash",
	event: ToolCallEvent,
): event is BashToolCallEvent;

export function isToolCallEventType(
	toolName: "powershell",
	event: ToolCallEvent,
): event is PowerShellToolCallEvent;

export function isToolCallEventType(
	toolName: "read",
	event: ToolCallEvent,
): event is ReadToolCallEvent;

export function isToolCallEventType(
	toolName: "edit",
	event: ToolCallEvent,
): event is EditToolCallEvent;

export function isToolCallEventType(
	toolName: "write",
	event: ToolCallEvent,
): event is WriteToolCallEvent;

export function isToolCallEventType(
	toolName: "grep",
	event: ToolCallEvent,
): event is GrepToolCallEvent;

export function isToolCallEventType(
	toolName: "find",
	event: ToolCallEvent,
): event is FindToolCallEvent;

export function isToolCallEventType(
	toolName: "ls",
	event: ToolCallEvent,
): event is LsToolCallEvent;

export function isToolCallEventType<
	TName extends string,
	TInput extends Record<string, unknown>,
>(
	toolName: TName,
	event: ToolCallEvent,
): event is ToolCallEvent & { toolName: TName; input: TInput };

export function isToolCallEventType(
	toolName: string,
	event: ToolCallEvent,
): boolean {
	return event.toolName === toolName;
}
