// APP -------------------------------------------------------------------------

import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { AgentMessage, ThinkingLevel } from "@huranth/gama-agent-core";
import type {
	AssistantMessage,
	ImageContent,
	Message,
	Model,
} from "@huranth/gama-ai/compat";
import type {
	AutocompleteItem,
	AutocompleteProvider,
	EditorComponent,
	KeyId,
	MainScreenRenderState,
	MarkdownTheme,
	OverlayHandle,
	OverlayOptions,
	SlashCommand,
} from "@huranth/gama-tui";
import * as TuiLayouts from "@huranth/gama-tui";
import {
	AltScreen,
	CombinedAutocompleteProvider,
	type Component,
	Container,
	fuzzyFilter,
	MainScreen,
	Markdown,
	MouseRegion,
	matchesKey,
	PASTE_END,
	PASTE_START,
	Spacer,
	setCapabilityOverrides,
	setKeybindings,
	type Terminal,
	Text,
	type TUI,
	visibleWidth,
} from "@huranth/gama-tui";
import {
	APP_NAME,
	APP_TITLE,
	BRAND,
	getAgentDir,
	getAuthPath,
	getDebugLogPath,
	getModelsPath,
	VERSION,
} from "../config.ts";
import { formatNoModelsAvailableMessage } from "../core/auth-guidance.ts";
import {
	findExtensionStackMatches,
	recordCrash,
	takeUnnotifiedCrash,
} from "../core/crash-log.ts";
import {
	BASE_URL_REQUIRED_MESSAGE,
	normalizeBaseUrl,
	rememberCustomProviderModel,
	saveProviderBaseUrl,
} from "../core/custom-provider.ts";
import { REASONING_LEVELS } from "../core/defaults.ts";
import { getInstallPingUrl } from "../core/endpoints.ts";
import type {
	AutocompleteProviderFactory,
	EditorFactory,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionUIContext,
	ExtensionUIDialogOptions,
	ExtensionWidgetOptions,
	MarkdownTransformer,
	PluginHost,
	WorkingIndicatorOptions,
} from "../core/ext/index.ts";
import {
	FooterDataProvider,
	type ReadonlyFooterDataProvider,
} from "../core/footer-data-provider.ts";
import type { HandSnapshot } from "../core/hands.ts";
import { Keymap } from "../core/hotkeys.ts";
import { configureHttpDispatcher } from "../core/http-dispatcher.ts";
import { formatNotice } from "../core/notices.ts";
import type { SourceInfo } from "../core/origin.ts";
import { DefaultPackageManager } from "../core/package-manager.ts";
import { findExactModelReferenceMatch } from "../core/pick.ts";
import { isInstallTelemetryEnabled, isTruthyEnvFlag } from "../core/ping.ts";
import type { SessionRuntime } from "../core/session/runtime.ts";
import type { AgentSessionRuntimeDiagnostic } from "../core/session/services.ts";
import type { RunSession, SessionEvent } from "../core/session/session.ts";
import {
	formatMissingSessionCwdPrompt,
	type MissingSessionCwdError,
} from "../core/session-cwd.ts";
import { type SessionEntry, SessionStore } from "../core/sessions.ts";
import type { FullscreenExitOutput, TuiMode } from "../core/settings.ts";
import { BUILTIN_SLASH_COMMANDS } from "../core/slash-commands.ts";
import { AuthStorage } from "../core/vault.ts";
import { stripAnsi } from "../utils/ansi.ts";
import {
	compareVersions,
	getChangelogPath,
	getNewEntries,
	normalizeChangelogLinks,
	parseChangelog,
} from "../utils/changelog.ts";
import {
	copyToClipboard,
	readClipboardFilePaths,
	readClipboardText,
} from "../utils/clipboard.ts";
import {
	extensionForImageMimeType,
	readClipboardImage,
} from "../utils/clipboard-image.ts";
import { errorMessage } from "../utils/errors.ts";
import { getGamaUserAgent } from "../utils/gama-user-agent.ts";
import { parseGitUrl } from "../utils/git.ts";
import { ensurePngTranscoder } from "../utils/image-convert.ts";
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from "../utils/mode.ts";
import { sanitizeBinaryOutput } from "../utils/shell.ts";
import { loadAllHighlightLanguages } from "../utils/syntax-highlight.ts";
import { pruneTempFiles } from "../utils/temp-cleanup.ts";
import { MS_PER_DAY } from "../utils/time.ts";
import { ensureTool } from "../utils/tools-manager.ts";
import {
	checkForNewGamaVersion,
	type LatestGamaRelease,
} from "../utils/version-check.ts";
import type { AnswerPacer } from "./answer-pacer.ts";
import {
	handleResumeSession,
	rebindCurrentSession,
	rebuildChatFromMessages,
	renderCurrentSessionState,
	subscribeToAgent,
} from "./bind.ts";
import { CATALOG_TIMEOUT_MS, refreshModelCatalogs } from "./catalog.ts";
import {
	type AddMessageToChatOptions,
	addChatChild,
	addCompactionCostNotice,
	addCustomEntryToChat,
	addMessageToChat,
	type CompactionCostNotice,
	configurePromptSummary,
	dropChatChild,
	ensureActions,
	getMarkdownThemeWithSettings,
	getMarkdownTransformers,
	getUserMessageText,
	isExpandable,
	isSilentTool,
	maybeShowThinkingDropNotice,
	type RenderSessionItem,
	renderInitialMessages,
	renderSessionEntries,
	renderSessionItems,
	resetActivity,
	settleRunningActivities,
	showError,
	showStatus,
	showWarning,
	trackActivity,
	updateActivity,
} from "./chat.ts";
import {
	applyReasoningLevel,
	cycleModel,
	cycleThinkingLevel,
	handleDequeue,
	handleFollowUp,
	handleReasonCommand,
	parseDeliveryPrefix,
	setToolsExpanded,
	showCachePanel,
	showContextPanel,
	showStatsPanel,
	toggleThinkingBlockVisibility,
	toggleToolOutputExpansion,
	updateThinkingBlockVisibility,
} from "./commands.ts";
import { editInExternalEditor } from "./editor.ts";
import {
	type AgentEventOf,
	estimateStreamingOutputTokens,
	handleAgentEnd,
	handleAgentSettled,
	handleAgentStart,
	handleAutoRetryEnd,
	handleAutoRetryStart,
	handleCompactionEnd,
	handleCompactionStart,
	handleEntryAppended,
	handleEvent,
	handleMessageEnd,
	handleMessageStart,
	handleMessageUpdate,
	handleQueueUpdate,
	handleSessionInfoChanged,
	handleSummarizationRetryAttemptStart,
	handleSummarizationRetryFinished,
	handleSummarizationRetryScheduled,
	handleThinkingLevelChanged,
	handleToolExecutionEnd,
	handleToolExecutionStart,
	handleToolExecutionUpdate,
	handleTurnStart,
	maybeWarnAboutCacheCold,
} from "./events.ts";
import { runBashCommand } from "./handlers/bash.ts";
import { connectProvider, deleteProvider } from "./handlers/provider.ts";
import { runReloadCommand } from "./handlers/reload.ts";
import { installRelease } from "./handlers/update.ts";
import {
	closeHand,
	handleHandsFinished,
	handleHandsStarted,
	handleHandsUpdated,
	openHand,
} from "./hands.ts";
import {
	type LoadedResourcesOptions,
	renderLoadedResources,
} from "./loaded-resources.ts";
import { getModelSearchText } from "./model-search.ts";
import type { ActionsBlockComponent } from "./parts/actions.ts";
import type {
	ActivityLineComponent,
	ActivityRecord,
} from "./parts/activity.ts";
import { AssistantMessageComponent } from "./parts/assistant-message.ts";
import type { BashExecutionComponent } from "./parts/bash-execution.ts";
import { BorderedLoader } from "./parts/bordered-loader.ts";
import { CenteredColumn } from "./parts/centered-column.ts";
import { chip } from "./parts/chip.ts";
import {
	ConnectProviderDialogComponent,
	type ConnectProviderInput,
} from "./parts/connect-provider-dialog.ts";
import { CustomEditor } from "./parts/custom-editor.ts";
import { DynamicBorder } from "./parts/dynamic-border.ts";
import { ExtensionEditorComponent } from "./parts/extension-editor.ts";
import { ExtensionInputComponent } from "./parts/extension-input.ts";
import { ExtensionSelectorComponent } from "./parts/extension-selector.ts";
import { FooterComponent } from "./parts/footer.ts";
import { GamaAsciiLogo } from "./parts/gama-ascii-logo.ts";
import type { HandCardComponent } from "./parts/hand-card.ts";
import type { HandGridComponent } from "./parts/hand-grid.ts";
import type { HandViewComponent } from "./parts/hand-view.ts";
import { formatKeyText, keyText } from "./parts/keybinding-hints.ts";
import { createMermaidMarkdownTransformer } from "./parts/mermaid.ts";
import { ModelSelectorComponent } from "./parts/model-selector.ts";
import {
	type ProviderChoice,
	ProviderSelectorComponent,
} from "./parts/provider-selector.ts";
import { QueuedMessagesComponent } from "./parts/queued-messages.ts";
import { SessionSelectorComponent } from "./parts/session-selector.ts";
import { IdleStatus, type StatusIndicator } from "./parts/status-indicator.ts";
import { ThemedText } from "./parts/themed-text.ts";
import { UserMessageComponent } from "./parts/user-message.ts";
import { UserMessageSelectorComponent } from "./parts/user-message-selector.ts";
import {
	createInteractiveTui,
	createInteractiveTuiReference,
} from "./screen.ts";
import {
	type CompactionQueuedMessage,
	checkShutdownRequested,
	emergencyTerminalExit,
	flushCompactionQueue,
	flushPendingBashComponents,
	formatCrashExtensionHint,
	handleCtrlC,
	handleCtrlD,
	handleCtrlZ,
	isExtensionCommand,
	queueCompactionMessage,
	quoteCommandArgument,
	registerSignalHandlers,
	shutdown,
	uncaughtCrash,
	unregisterSignalHandlers,
} from "./shutdown.ts";
import { termSlashHandlers } from "./slash-handlers.ts";
import {
	getAvailableThemesWithPaths,
	getEditorTheme,
	getThemeByName,
	onThemeChange,
	setRegisteredThemes,
	stopThemeWatcher,
	Theme,
	theme,
} from "./theme/theme.ts";
import { InteractiveThemeController } from "./theme/theme-controller.ts";
import { createChatViewport } from "./viewport.ts";

// TYPES -----------------------------------------------------------------------

export { type DeliveryMode, parseDeliveryPrefix } from "./commands.ts";
export {
	createInteractiveTui,
	createInteractiveTuiReference,
} from "./screen.ts";
export { formatCrashExtensionHint, formatResumeCommand } from "./shutdown.ts";
export { TERM_SLASH_COMMANDS } from "./slash-handlers.ts";

// active editor

interface ActiveEditor extends EditorComponent {
	getCursor?(): { line: number; col: number };
}

// status editor

interface WorkingStatusEditor extends EditorComponent {
	readonly embedWorkingStatus: boolean;
	setWorkingStatusIndicator(indicator: StatusIndicator | undefined): void;
}

// CONSTANTS -------------------------------------------------------------------

const TMUX_LOOKUP_TIMEOUT_MS = 2000;

const INSTALL_PING_TIMEOUT_MS = 5000;

const EDITOR_COLUMN_MAX_WIDTH = 100;

const SKILL_DESCRIPTION_MAX = 60;

const DOUBLE_ESCAPE_MS = 500;

const CLIPBOARD_TEMP_MAX_AGE_MS = MS_PER_DAY;

// mode options

export interface InteractiveModeOptions {
	migratedProviders?: string[];
	startupDiagnostics?: AgentSessionRuntimeDiagnostic[];
	modelFallbackMessage?: string;
	initialMessage?: string;
	initialImages?: ImageContent[];
	initialMessages?: string[];
	verbose?: boolean;
	tuiMode?: TuiMode;
	initialThemeSetting?: string;
	terminal?: Terminal;
}

// status editor

function isWorkingStatusEditor(
	editor: EditorComponent,
): editor is WorkingStatusEditor {
	return (
		"embedWorkingStatus" in editor &&
		editor.embedWorkingStatus === true &&
		"setWorkingStatusIndicator" in editor &&
		typeof editor.setWorkingStatusIndicator === "function"
	);
}

// usable model

function hasUsableModel(model: Model<any> | undefined): boolean {
	return model !== undefined && model.api !== "unknown";
}

const ANTHROPIC_SUBSCRIPTION_KEY = "sk-ant-oat";

const ANTHROPIC_SUBSCRIPTION_AUTH_WARNING = "Subscription auth bills per token";

// auth key

function isAnthropicSubscriptionAuthKey(apiKey: string | undefined): boolean {
	return (
		typeof apiKey === "string" &&
		apiKey.startsWith(ANTHROPIC_SUBSCRIPTION_KEY)
	);
}

// filter completions

// model list

function availableModelsFor(session: {
	scopedModels: readonly { model: Model<any> }[];
	modelRuntime: { getAvailableSnapshot(): readonly Model<any>[] };
}): readonly Model<any>[] {
	const scoped = session.scopedModels;

	return scoped.length > 0
		? scoped.map((entry) => entry.model)
		: session.modelRuntime.getAvailableSnapshot();
}

function filterCompletions<T extends { value: string }>(
	items: T[],
	prefix: string,
): T[] | null {
	const filtered = prefix
		? items.filter((item) => item.value.startsWith(prefix.toLowerCase()))
		: items;

	return filtered.length > 0 ? filtered : null;
}

// autocomplete items

function createFuzzyAutocompleteItems<T>(
	items: T[],
	prefix: string,
	getSearchText: (item: T) => string,
	toAutocompleteItem: (item: T) => AutocompleteItem,
): AutocompleteItem[] | null {
	const filtered = fuzzyFilter(items, prefix, getSearchText);
	if (filtered.length === 0) return null;
	return filtered.map(toAutocompleteItem);
}

// SURFACE ---------------------------------------------------------------------

export class TermApp {
	private static readonly MAX_WIDGET_LINES = 10;

	runtimeHost: SessionRuntime;
	renderer: MainScreen | AltScreen;
	ui: TUI;
	private mainScreenRenderState: MainScreenRenderState | undefined;
	loadedResourcesContainer: Container;
	chatContainer: Container;
	handCards = new Map<string, HandCardComponent>();
	handGrid: HandGridComponent | undefined;
	handSnapshots = new Map<string, HandSnapshot>();
	handToolBlocks = new Map<string, ActionsBlockComponent>();
	handViewContainer: Container | undefined;
	handViewComponent: HandViewComponent | undefined;
	handViewId: string | undefined;
	handViewInputUnsubscribe: (() => void) | undefined;
	handEditorText: string | undefined;
	documentContainer: Container;
	transcriptScrollView: TuiLayouts.ScrollView | undefined;
	private fullscreenLayoutRoot: Component | undefined;
	pendingMessagesContainer: Container;
	private queuedMessagesComponent: QueuedMessagesComponent | undefined;
	private statusContainer: Container;

	defaultEditor: CustomEditor;
	editor: ActiveEditor;
	private editorComponentFactory: EditorFactory | undefined;
	private autocompleteProvider: AutocompleteProvider | undefined;
	private autocompleteProviderWrappers: AutocompleteProviderFactory[] = [];
	private fdPath: string | undefined;
	editorContainer: Container;
	dockEditorColumn: CenteredColumn | undefined;
	private transcriptColumn: CenteredColumn | undefined;
	private dockPendingColumn: CenteredColumn | undefined;
	private dockStatusColumn: CenteredColumn | undefined;
	private dockWidgetsAboveColumn: CenteredColumn | undefined;
	private dockWidgetsBelowColumn: CenteredColumn | undefined;
	private activeSelectorToken?: object;
	private activeSelectorDispose?: () => void;

	footer: FooterComponent;
	private footerContainer: Container;
	private footerDataProvider: FooterDataProvider;
	keybindings: Keymap;
	isInitialized = false;
	private onInputCallback?: (text: string) => void;
	private pendingUserInputs: string[] = [];
	activeStatusIndicator: StatusIndicator | undefined;
	private activeWorkingIndicatorEmbedded = false;
	private readonly idleStatus = new IdleStatus();
	workingVisible = true;
	private readonly defaultWorkingMessage = "Working";
	private readonly defaultHiddenThinkingLabel = "Thinking";
	hiddenThinkingLabel = this.defaultHiddenThinkingLabel;

	lastSigintTime = 0;
	agentRunStartedAt: number | undefined;
	agentRunAborted = false;
	private lastEscapeTime = 0;
	private changelogMarkdown: string | undefined;
	availableRelease: LatestGamaRelease | undefined;
	updateNoticeVersion: string | undefined;
	updateNoticeCard: ThemedText | undefined;
	updateInProgress = false;
	private welcomeLogo: GamaAsciiLogo | undefined;
	private startupNoticesShown = false;
	private anthropicSubscriptionWarningShown = false;
	cacheColdWarningShown = false;

	lastStatusSpacer: Spacer | undefined;
	lastStatusText: ThemedText | undefined;
	lastErrorSpacer: Spacer | undefined;
	lastErrorText: ThemedText | undefined;
	lastErrorMessage = "";
	lastStatusMessage = "";
	lastStatusTone: "dim" | "success" | "warning" | "error" = "dim";

	streamingComponent: AssistantMessageComponent | undefined;
	answerComponent: AssistantMessageComponent | undefined;
	answerSpacer: Spacer | null = null;
	answerPacer: AnswerPacer | undefined;
	answerPacerTimer: ReturnType<typeof setInterval> | undefined;
	answerPacerMessage: AssistantMessage | undefined;
	renderedAnswerComponent: AssistantMessageComponent | undefined;
	renderedAnswerMessage: AssistantMessage | undefined;
	failedAttemptComponent: AssistantMessageComponent | undefined;
	failedAttemptActions: ActionsBlockComponent | undefined;
	failedAttemptAnswerComponent: AssistantMessageComponent | undefined;
	readonly entriesRenderedByBoundaryCompaction = new Set<string>();
	streamingMessage: AssistantMessage | undefined;
	streamingSpacer: Spacer | null = null;
	streamingInActions = false;
	failedAttemptSpacer: Spacer | null = null;
	failedAttemptAnswerSpacer: Spacer | null = null;

	promptSummaries = new Map<string, string>();
	promptSummarySessionId: string | undefined;

	pendingToolCalls = new Set<string>();
	currentActions?: ActionsBlockComponent;
	currentActionsSpacer: Spacer | null = null;
	actionsHaveWork = false;

	deferredReasoning = new Set<string>();
	activityByToolId = new Map<
		string,
		{
			record: ActivityRecord;
			line?: ActivityLineComponent;
		}
	>();
	toolOutputExpanded = false;

	hideThinkingBlock = false;
	outputPad = 1;
	readonly mermaidMarkdownTransformer: MarkdownTransformer =
		createMermaidMarkdownTransformer({
			getMode: () => this.settingsManager.getMermaidRenderingMode(),
			theme,
		});

	private skillCommands = new Map<string, string>();

	unsubscribe?: () => void;
	signalCleanupHandlers: Array<() => void> = [];

	private isBashMode = false;

	bashComponent: BashExecutionComponent | undefined;

	pendingBashComponents: BashExecutionComponent[] = [];

	autoCompactionEscapeHandler?: () => void;

	retryEscapeHandler?: () => void;

	compactionQueuedMessages: CompactionQueuedMessage[] = [];

	shutdownRequested = false;

	private extensionSelector: ExtensionSelectorComponent | undefined;
	private extensionInput: ExtensionInputComponent | undefined;
	private extensionEditor: ExtensionEditorComponent | undefined;
	private extensionTerminalInputSubscriptions = new Set<{
		handler: (
			data: string,
		) => { consume?: boolean; data?: string } | undefined;
		unsubscribe: () => void;
	}>();

	private extensionWidgetsAbove = new Map<
		string,
		Component & { dispose?(): void }
	>();
	private extensionWidgetsBelow = new Map<
		string,
		Component & { dispose?(): void }
	>();
	private widgetContainerAbove!: Container;
	private widgetContainerBelow!: Container;

	private customFooter: (Component & { dispose?(): void }) | undefined;

	private headerContainer: Container;

	builtInHeader: Component | undefined;

	customHeader: (Component & { dispose?(): void }) | undefined;

	private options: InteractiveModeOptions;
	private readonly onRightClickPaste = (): void => {
		void this.handleRightClickPaste();
	};
	themeController: InteractiveThemeController;

	get session(): RunSession {
		return this.runtimeHost.session;
	}
	get sessionManager() {
		return this.session.sessionManager;
	}
	get settingsManager() {
		return this.session.settingsManager;
	}

	constructor(
		runtimeHost: SessionRuntime,
		options: InteractiveModeOptions = {},
	) {
		this.runtimeHost = runtimeHost;
		setCapabilityOverrides(
			this.settingsManager.getTerminalCapabilityOverrides(),
		);
		const tuiMode = options.tuiMode ?? this.settingsManager.getTuiMode();
		this.options = { ...options, tuiMode };
		this.runtimeHost.setBeforeSessionInvalidate(() => {
			this.resetExtensionUI();
		});
		this.runtimeHost.setRebindSession(async () => {
			await this.rebindCurrentSession({ renderBeforeBind: true });
			this.themeController.applyFromSettings();
		});

		this.renderer = createInteractiveTui({
			tuiMode,
			showHardwareCursor: this.settingsManager.getShowHardwareCursor(),
			logDirectory: getAgentDir(),
			terminal: options.terminal,
			onRightClickPaste: this.onRightClickPaste,
			fullscreenCopyOnSelect:
				this.settingsManager.getFullscreenCopyOnSelect(),
			fullscreenWheelScrollLines:
				this.settingsManager.getFullscreenWheelScrollLines(),
		});
		this.ui = createInteractiveTuiReference(() => this.renderer);
		this.ui.setClearOnShrink(this.settingsManager.getClearOnShrink());

		this.headerContainer = new Container();
		this.loadedResourcesContainer = new Container();
		this.chatContainer = new Container();
		this.documentContainer = new Container();
		this.documentContainer.addChild(this.headerContainer);
		this.documentContainer.addChild(this.loadedResourcesContainer);
		this.documentContainer.addChild(this.chatContainer);
		this.pendingMessagesContainer = new Container();
		this.statusContainer = new Container();
		this.widgetContainerAbove = new Container();
		this.widgetContainerBelow = new Container();

		this.keybindings = Keymap.create();
		setKeybindings(this.keybindings);
		const editorPaddingX = this.settingsManager.getEditorPaddingX();
		const autocompleteMaxVisible =
			this.settingsManager.getAutocompleteMaxVisible();
		this.defaultEditor = new CustomEditor(
			this.ui,
			getEditorTheme(),
			this.keybindings,
			{
				paddingX: editorPaddingX,
				autocompleteMaxVisible,
				embedWorkingStatus: false,
			},
		);
		this.editor = this.defaultEditor;
		this.editorContainer = new Container();
		this.editorContainer.addChild(this.editor as Component);

		this.transcriptColumn = new CenteredColumn(EDITOR_COLUMN_MAX_WIDTH);
		this.transcriptColumn.addChild(this.documentContainer);
		this.dockPendingColumn = new CenteredColumn(EDITOR_COLUMN_MAX_WIDTH);
		this.dockPendingColumn.addChild(this.pendingMessagesContainer);
		this.dockStatusColumn = new CenteredColumn(EDITOR_COLUMN_MAX_WIDTH);
		this.dockStatusColumn.addChild(this.statusContainer);
		this.dockWidgetsAboveColumn = new CenteredColumn(EDITOR_COLUMN_MAX_WIDTH);
		this.dockWidgetsAboveColumn.addChild(this.widgetContainerAbove);
		this.dockWidgetsBelowColumn = new CenteredColumn(EDITOR_COLUMN_MAX_WIDTH);
		this.dockWidgetsBelowColumn.addChild(this.widgetContainerBelow);
		this.dockEditorColumn = new CenteredColumn(EDITOR_COLUMN_MAX_WIDTH);
		this.dockEditorColumn.addChild(this.editorContainer);

		this.footerDataProvider = new FooterDataProvider(
			this.sessionManager.getCwd(),
		);
		this.footer = new FooterComponent(this.session, this.footerDataProvider);
		this.footerContainer = new Container();
		this.footerContainer.addChild(this.footer);

		this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
		this.outputPad = this.settingsManager.getOutputPad();

		setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
		this.themeController = new InteractiveThemeController(this.ui, {
			getSettingsManager: () => this.settingsManager,
			showError: (message) => this.showError(message),
			onChanged: () => this.updateEditorBorderColor(),
			initialThemeSetting: options.initialThemeSetting,
		});
	}

	private getAutocompleteSourceTag(
		sourceInfo?: SourceInfo,
	): string | undefined {
		if (!sourceInfo || sourceInfo.source === "builtin") {
			return undefined;
		}

		const scopePrefix =
			(
				{ user: "u", project: "p", temporary: "t" } as Record<
					string,
					string
				>
			)[sourceInfo.scope ?? ""] ?? "t";
		const source = sourceInfo.source.trim();

		if (source === "auto" || source === "local" || source === "cli") {
			return scopePrefix;
		}

		if (source.startsWith("npm:")) {
			return `${scopePrefix}:${source}`;
		}

		const gitSource = parseGitUrl(source);
		if (gitSource) {
			const ref = gitSource.ref ? `@${gitSource.ref}` : "";
			return `${scopePrefix}:git:${gitSource.host}/${gitSource.path}${ref}`;
		}

		return scopePrefix;
	}

	private prefixAutocompleteDescription(
		description: string | undefined,
		sourceInfo?: SourceInfo,
	): string | undefined {
		const sourceTag = this.getAutocompleteSourceTag(sourceInfo);
		if (!sourceTag) {
			return description;
		}
		return description ? `[${sourceTag}] ${description}` : `[${sourceTag}]`;
	}

	private shortenSkillDescription(
		description: string | undefined,
	): string | undefined {
		if (!description) return undefined;
		const firstSentence =
			description.split(/(?<=[.!?])\s|\n|;/)[0]?.trim() || description;
		const shortened =
			firstSentence.split(/\s+\u2014\s+|\s+-\s+|\s+\(/)[0]?.trim() ||
			firstSentence;
		if (shortened.length <= SKILL_DESCRIPTION_MAX) {
			return shortened.replace(/[.]$/, "");
		}
		const cut = shortened.slice(0, SKILL_DESCRIPTION_MAX + 1);
		const lastSpace = cut.lastIndexOf(" ");
		const capped = (
			lastSpace > 0
				? cut.slice(0, lastSpace)
				: cut.slice(0, SKILL_DESCRIPTION_MAX)
		).trimEnd();
		return `${capped}...`;
	}

	private createBaseAutocompleteProvider(): AutocompleteProvider {
		const slashCommands: SlashCommand[] = BUILTIN_SLASH_COMMANDS.map(
			(command) => ({
				name: command.name,
				description: command.description,
			}),
		);

		const modelCommand = slashCommands.find(
			(command) => command.name === "model",
		);
		if (modelCommand) {
			modelCommand.getArgumentCompletions = (
				prefix: string,
			): AutocompleteItem[] | null => {
				const models = availableModelsFor(this.session);

				if (models.length === 0) return null;

				const items = models.map((m) => ({
					id: m.id,
					provider: m.provider,
					name: m.name,
					label: `${m.provider}/${m.id}`,
				}));

				return createFuzzyAutocompleteItems(
					items,
					prefix,
					getModelSearchText,
					(item) => ({
						value: item.label,
						label: item.id,
						description: item.provider,
					}),
				);
			};
		}

		const autoCompactCommand = slashCommands.find(
			(command) => command.name === "autocompact",
		);
		if (autoCompactCommand) {
			autoCompactCommand.getArgumentCompletions = (
				prefix: string,
			): AutocompleteItem[] | null => {
				const items = [
					{
						value: "on",
						label: "on",
						description: "Enable automatic compaction",
					},
					{
						value: "off",
						label: "off",
						description: "Disable automatic compaction",
					},
					{
						value: "status",
						label: "status",
						description: "Show the current trigger",
					},
				];
				return filterCompletions(items, prefix);
			};
		}

		const compactAtCommand = slashCommands.find(
			(command) => command.name === "compact-at",
		);
		if (compactAtCommand) {
			compactAtCommand.getArgumentCompletions = (
				prefix: string,
			): AutocompleteItem[] | null => {
				const items = ["1", "8", "16", "32", "64", "128", "default"].map(
					(value) => ({
						value,
						label: value === "default" ? value : `${value}k`,
						description:
							value === "default"
								? "Use the reserve-based default"
								: `${value}k tokens`,
					}),
				);
				return filterCompletions(items, prefix);
			};
		}

		const reasonCommand = slashCommands.find(
			(command) => command.name === "reason",
		);

		if (reasonCommand) {
			reasonCommand.getArgumentCompletions = (
				prefix: string,
			): AutocompleteItem[] | null => {
				const items = REASONING_LEVELS.map((preset) => ({
					value: preset.name,
					label: preset.name,
					description: preset.hint,
				}));
				return filterCompletions(items, prefix);
			};
		}

		const templateCommands: SlashCommand[] = this.session.promptTemplates.map(
			(cmd) => ({
				name: cmd.name,
				description: this.prefixAutocompleteDescription(
					cmd.description,
					cmd.sourceInfo,
				),
				...(cmd.argumentHint && { argumentHint: cmd.argumentHint }),
			}),
		);

		const builtinCommandNames = new Set(slashCommands.map((c) => c.name));
		const extensionCommands: SlashCommand[] = this.session.extensionRunner
			.getRegisteredCommands()
			.filter((cmd) => !builtinCommandNames.has(cmd.name))
			.map((cmd) => ({
				name: cmd.invocationName,
				description: this.prefixAutocompleteDescription(
					cmd.description,
					cmd.sourceInfo,
				),
				getArgumentCompletions: cmd.getArgumentCompletions,
			}));

		this.skillCommands.clear();
		const skillCommandList: SlashCommand[] = [];
		if (this.settingsManager.getEnableSkillCommands()) {
			for (const skill of this.session.resourceLoader.getSkills().skills) {
				const commandName = `skill:${skill.name}`;
				this.skillCommands.set(commandName, skill.filePath);
				skillCommandList.push({
					name: commandName,
					description: this.shortenSkillDescription(skill.description),
				});
			}
		}

		return new CombinedAutocompleteProvider(
			[
				...slashCommands,
				...templateCommands,
				...extensionCommands,
				...skillCommandList,
			],
			this.sessionManager.getCwd(),
			this.fdPath,
		);
	}

	setupAutocompleteProvider(): void {
		let provider = this.createBaseAutocompleteProvider();
		const triggerCharacters: string[] = [];
		for (const wrapProvider of this.autocompleteProviderWrappers) {
			provider = wrapProvider(provider);
			triggerCharacters.push(...(provider.triggerCharacters ?? []));
		}
		if (triggerCharacters.length > 0) {
			provider.triggerCharacters = [...new Set(triggerCharacters)];
		}

		this.autocompleteProvider = provider;
		this.defaultEditor.setAutocompleteProvider(provider);
		if (this.editor !== this.defaultEditor) {
			this.editor.setAutocompleteProvider?.(provider);
		}
	}

	// helpers --------------------------------------------------------------------

	private showStartupNoticesIfNeeded(): void {
		if (this.startupNoticesShown) {
			return;
		}
		this.startupNoticesShown = true;

		this.showWelcome();

		if (
			!this.changelogMarkdown ||
			this.settingsManager.getCollapseChangelog()
		) {
			return;
		}

		if (this.chatContainer.children.length > 0) {
			this.chatContainer.addChild(new Spacer(1));
		}
		this.chatContainer.addChild(new DynamicBorder());
		this.chatContainer.addChild(
			new ThemedText(() => theme.fg("accent", "What's New"), 1, 0),
		);
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(
			new Markdown(
				this.changelogMarkdown.trim(),
				1,
				0,
				this.getMarkdownThemeWithSettings(),
			),
		);
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DynamicBorder());
	}

	private showWelcome(): void {
		const sky = Math.min(
			3,
			Math.max(1, Math.floor(this.ui.terminal.rows / 16)),
		);
		this.chatContainer.addChild(new Spacer(sky));
		this.welcomeLogo = new GamaAsciiLogo(this.ui);
		this.chatContainer.addChild(this.welcomeLogo);
		this.chatContainer.addChild(new Spacer(1));
	}

	private dismissWelcomeLogo(): void {
		const logo = this.welcomeLogo;
		if (!logo) return;
		this.welcomeLogo = undefined;
		logo.beginDismiss(() => {
			logo.dispose();
			this.chatContainer.removeChild(logo);
			this.ui.requestRender();
		});
	}

	private mountInteractiveTui(
		tui: MainScreen | AltScreen,
		components: readonly Component[],
	): void {
		for (const component of components) {
			tui.addChild(component);
		}
		if (TuiLayouts.isViewportTUI(tui)) {
			if (!this.fullscreenLayoutRoot) throw new Error("Layout not ready");
			tui.setLayoutRoot(this.fullscreenLayoutRoot);
		}
	}

	private stopInteractiveTui(
		fullscreenExitOutput: FullscreenExitOutput,
	): void {
		if (
			this.renderer.mode === "fullscreen" &&
			fullscreenExitOutput === "transcript"
		) {
			while (this.renderer.hasOverlayEntries) {
				this.renderer.hideOverlay();
			}
			this.switchTuiMode("regular", false, false);
			this.renderer.renderNow();
		}
		this.ui.stop({ preserveScreen: this.renderer.mode === "fullscreen" });
	}

	private switchTuiMode(
		mode: TuiMode,
		restoreProgress = true,
		startRenderer = true,
	): boolean {
		const previousUi = this.renderer;
		if (mode === previousUi.mode) return true;
		if (previousUi.hasOverlayEntries) return false;

		const components = [...previousUi.children];
		const focus = previousUi.getFocusedComponent();
		const terminal = previousUi.terminal;
		const showHardwareCursor = previousUi.getShowHardwareCursor();
		const clearOnShrink = previousUi.getClearOnShrink();
		const onDebug = previousUi.onDebug;
		if (previousUi instanceof MainScreen) {
			this.mainScreenRenderState = previousUi.captureRenderState();
		}

		previousUi.stop({ preserveScreen: true });
		previousUi.setFocus(null);
		previousUi.clear();
		if (TuiLayouts.isViewportTUI(previousUi))
			previousUi.setLayoutRoot(undefined);

		const nextUi = createInteractiveTui({
			tuiMode: mode,
			showHardwareCursor,
			logDirectory: getAgentDir(),
			terminal,
			onRightClickPaste: this.onRightClickPaste,
			fullscreenCopyOnSelect:
				this.settingsManager.getFullscreenCopyOnSelect(),
			fullscreenWheelScrollLines:
				this.settingsManager.getFullscreenWheelScrollLines(),
		});
		nextUi.setClearOnShrink(clearOnShrink);
		nextUi.onDebug = onDebug;
		if (nextUi instanceof MainScreen && this.mainScreenRenderState) {
			nextUi.restoreRenderState(this.mainScreenRenderState);
		}
		this.renderer = nextUi;
		this.options.tuiMode = mode;
		this.mountInteractiveTui(nextUi, components);
		nextUi.invalidate();
		nextUi.setFocus(focus);
		if (!startRenderer) return true;
		nextUi.start();
		this.themeController.rebindTui();
		this.rebindExtensionTerminalInputListeners();
		if (
			restoreProgress &&
			this.settingsManager.getShowTerminalProgress() &&
			(this.session.isStreaming || this.session.isCompacting)
		) {
			terminal.setProgress(true);
		}
		return true;
	}

	async init(): Promise<void> {
		if (this.isInitialized) return;

		this.registerSignalHandlers();

		this.changelogMarkdown = this.getChangelogForDisplay();

		if (
			this.session.scopedModels.length > 0 &&
			this.shouldShowStartupDetails()
		) {
			const modelList = this.session.scopedModels
				.map((sm) => {
					const thinkingStr = sm.thinkingLevel
						? `:${sm.thinkingLevel}`
						: "";
					return `${sm.model.id}${thinkingStr}`;
				})
				.join(", ");
			const cycleKeys = this.keybindings.getKeys("app.model.cycleForward");
			const cycleHint =
				cycleKeys.length > 0
					? theme.fg(
							"muted",
							` ` +
								`(${formatKeyText(cycleKeys.join("/"), { capitalize: true })} ` +
								`to cycle)`,
						)
					: "";
			console.log(theme.fg("dim", `Model scope: ${modelList}${cycleHint}`));
		}

		this.renderWidgets();
		const viewport = createChatViewport({
			document: this.transcriptColumn!,
			pendingMessages: this.dockPendingColumn!,
			status: this.dockStatusColumn!,
			widgetsAbove: this.dockWidgetsAboveColumn!,
			editor: this.dockEditorColumn!,
			widgetsBelow: this.dockWidgetsBelowColumn!,
			footer: this.footerContainer,
			scrollbar: this.settingsManager.getFullscreenScrollbar(),
			scrollbarTrackStyle: (text) => theme.fg("scrollbarTrack", text),
			scrollbarThumbStyle: (text) => theme.fg("scrollbarThumb", text),
		});
		this.transcriptScrollView = viewport.transcript;
		this.fullscreenLayoutRoot = viewport.root;
		this.mountInteractiveTui(this.renderer, [
			this.transcriptColumn!,
			this.dockPendingColumn!,
			this.dockStatusColumn!,
			this.dockWidgetsAboveColumn!,
			this.dockEditorColumn!,
			this.dockWidgetsBelowColumn!,
			this.footerContainer,
		]);
		this.defaultEditor.onAction("app.clear", () => this.handleCtrlC());
		this.defaultEditor.onCtrlD = () => this.handleCtrlD();
		this.defaultEditor.onSubmit = (text) => this.handleStartupSubmit(text);
		this.ui.setFocus(this.editor);

		this.ui.start();
		this.isInitialized = true;
		this.ensurePngTranscoder();

		this.themeController.applyFromSettings();
		await this.themeController.waitForTerminalColors();

		this.builtInHeader = new Text("", 0, 0);
		this.headerContainer.addChild(this.builtInHeader);
		if (this.shouldShowStartupHeader()) {
			this.addSessionCard();
		}
		this.ui.requestRender();

		const [fdPath] = await Promise.all([ensureTool("fd"), ensureTool("rg")]);
		this.fdPath = fdPath;

		this.setupKeyHandlers();
		this.setupEditorSubmitHandler();
		this.ui.requestRender();

		await this.rebindCurrentSession();

		this.renderInitialMessages();

		onThemeChange(() => {
			this.ui.invalidate();
			this.updateEditorBorderColor();
			this.ui.requestRender();
		});

		this.footerDataProvider.onBranchChange(() => {
			this.ui.requestRender();
		});

		await this.updateAvailableProviderCount();

		this.ui.renderNow();
		void loadAllHighlightLanguages().then(() => {
			if (!this.isInitialized) return;
			this.ui.invalidate();
			this.ui.requestRender();
		});
	}

	updateTerminalTitle(): void {
		const cwdBasename = path.basename(this.sessionManager.getCwd());
		const sessionName = this.sessionManager.getSessionName();
		if (sessionName) {
			this.ui.terminal.setTitle(
				`${APP_TITLE} - ${sessionName} - ${cwdBasename}`,
			);
		} else {
			this.ui.terminal.setTitle(`${APP_TITLE} - ${cwdBasename}`);
		}
	}

	async run(): Promise<void> {
		await this.init();

		if (!isTruthyEnvFlag(process.env[BRAND.env.offline])) {
			const controller = new AbortController();
			const timeout = setTimeout(
				() => controller.abort(),
				CATALOG_TIMEOUT_MS,
			);
			void refreshModelCatalogs(this.session.modelRuntime, controller.signal)
				.then(() => {
					this.session.refreshModel();
					this.updateAvailableProviderCount();
				})
				.catch(() => {
					// offline
				})
				.finally(() => clearTimeout(timeout));
		}

		this.checkForGamaUpdate();

		this.checkForPackageUpdates()
			.then((updates) => {
				if (updates.length > 0) {
					this.showPackageUpdateNotification(updates);
				}
			})
			.finally(() => {
				if (process.platform === "win32" && this.isInitialized) {
					this.updateTerminalTitle();
				}
			});

		this.checkTmuxKeyboardSetup().then((warning) => {
			if (warning) {
				this.showWarning(warning);
			}
		});

		const {
			migratedProviders,
			startupDiagnostics,
			modelFallbackMessage,
			initialMessage,
			initialImages,
			initialMessages,
		} = this.options;

		for (const diagnostic of startupDiagnostics ?? []) {
			if (diagnostic.type === "error") {
				this.showError(diagnostic.message);
			} else if (diagnostic.type === "warning") {
				this.showWarning(diagnostic.message);
			} else {
				this.showStatus(diagnostic.message);
			}
		}

		if (migratedProviders && migratedProviders.length > 0) {
			this.showWarning("Credentials migrated");
		}

		const modelsJsonError = this.session.modelRuntime.getError();
		if (modelsJsonError) {
			this.showError(`Models failed: ${modelsJsonError}`);
		}

		if (modelFallbackMessage && hasUsableModel(this.session.model)) {
			this.showWarning(modelFallbackMessage);
		}

		const crash = takeUnnotifiedCrash();
		if (crash) {
			this.showWarning(`Crash saved: ${crash.message}`);
		}

		void this.maybeWarnAboutAnthropicSubscriptionAuth();

		if (initialMessage) {
			try {
				await this.session.prompt(initialMessage, {
					images: initialImages,
				});
			} catch (error: unknown) {
				this.showError(errorMessage(error, "Unknown error"));
			}
		}

		if (initialMessages) {
			for (const message of initialMessages) {
				try {
					await this.session.prompt(message);
				} catch (error: unknown) {
					this.showError(errorMessage(error, "Unknown error"));
				}
			}
		}

		while (true) {
			const userInput = await this.getUserInput();
			try {
				await this.session.prompt(userInput);
			} catch (error: unknown) {
				this.showError(errorMessage(error, "Unknown error"));
			}
		}
	}

	private checkForGamaUpdate(): void {
		if (
			isTruthyEnvFlag(process.env[BRAND.env.offline]) ||
			isTruthyEnvFlag(process.env[BRAND.env.skipVersionCheck])
		)
			return;
		void checkForNewGamaVersion(VERSION)
			.then((release) => {
				if (!release) return;
				this.availableRelease = release;
				this.showNewVersionNotification(release);
			})
			.catch(() => {
				// offline
			});
	}

	private async checkForPackageUpdates(): Promise<string[]> {
		if (isTruthyEnvFlag(process.env[BRAND.env.offline])) {
			return [];
		}

		try {
			const packageManager = new DefaultPackageManager({
				cwd: this.sessionManager.getCwd(),
				agentDir: getAgentDir(),
				settingsManager: this.settingsManager,
			});
			const updates = await packageManager.checkForAvailableUpdates();
			return updates.map((update) => update.displayName);
		} catch {
			// offline
			return [];
		}
	}

	// ----------------------------------------------------------------------------
	// INTERNAL HELPERS
	// ----------------------------------------------------------------------------

	private async checkTmuxKeyboardSetup(): Promise<string | undefined> {
		if (!process.env.TMUX) return undefined;

		const runTmuxShow = (option: string): Promise<string | undefined> => {
			return new Promise((resolve) => {
				const proc = spawn("tmux", ["show", "-gv", option], {
					stdio: ["ignore", "pipe", "ignore"],
				});
				let stdout = "";
				const timer = setTimeout(() => {
					proc.kill();
					resolve(undefined);
				}, TMUX_LOOKUP_TIMEOUT_MS);

				proc.stdout?.on("data", (data) => {
					stdout += data.toString();
				});
				proc.on("error", () => {
					clearTimeout(timer);
					resolve(undefined);
				});
				proc.on("close", (code) => {
					clearTimeout(timer);
					resolve(code === 0 ? stdout.trim() : undefined);
				});
			});
		};

		const [extendedKeys, extendedKeysFormat] = await Promise.all([
			runTmuxShow("extended-keys"),
			runTmuxShow("extended-keys-format"),
		]);

		if (extendedKeys === undefined) return undefined;

		if (extendedKeys !== "on" && extendedKeys !== "always") {
			return "Enable extended-keys in tmux config";
		}

		if (extendedKeysFormat === "xterm") {
			return "Set extended-keys-format to csi-u";
		}

		return undefined;
	}

	private getChangelogForDisplay(): string | undefined {
		if (this.session.state.messages.length > 0) {
			return undefined;
		}

		const lastVersion = this.settingsManager.getLastChangelogVersion();
		const changelogPath = getChangelogPath();
		const entries = parseChangelog(changelogPath);

		if (!lastVersion) {
			this.settingsManager.setLastChangelogVersion(VERSION);
			this.reportInstallTelemetry(VERSION);
			return undefined;
		}

		const [major, minor, patch] = VERSION.split("-")[0]
			.split(".")
			.map(Number);
		const currentEntry = {
			major: major || 0,
			minor: minor || 0,
			patch: patch || 0,
			content: "",
		};
		const newEntries = getNewEntries(entries, lastVersion).filter(
			(entry) => compareVersions(entry, currentEntry) <= 0,
		);
		if (newEntries.length > 0) {
			this.settingsManager.setLastChangelogVersion(VERSION);
			this.reportInstallTelemetry(VERSION);
			return newEntries
				.map((entry) => normalizeChangelogLinks(entry.content, entry))
				.join("\n\n");
		}

		return undefined;
	}

	private reportInstallTelemetry(version: string): void {
		if (isTruthyEnvFlag(process.env[BRAND.env.offline])) return;
		if (!isInstallTelemetryEnabled(this.settingsManager)) return;

		void fetch(getInstallPingUrl(version), {
			headers: { "User-Agent": getGamaUserAgent(version) },
			signal: AbortSignal.timeout(INSTALL_PING_TIMEOUT_MS),
		})
			.then(() => undefined)
			.catch(() => {
				// offline
				return undefined;
			});
	}

	getMarkdownThemeWithSettings(): MarkdownTheme {
		return getMarkdownThemeWithSettings(this);
	}

	configurePromptSummary(component: UserMessageComponent, text: string): void {
		configurePromptSummary(this, component, text);
	}

	private getStartupExpansionState(): boolean {
		return this.options.verbose || this.toolOutputExpanded;
	}

	private shouldShowStartupHeader(): boolean {
		return (
			this.options.verbose === true ||
			this.settingsManager.getQuietStartup() !== true
		);
	}

	private addSessionCard(): void {
		const branch = this.footerDataProvider.getGitBranch();
		if (!branch) return;
		const displayBranch = sanitizeBinaryOutput(stripAnsi(branch));
		this.chatContainer.addChild(
			new ThemedText(
				() => theme.fg("dim", `Branch: ${displayBranch}`),
				1,
				0,
			),
		);
		this.chatContainer.addChild(new Spacer(1));
	}

	private shouldShowStartupDetails(): boolean {
		return (
			this.options.verbose === true ||
			this.settingsManager.getQuietStartup() === false
		);
	}

	showLoadedResources(options?: LoadedResourcesOptions): void {
		renderLoadedResources(
			{
				container: this.loadedResourcesContainer,
				session: this.session,
				cwd: this.sessionManager.getCwd(),
				showDetails: this.shouldShowStartupDetails(),
				expanded: this.getStartupExpansionState(),
			},
			options,
		);
	}

	async bindCurrentSessionExtensions(): Promise<void> {
		const uiContext = this.createExtensionUIContext();
		await this.session.bindExtensions({
			uiContext,
			mode: "tui",
			abortHandler: () => {
				this.restoreQueuedMessagesToEditor({ abort: true });
			},
			commandContextActions: {
				waitForIdle: () => this.session.waitForIdle(),
				newSession: async (options) => {
					this.clearStatusIndicator();
					try {
						return await this.runtimeHost.newSession(options);
					} catch (error: unknown) {
						return this.handleFatalRuntimeError("Create failed", error);
					}
				},
				fork: async (entryId, options) => {
					try {
						const result = await this.runtimeHost.fork(entryId, options);
						if (!result.cancelled) {
							this.editor.setText(result.selectedText ?? "");
							this.showStatus("Forked session");
						}
						return { cancelled: result.cancelled };
					} catch (error: unknown) {
						return this.handleFatalRuntimeError("Fork failed", error);
					}
				},
				navigateTree: async (targetId, options) => {
					const result = await this.session.navigateTree(targetId, {
						summarize: options?.summarize,
						customInstructions: options?.customInstructions,
						replaceInstructions: options?.replaceInstructions,
						label: options?.label,
					});
					if (result.cancelled) {
						return { cancelled: true };
					}

					this.resetActivity();
					this.chatContainer.clear();
					this.renderInitialMessages();
					if (result.editorText && !this.editor.getText().trim()) {
						this.editor.setText(result.editorText);
					}
					this.showStatus("Point selected");
					void this.flushCompactionQueue({ willRetry: false });
					return { cancelled: false };
				},
				switchSession: async (sessionPath, options) => {
					return this.handleResumeSession(sessionPath, options);
				},
				reload: async () => {
					await runReloadCommand(this);
				},
			},
			shutdownHandler: () => {
				this.shutdownRequested = true;
				if (this.session.isIdle) {
					void this.shutdown();
				}
			},
			onError: (error) => {
				this.showExtensionError(error.extensionPath, error.error);
			},
		});

		setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
		this.setupAutocompleteProvider();

		const extensionRunner = this.session.extensionRunner;
		this.setupExtensionShortcuts(extensionRunner);
		this.showLoadedResources({
			force: false,
			showDiagnosticsWhenQuiet: true,
		});
		this.showStartupNoticesIfNeeded();
	}

	private applyFullscreenScrollbarSetting(): void {
		this.transcriptScrollView?.setScrollbar(
			this.settingsManager.getFullscreenScrollbar(),
		);
	}

	private ensurePngTranscoder(): void {
		ensurePngTranscoder(() => {
			this.ui.invalidate();
			this.ui.requestRender();
		});
	}

	applyRuntimeSettings(): void {
		setCapabilityOverrides(
			this.settingsManager.getTerminalCapabilityOverrides(),
		);
		this.ensurePngTranscoder();
		configureHttpDispatcher(this.settingsManager.getHttpIdleTimeoutMs());
		this.applyFullscreenScrollbarSetting();
		if (this.renderer instanceof AltScreen) {
			this.renderer.setCopyOnSelect(
				this.settingsManager.getFullscreenCopyOnSelect(),
			);
			this.renderer.setWheelScrollLines(
				this.settingsManager.getFullscreenWheelScrollLines(),
			);
		}
		this.footer.setSession(this.session);
		this.footerDataProvider.setCwd(this.sessionManager.getCwd());
		this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
		this.outputPad = this.settingsManager.getOutputPad();
		this.ui.setShowHardwareCursor(
			this.settingsManager.getShowHardwareCursor(),
		);
		const clearOnShrink = this.settingsManager.getClearOnShrink();
		this.ui.setClearOnShrink(clearOnShrink);
		if (!clearOnShrink && !this.activeStatusIndicator) {
			this.statusContainer.clear();
		}
		const editorPaddingX = this.settingsManager.getEditorPaddingX();
		const autocompleteMaxVisible =
			this.settingsManager.getAutocompleteMaxVisible();
		this.defaultEditor.setPaddingX(editorPaddingX);
		this.defaultEditor.setAutocompleteMaxVisible(autocompleteMaxVisible);
		if (this.editor !== this.defaultEditor) {
			this.editor.setPaddingX?.(editorPaddingX);
			this.editor.setAutocompleteMaxVisible?.(autocompleteMaxVisible);
		}
	}

	private async rebindCurrentSession(
		options: { renderBeforeBind?: boolean } = {},
	): Promise<void> {
		return rebindCurrentSession(this, options);
	}

	async handleFatalRuntimeError(
		prefix: string,
		error: unknown,
	): Promise<never> {
		const message = errorMessage(error);
		this.showError(`${prefix}: ${message}`);
		const extensionHint = this.getCrashExtensionHint(error);
		if (extensionHint) {
			this.chatContainer.addChild(
				new ThemedText(
					() => theme.fg("warning", extensionHint),
					this.outputPad,
					0,
				),
			);
		}
		this.recordCrash("fatal_error", error);
		stopThemeWatcher();
		this.stop("transcript");
		process.exit(1);
	}

	getCrashExtensionHint(error: unknown): string | undefined {
		try {
			return formatCrashExtensionHint(
				findExtensionStackMatches(
					error instanceof Error ? error.stack : undefined,
					this.session.resourceLoader.getExtensions().extensions,
				),
			);
		} catch {
			// no hint
			return undefined;
		}
	}

	recordCrash(
		kind: "uncaught_exception" | "fatal_error",
		error: unknown,
	): boolean {
		try {
			return (
				recordCrash({
					kind,
					error,
					sessionFile: this.session.sessionFile,
					cwd: this.session.sessionManager.getCwd(),
				}) !== undefined
			);
		} catch {
			// no crash
			return false;
		}
	}

	renderCurrentSessionState(): void {
		renderCurrentSessionState(this);
	}

	getMarkdownTransformers(): MarkdownTransformer[] {
		return getMarkdownTransformers(this);
	}

	// writer ---------------------------------------------------------------------

	setupExtensionShortcuts(extensionRunner: PluginHost): void {
		const shortcuts = extensionRunner.getShortcuts(
			this.keybindings.getEffectiveConfig(),
		);
		if (shortcuts.size === 0) return;

		const createContext = (): ExtensionContext => ({
			ui: this.createExtensionUIContext(),
			mode: "tui",
			hasUI: true,
			cwd: this.sessionManager.getCwd(),
			sessionManager: this.sessionManager,
			modelRegistry: extensionRunner.getModelRegistry(),
			model: this.session.model,
			scopedModels: this.session.scopedModels,
			thinkingLevel: this.session.thinkingLevel,
			isIdle: () => this.session.isIdle,
			signal: this.session.agent.signal,
			abort: () => {
				this.restoreQueuedMessagesToEditor({ abort: true });
			},
			hasPendingMessages: () => this.session.pendingMessageCount > 0,
			shutdown: () => {
				this.shutdownRequested = true;
			},
			getContextUsage: () => this.session.getContextUsage(),
			compact: (options) => {
				void (async () => {
					try {
						const result = await this.session.compact(
							options?.customInstructions,
						);
						options?.onComplete?.(result);
					} catch (error) {
						const err =
							error instanceof Error ? error : new Error(String(error));
						options?.onError?.(err);
					}
				})();
			},
			getSystemPrompt: () => this.session.systemPrompt,
		});

		this.defaultEditor.onExtensionShortcut = (data: string) => {
			for (const [shortcutStr, shortcut] of shortcuts) {
				if (matchesKey(data, shortcutStr as KeyId)) {
					Promise.resolve(shortcut.handler(createContext())).catch(
						(err) => {
							this.showError(`Shortcut failed: ${errorMessage(err)}`);
						},
					);
					return true;
				}
			}
			return false;
		};
	}

	private setExtensionStatus(key: string, text: string | undefined): void {
		this.footerDataProvider.setExtensionStatus(key, text);
		this.ui.requestRender();
	}

	private setEditorWorkingStatusIndicator(
		indicator: StatusIndicator | undefined,
	): boolean {
		this.defaultEditor.setWorkingStatusIndicator(undefined);
		if (!isWorkingStatusEditor(this.editor)) return false;
		this.editor.setWorkingStatusIndicator(indicator);
		return true;
	}

	showStatusIndicator(indicator: StatusIndicator): void {
		this.activeStatusIndicator?.dispose();
		this.activeStatusIndicator = indicator;
		this.activeWorkingIndicatorEmbedded = false;
		this.statusContainer.clear();
		this.setEditorWorkingStatusIndicator(undefined);
		if (this.setEditorWorkingStatusIndicator(indicator)) {
			this.activeWorkingIndicatorEmbedded = true;
			return;
		}
		this.statusContainer.addChild(indicator);
	}

	clearStatusIndicator(kind?: StatusIndicator["kind"]): void {
		if (kind && this.activeStatusIndicator?.kind !== kind) {
			return;
		}
		const clearedIndicator = this.activeStatusIndicator;
		const clearedIndicatorWasEmbedded = this.activeWorkingIndicatorEmbedded;
		clearedIndicator?.dispose();
		this.activeStatusIndicator = undefined;
		this.activeWorkingIndicatorEmbedded = false;
		this.statusContainer.clear();
		this.setEditorWorkingStatusIndicator(undefined);
		if (
			clearedIndicator &&
			!clearedIndicatorWasEmbedded &&
			this.options.tuiMode === "regular" &&
			this.ui.getClearOnShrink()
		) {
			this.statusContainer.addChild(this.idleStatus);
		}
	}

	private setWorkingVisible(visible: boolean): void {
		this.workingVisible = visible;
		if (!visible) {
			this.clearStatusIndicator("working");
			this.ui.requestRender();
			return;
		}
		this.ui.requestRender();
	}

	private setWorkingIndicator(options?: WorkingIndicatorOptions): void {
		if (this.activeStatusIndicator?.kind === "working") {
			this.activeStatusIndicator.setIndicator(options);
		}
		this.ui.requestRender();
	}

	private setHiddenThinkingLabel(label?: string): void {
		this.hiddenThinkingLabel = label ?? this.defaultHiddenThinkingLabel;
		for (const child of this.chatContainer.children) {
			if (child instanceof AssistantMessageComponent) {
				child.setHiddenThinkingLabel(this.hiddenThinkingLabel);
			}
		}
		if (this.streamingComponent) {
			this.streamingComponent.setHiddenThinkingLabel(
				this.hiddenThinkingLabel,
			);
		}
		this.handViewComponent?.setHiddenThinkingLabel(this.hiddenThinkingLabel);
		this.ui.requestRender();
	}

	private setExtensionWidget(
		key: string,
		content:
			| string[]
			| ((tui: TUI, thm: Theme) => Component & { dispose?(): void })
			| undefined,
		options?: ExtensionWidgetOptions,
	): void {
		const placement = options?.placement ?? "aboveEditor";
		const removeExisting = (
			map: Map<string, Component & { dispose?(): void }>,
		) => {
			const existing = map.get(key);
			if (existing?.dispose) existing.dispose();
			map.delete(key);
		};

		removeExisting(this.extensionWidgetsAbove);
		removeExisting(this.extensionWidgetsBelow);

		if (content === undefined) {
			this.renderWidgets();
			return;
		}

		let component: Component & { dispose?(): void };

		if (Array.isArray(content)) {
			const container = new Container();
			for (const line of content.slice(0, TermApp.MAX_WIDGET_LINES)) {
				container.addChild(new Text(line, 1, 0));
			}
			if (content.length > TermApp.MAX_WIDGET_LINES) {
				container.addChild(
					new ThemedText(
						() => theme.fg("muted", "... (widget truncated)"),
						1,
						0,
					),
				);
			}
			component = container;
		} else {
			component = content(this.ui, theme);
		}

		const targetMap =
			placement === "belowEditor"
				? this.extensionWidgetsBelow
				: this.extensionWidgetsAbove;
		targetMap.set(key, component);
		this.renderWidgets();
	}

	private clearExtensionWidgets(): void {
		for (const widget of this.extensionWidgetsAbove.values()) {
			widget.dispose?.();
		}
		for (const widget of this.extensionWidgetsBelow.values()) {
			widget.dispose?.();
		}
		this.extensionWidgetsAbove.clear();
		this.extensionWidgetsBelow.clear();
		this.renderWidgets();
	}

	rebuildChatFromMessages(): void {
		rebuildChatFromMessages(this);
	}

	resetExtensionUI(): void {
		if (this.extensionSelector) {
			this.hideExtensionSelector();
		}
		if (this.extensionInput) {
			this.hideExtensionInput();
		}
		if (this.extensionEditor) {
			this.hideExtensionEditor();
		}
		this.ui.hideOverlay();
		this.clearExtensionTerminalInputListeners();
		this.setExtensionFooter(undefined);
		this.setExtensionHeader(undefined);
		this.clearExtensionWidgets();
		this.footerDataProvider.clearExtensionStatuses();
		this.footer.invalidate();
		this.autocompleteProviderWrappers = [];
		this.setCustomEditorComponent(undefined);
		this.setupAutocompleteProvider();
		this.defaultEditor.onExtensionShortcut = undefined;
		this.updateTerminalTitle();
		this.workingVisible = true;
		this.setWorkingIndicator();
		if (this.activeStatusIndicator?.kind === "working") {
			this.activeStatusIndicator.setMessage(
				`${this.defaultWorkingMessage} (${keyText("app.interrupt")} to ` +
					`interrupt)`,
			);
		}
		this.setHiddenThinkingLabel();
	}

	private renderWidgets(): void {
		if (!this.widgetContainerAbove || !this.widgetContainerBelow) return;
		this.renderWidgetContainer(
			this.widgetContainerAbove,
			this.extensionWidgetsAbove,
			true,
			true,
		);
		this.renderWidgetContainer(
			this.widgetContainerBelow,
			this.extensionWidgetsBelow,
			false,
			false,
		);
		this.ui.requestRender();
	}

	private renderWidgetContainer(
		container: Container,
		widgets: Map<string, Component & { dispose?(): void }>,
		spacerWhenEmpty: boolean,
		leadingSpacer: boolean,
	): void {
		container.clear();

		if (widgets.size === 0) {
			if (spacerWhenEmpty) {
				container.addChild(new Spacer(1));
			}
			return;
		}

		if (leadingSpacer) {
			container.addChild(new Spacer(1));
		}
		for (const component of widgets.values()) {
			container.addChild(component);
		}
	}

	private setExtensionFooter(
		factory:
			| ((
					tui: TUI,
					thm: Theme,
					footerData: ReadonlyFooterDataProvider,
			  ) => Component & { dispose?(): void })
			| undefined,
	): void {
		if (this.customFooter?.dispose) {
			this.customFooter.dispose();
		}

		this.footerContainer.clear();
		if (factory) {
			this.customFooter = factory(this.ui, theme, this.footerDataProvider);
			this.footerContainer.addChild(this.customFooter);
		} else {
			this.customFooter = undefined;
			this.footerContainer.addChild(this.footer);
		}

		this.ui.requestRender();
	}

	private setExtensionHeader(
		factory:
			| ((tui: TUI, thm: Theme) => Component & { dispose?(): void })
			| undefined,
	): void {
		if (!this.builtInHeader) {
			return;
		}

		if (this.customHeader?.dispose) {
			this.customHeader.dispose();
		}

		const currentHeader = this.customHeader ?? this.builtInHeader;
		const index = this.headerContainer.children.indexOf(currentHeader);
		const nextHeader = factory ? factory(this.ui, theme) : this.builtInHeader;

		this.customHeader = factory ? nextHeader : undefined;
		if (isExpandable(nextHeader)) {
			nextHeader.setExpanded(this.toolOutputExpanded);
		}

		if (index !== -1) {
			this.headerContainer.children[index] = nextHeader;
		} else if (factory) {
			this.headerContainer.children.unshift(nextHeader);
		}

		this.ui.requestRender();
	}

	private addExtensionTerminalInputListener(
		handler: (
			data: string,
		) => { consume?: boolean; data?: string } | undefined,
	): () => void {
		const subscription = {
			handler,
			unsubscribe: this.ui.addInputListener(handler),
		};
		this.extensionTerminalInputSubscriptions.add(subscription);
		return () => {
			subscription.unsubscribe();
			this.extensionTerminalInputSubscriptions.delete(subscription);
		};
	}

	private rebindExtensionTerminalInputListeners(): void {
		for (const subscription of this.extensionTerminalInputSubscriptions) {
			subscription.unsubscribe();
			subscription.unsubscribe = this.ui.addInputListener(
				subscription.handler,
			);
		}
	}

	private clearExtensionTerminalInputListeners(): void {
		for (const subscription of this.extensionTerminalInputSubscriptions) {
			subscription.unsubscribe();
		}
		this.extensionTerminalInputSubscriptions.clear();
	}

	private createExtensionUIContext(): ExtensionUIContext {
		return {
			select: (title, options, opts) =>
				this.showExtensionSelector(title, options, opts),
			confirm: (title, message, opts) =>
				this.showExtensionConfirm(title, message, opts),
			input: (title, placeholder, opts) =>
				this.showExtensionInput(title, placeholder, opts),
			notify: (message, type) => this.showExtensionNotify(message, type),
			onTerminalInput: (handler) =>
				this.addExtensionTerminalInputListener(handler),
			setStatus: (key, text) => this.setExtensionStatus(key, text),
			setWorkingMessage: (message) => {
				if (this.activeStatusIndicator?.kind === "working") {
					this.activeStatusIndicator.setMessage(
						message ?? this.defaultWorkingMessage,
					);
				}
			},
			setWorkingVisible: (visible) => this.setWorkingVisible(visible),
			setWorkingIndicator: (options) => this.setWorkingIndicator(options),
			setHiddenThinkingLabel: (label) => this.setHiddenThinkingLabel(label),
			setWidget: (key, content, options) =>
				this.setExtensionWidget(key, content, options),
			setFooter: (factory) => this.setExtensionFooter(factory),
			setHeader: (factory) => this.setExtensionHeader(factory),
			setTitle: (title) => this.ui.terminal.setTitle(title),
			custom: (factory, options) =>
				this.showExtensionCustom(factory, options),
			pasteToEditor: (text) =>
				this.editor.handleInput(`${PASTE_START}${text}${PASTE_END}`),
			setEditorText: (text) => this.editor.setText(text),
			getEditorText: () =>
				this.editor.getExpandedText?.() ?? this.editor.getText(),
			editor: (title, prefill) => this.showExtensionEditor(title, prefill),
			addAutocompleteProvider: (factory) => {
				this.autocompleteProviderWrappers.push(factory);
				this.setupAutocompleteProvider();
			},
			setEditorComponent: (factory) =>
				this.setCustomEditorComponent(factory),
			getEditorComponent: () => this.editorComponentFactory,
			get theme() {
				return theme;
			},
			getAllThemes: () => getAvailableThemesWithPaths(),
			getTheme: (name) => getThemeByName(name),
			setTheme: (themeOrName) => {
				if (themeOrName instanceof Theme) {
					return this.themeController.setThemeInstance(themeOrName);
				}
				const result = this.themeController.setThemeName(themeOrName);
				if (result.success) {
					if (this.settingsManager.getTheme() !== themeOrName) {
						this.settingsManager.setTheme(themeOrName);
					}
				}
				return result;
			},
			getToolsExpanded: () => this.toolOutputExpanded,
			setToolsExpanded: (expanded) => this.setToolsExpanded(expanded),
		};
	}

	private showExtensionSelector(
		title: string,
		options: string[],
		opts?: ExtensionUIDialogOptions,
	): Promise<string | undefined> {
		return new Promise((resolve) => {
			if (opts?.signal?.aborted) {
				resolve(undefined);
				return;
			}

			const onAbort = () => {
				this.hideExtensionSelector();
				resolve(undefined);
			};
			opts?.signal?.addEventListener("abort", onAbort, { once: true });

			this.extensionSelector = new ExtensionSelectorComponent(
				title,
				options,
				(option) => {
					opts?.signal?.removeEventListener("abort", onAbort);
					this.hideExtensionSelector();
					resolve(option);
				},
				() => {
					opts?.signal?.removeEventListener("abort", onAbort);
					this.hideExtensionSelector();
					resolve(undefined);
				},
				{
					tui: this.ui,
					timeout: opts?.timeout,
					onToggleToolsExpanded: () => this.toggleToolOutputExpansion(),
				},
			);

			this.disposeActiveSelector();
			this.editorContainer.clear();
			this.editorContainer.addChild(this.extensionSelector);
			this.ui.setFocus(this.extensionSelector);
			this.ui.requestRender();
		});
	}

	private restoreEditor(): void {
		this.editorContainer.clear();
		this.editorContainer.addChild(this.editor);
		this.ui.setFocus(this.editor);
		this.ui.requestRender();
	}

	private hideExtensionSelector(): void {
		this.extensionSelector?.dispose();
		this.extensionSelector = undefined;
		this.restoreEditor();
	}

	private async showExtensionConfirm(
		title: string,
		message: string,
		opts?: ExtensionUIDialogOptions,
	): Promise<boolean> {
		const result = await this.showExtensionSelector(
			`${title}\n${message}`,
			["Yes", "No"],
			opts,
		);
		return result === "Yes";
	}

	async promptForMissingSessionCwd(
		error: MissingSessionCwdError,
	): Promise<string | undefined> {
		const confirmed = await this.showExtensionConfirm(
			"Session cwd not found",
			formatMissingSessionCwdPrompt(error.issue),
		);
		return confirmed ? error.issue.fallbackCwd : undefined;
	}

	private showExtensionInput(
		title: string,
		placeholder?: string,
		opts?: ExtensionUIDialogOptions,
	): Promise<string | undefined> {
		return new Promise((resolve) => {
			if (opts?.signal?.aborted) {
				resolve(undefined);
				return;
			}

			const onAbort = () => {
				this.hideExtensionInput();
				resolve(undefined);
			};
			opts?.signal?.addEventListener("abort", onAbort, { once: true });

			this.extensionInput = new ExtensionInputComponent(
				title,
				placeholder,
				(value) => {
					opts?.signal?.removeEventListener("abort", onAbort);
					this.hideExtensionInput();
					resolve(value);
				},
				() => {
					opts?.signal?.removeEventListener("abort", onAbort);
					this.hideExtensionInput();
					resolve(undefined);
				},
				{ tui: this.ui, timeout: opts?.timeout },
			);

			this.disposeActiveSelector();
			this.editorContainer.clear();
			this.editorContainer.addChild(this.extensionInput);
			this.ui.setFocus(this.extensionInput);
			this.ui.requestRender();
		});
	}

	private hideExtensionInput(): void {
		this.extensionInput?.dispose();
		this.extensionInput = undefined;
		this.restoreEditor();
	}

	private showExtensionEditor(
		title: string,
		prefill?: string,
	): Promise<string | undefined> {
		return new Promise((resolve) => {
			this.extensionEditor = new ExtensionEditorComponent(
				this.ui,
				this.keybindings,
				title,
				prefill,
				(value) => {
					this.hideExtensionEditor();
					resolve(value);
				},
				() => {
					this.hideExtensionEditor();
					resolve(undefined);
				},
				undefined,
				this.settingsManager.getExternalEditorCommand(),
			);

			this.disposeActiveSelector();
			this.editorContainer.clear();
			this.editorContainer.addChild(this.extensionEditor);
			this.ui.setFocus(this.extensionEditor);
			this.ui.requestRender();
		});
	}

	private hideExtensionEditor(): void {
		this.editorContainer.clear();
		this.editorContainer.addChild(this.editor);
		this.extensionEditor = undefined;
		this.ui.setFocus(this.editor);
		this.ui.requestRender();
	}

	private setCustomEditorComponent(factory: EditorFactory | undefined): void {
		this.editorComponentFactory = factory;

		const currentText = this.editor.getText();

		this.disposeActiveSelector();
		this.editorContainer.clear();

		if (factory) {
			const newEditor = factory(this.ui, getEditorTheme(), this.keybindings);

			newEditor.onSubmit = this.defaultEditor.onSubmit;
			newEditor.onChange = this.defaultEditor.onChange;

			newEditor.setText(currentText);

			if (newEditor.borderColor !== undefined) {
				newEditor.borderColor = this.defaultEditor.borderColor;
			}
			if (newEditor.setPaddingX !== undefined) {
				newEditor.setPaddingX(this.defaultEditor.getPaddingX());
			}
			if (newEditor.setAutocompleteMaxVisible !== undefined) {
				newEditor.setAutocompleteMaxVisible(
					this.defaultEditor.getAutocompleteMaxVisible(),
				);
			}

			if (newEditor.setAutocompleteProvider && this.autocompleteProvider) {
				newEditor.setAutocompleteProvider(this.autocompleteProvider);
			}

			const customEditor = newEditor as unknown as Record<string, unknown>;
			if (
				"actionHandlers" in customEditor &&
				customEditor.actionHandlers instanceof Map
			) {
				if (!customEditor.onEscape) {
					customEditor.onEscape = () => this.defaultEditor.onEscape?.();
				}
				if (!customEditor.onCtrlD) {
					customEditor.onCtrlD = () => this.defaultEditor.onCtrlD?.();
				}
				if (!customEditor.onPasteImage) {
					customEditor.onPasteImage = () =>
						this.defaultEditor.onPasteImage?.();
				}
				if (!customEditor.onExtensionShortcut) {
					customEditor.onExtensionShortcut = (data: string) =>
						this.defaultEditor.onExtensionShortcut?.(data);
				}
				for (const [action, handler] of this.defaultEditor.actionHandlers) {
					(customEditor.actionHandlers as Map<string, () => void>).set(
						action,
						handler,
					);
				}
			}

			this.editor = newEditor;
		} else {
			this.defaultEditor.setText(currentText);
			this.editor = this.defaultEditor;
		}

		this.editorContainer.addChild(this.editor as Component);
		if (this.activeStatusIndicator) {
			this.statusContainer.clear();
			this.activeWorkingIndicatorEmbedded =
				this.setEditorWorkingStatusIndicator(this.activeStatusIndicator);
			if (!this.activeWorkingIndicatorEmbedded) {
				this.statusContainer.addChild(this.activeStatusIndicator);
			}
		}
		this.ui.setFocus(this.editor as Component);
		this.ui.requestRender();
	}

	private showExtensionNotify(
		message: string,
		type?: "info" | "warning" | "error",
	): void {
		if (type === "error") {
			this.showError(message);
		} else if (type === "warning") {
			this.showWarning(message);
		} else {
			this.showStatus(message);
		}
	}

	private async showExtensionCustom<T>(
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
	): Promise<T> {
		const savedText = this.editor.getText();
		const isOverlay = options?.overlay ?? false;

		const restoreEditor = () => {
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.editor.setText(savedText);
			this.ui.setFocus(this.editor);
			this.ui.requestRender();
		};

		return new Promise((resolve, reject) => {
			let component: Component & { dispose?(): void };
			let closed = false;

			const close = (result: T) => {
				if (closed) return;
				closed = true;
				if (isOverlay) this.ui.hideOverlay();
				else restoreEditor();
				resolve(result);
				try {
					component?.dispose?.();
				} catch {
					// cleanup
				}
			};

			Promise.resolve(factory(this.ui, theme, this.keybindings, close))
				.then((c) => {
					if (closed) return;
					component = c;
					if (isOverlay) {
						const resolveOptions = (): OverlayOptions | undefined => {
							if (options?.overlayOptions) {
								const opts =
									typeof options.overlayOptions === "function"
										? options.overlayOptions()
										: options.overlayOptions;
								return opts;
							}
							const componentWidth = (component as { width?: number })
								.width;
							return componentWidth
								? { width: componentWidth }
								: undefined;
						};
						const handle = this.ui.showOverlay(
							component,
							resolveOptions(),
						);
						options?.onHandle?.(handle);
					} else {
						this.disposeActiveSelector();
						this.editorContainer.clear();
						this.editorContainer.addChild(component);
						this.ui.setFocus(component);
						this.ui.requestRender();
					}
				})
				.catch((err) => {
					if (closed) return;
					if (!isOverlay) restoreEditor();
					reject(err);
				});
		});
	}

	private showExtensionError(extensionPath: string, error: string): void {
		const msg = `Extension error: ${extensionPath}: ${formatNotice(error)}`;

		const text = new ThemedText(() => theme.fg("error", msg), 1, 0);

		this.chatContainer.addChild(text);
		this.ui.requestRender();
	}

	private setupKeyHandlers(): void {
		this.defaultEditor.onEscape = () => {
			if (this.session.isStreaming) {
				this.restoreQueuedMessagesToEditor({ abort: true });
			} else if (this.session.isBashRunning) {
				this.session.abortBash();
			} else if (this.isBashMode) {
				this.editor.setText("");
				this.isBashMode = false;
				this.updateEditorBorderColor();
			} else if (!this.editor.getText().trim()) {
				const action = this.settingsManager.getDoubleEscapeAction();
				if (action !== "none") {
					const now = Date.now();
					if (now - this.lastEscapeTime < DOUBLE_ESCAPE_MS) {
						this.showUserMessageSelector();
						this.lastEscapeTime = 0;
					} else {
						this.lastEscapeTime = now;
					}
				}
			}
		};

		this.defaultEditor.onAction("app.clear", () => this.handleCtrlC());
		this.defaultEditor.onCtrlD = () => this.handleCtrlD();
		this.defaultEditor.onAction("app.suspend", () => this.handleCtrlZ());
		this.defaultEditor.onAction("app.thinking.cycle", () =>
			this.cycleThinkingLevel(),
		);
		this.defaultEditor.onAction("app.model.cycleForward", () =>
			this.cycleModel("forward"),
		);
		this.defaultEditor.onAction("app.model.cycleBackward", () =>
			this.cycleModel("backward"),
		);

		this.ui.onDebug = () => this.handleDebugCommand();
		this.defaultEditor.onAction("app.model.select", () =>
			this.showModelSelector(),
		);
		this.defaultEditor.onAction("app.tools.expand", () =>
			this.toggleToolOutputExpansion(),
		);
		this.defaultEditor.onAction("app.thinking.toggle", () =>
			this.toggleThinkingBlockVisibility(),
		);
		this.defaultEditor.onAction(
			"app.editor.external",
			() => void this.handleOpenExternalEditor(),
		);
		this.defaultEditor.onAction(
			"app.message.copy",
			() =>
				void this.handleCopyCommand({
					flashConfirmation: true,
					preferSelection: true,
				}),
		);
		this.defaultEditor.onAction("app.message.followUp", () =>
			this.handleFollowUp(),
		);
		this.defaultEditor.onAction("app.message.dequeue", () =>
			this.handleDequeue(),
		);
		this.defaultEditor.onAction("app.session.new", () =>
			this.handleClearCommand(),
		);
		this.defaultEditor.onAction("app.session.fork", () =>
			this.showUserMessageSelector(),
		);
		this.defaultEditor.onAction("app.session.resume", () =>
			this.showSessionSelector(),
		);

		this.defaultEditor.onChange = (text: string) => {
			const wasBashMode = this.isBashMode;
			this.isBashMode = text.trimStart().startsWith("!");
			if (wasBashMode !== this.isBashMode) {
				this.updateEditorBorderColor();
			}
		};

		this.defaultEditor.onPasteImage = () => {
			void this.handleClipboardPaste();
		};
	}

	private async handleRightClickPaste(): Promise<void> {
		const target = this.renderer.getFocusedComponent();
		const handleInput = target?.handleInput;
		if (!target || !handleInput) return;
		try {
			const text = await readClipboardText();
			if (!text || this.renderer.getFocusedComponent() !== target) return;
			handleInput.call(target, `${PASTE_START}${text}${PASTE_END}`);
			this.ui.requestRender();
		} catch {
			// best effort
		}
	}

	private async handleClipboardPaste(): Promise<void> {
		try {
			const filePaths = await readClipboardFilePaths();
			if (filePaths) {
				if (filePaths.some((filePath) => /\p{Cc}/u.test(filePath))) {
					throw new Error("Invalid clipboard path");
				}
				const paths = this.isBashMode
					? filePaths
							.map((filePath) => quoteCommandArgument(filePath, "posix"))
							.join(" ")
					: filePaths.join("\n");
				const cursor = this.editor.getCursor?.();
				const currentLine = cursor
					? (this.editor.getText().split("\n")[cursor.line] ?? "")
					: "";
				const characterBeforeCursor =
					cursor && cursor.col > 0 ? currentLine[cursor.col - 1] : "";
				const characterAfterCursor = cursor ? currentLine[cursor.col] : "";
				const leadingSpace =
					characterBeforeCursor && !/\s/.test(characterBeforeCursor)
						? " "
						: "";
				const trailingSpace =
					characterAfterCursor && !/\s/.test(characterAfterCursor)
						? " "
						: "";
				this.editor.insertTextAtCursor?.(
					`${leadingSpace}${paths}${trailingSpace}`,
				);
				this.ui.requestRender();
				return;
			}

			const image = await readClipboardImage();
			if (image) {
				pruneTempFiles({
					prefix: `${BRAND.slug}-clipboard-`,
					maxAgeMs: CLIPBOARD_TEMP_MAX_AGE_MS,
					isTarget: (name) => /\.(png|jpe?g|webp|gif)$/i.test(name),
				});
				const tmpDir = tmpdir();
				const ext = extensionForImageMimeType(image.mimeType) ?? "png";
				const fileName = `${BRAND.slug}-clipboard-${crypto.randomUUID()}.${ext}`;
				const filePath = path.join(tmpDir, fileName);
				fs.writeFileSync(filePath, Buffer.from(image.bytes), {
					mode: PRIVATE_FILE_MODE,
				});

				this.editor.insertTextAtCursor?.(filePath);
				this.ui.requestRender();
				return;
			}

			const text = await readClipboardText();
			if (text) {
				this.editor.insertTextAtCursor?.(text);
				this.ui.requestRender();
			}
		} catch (error) {
			this.showError(`Paste failed: ${errorMessage(error)}`);
		}
	}

	private handleStartupSubmit(text: string): void {
		this.editor.setText(text);
		this.showStatus("Startup in progress");
	}

	async routeBuiltinInput(text: string): Promise<boolean> {
		if (text.startsWith("!")) {
			const isExcluded = text.startsWith("!!");
			const bashCommand = isExcluded
				? text.slice(2).trim()
				: text.slice(1).trim();
			if (bashCommand) {
				if (this.session.isBashRunning) {
					this.showWarning("Bash is running, press Esc");
					this.editor.setText(text);
					return true;
				}
				this.editor.setText("");
				this.editor.addToHistory?.(text);
				await runBashCommand(this, bashCommand, isExcluded);
				this.isBashMode = false;
				this.updateEditorBorderColor();
				return true;
			}
		}

		const separator = text.indexOf(" ");
		const name = separator === -1 ? text : text.slice(0, separator);
		const argument =
			separator === -1 ? undefined : text.slice(separator + 1).trim();

		if (!name.startsWith("/")) return false;

		const handler = termSlashHandlers(this).get(name.slice(1));
		if (!handler) return false;

		this.editor.setText("");

		try {
			return await handler(argument);
		} catch (error) {
			this.showError(`Command failed: ${errorMessage(error)}`);
			return true;
		}
	}

	// ----------------------------------------------------------------------------
	// WRITERS
	// ----------------------------------------------------------------------------

	private setupEditorSubmitHandler(): void {
		this.defaultEditor.onSubmit = async (text: string) => {
			text = text.trim();
			if (!text) return;
			this.dismissWelcomeLogo();

			const parsed = parseDeliveryPrefix(text);
			if (parsed.setDefault) {
				this.settingsManager.setDefaultDeliveryMode(parsed.setDefault);
				this.editor.addToHistory?.(text);
				this.editor.setText("");
				this.showStatus(
					parsed.setDefault === "steer"
						? "Default: steering"
						: "Default: queue",
				);
				this.ui.requestRender();
				return;
			}
			text = parsed.text;
			if (!text) return;

			if (await this.routeBuiltinInput(text)) return;

			if (!hasUsableModel(this.session.model) && !text.startsWith("/")) {
				this.showPromptWithoutModel(text);
				return;
			}

			if (this.session.isCompacting) {
				if (this.isExtensionCommand(text)) {
					this.editor.addToHistory?.(text);
					this.editor.setText("");
					try {
						await this.session.prompt(text);
					} catch (error) {
						this.reportPromptFailure(text, error);
					}
				} else {
					this.queueCompactionMessage(
						text,
						parsed.delivery ??
							this.settingsManager.getDefaultDeliveryMode(),
					);
				}
				return;
			}

			if (this.session.isStreaming) {
				this.editor.addToHistory?.(text);
				this.editor.setText("");
				try {
					await this.session.prompt(text, {
						streamingBehavior:
							parsed.delivery ??
							this.settingsManager.getDefaultDeliveryMode(),
					});
				} catch (error) {
					this.reportPromptFailure(text, error);
					return;
				}
				this.updatePendingMessagesDisplay();
				this.ui.requestRender();
				return;
			}

			this.flushPendingBashComponents();

			if (this.onInputCallback) {
				this.onInputCallback(text);
			} else {
				this.pendingUserInputs.push(text);
			}
			this.editor.addToHistory?.(text);
		};
	}

	subscribeToAgent(): void {
		subscribeToAgent(this);
	}

	async handleEvent(event: SessionEvent): Promise<void> {
		return handleEvent(this, event);
	}

	handleAgentStart(): void {
		handleAgentStart(this);
	}

	handleTurnStart(): void {
		handleTurnStart(this);
	}

	handleQueueUpdate(): void {
		handleQueueUpdate(this);
	}

	handleEntryAppended(event: AgentEventOf<"entry_appended">): void {
		handleEntryAppended(this, event);
	}

	handleSessionInfoChanged(): void {
		handleSessionInfoChanged(this);
	}

	handleThinkingLevelChanged(): void {
		handleThinkingLevelChanged(this);
	}

	estimateStreamingOutputTokens(message: AssistantMessage): number {
		return estimateStreamingOutputTokens(message);
	}

	handleMessageStart(event: AgentEventOf<"message_start">): void {
		handleMessageStart(this, event);
	}

	handleMessageUpdate(event: AgentEventOf<"message_update">): void {
		handleMessageUpdate(this, event);
	}

	handleMessageEnd(event: AgentEventOf<"message_end">): void {
		handleMessageEnd(this, event);
	}

	maybeWarnAboutCacheCold(isAssistant: boolean): void {
		maybeWarnAboutCacheCold(this, isAssistant);
	}

	handleHandsStarted(event: AgentEventOf<"hands_started">): void {
		handleHandsStarted(this, event);
	}

	handleHandsUpdated(event: AgentEventOf<"hands_updated">): void {
		handleHandsUpdated(this, event);
	}

	handleHandsFinished(event: AgentEventOf<"hands_finished">): void {
		handleHandsFinished(this, event);
	}

	openHand(handId: string): void {
		openHand(this, handId);
	}

	closeHand(): void {
		closeHand(this);
	}

	handleToolExecutionStart(event: AgentEventOf<"tool_execution_start">): void {
		handleToolExecutionStart(this, event);
	}

	handleToolExecutionUpdate(
		event: AgentEventOf<"tool_execution_update">,
	): void {
		handleToolExecutionUpdate(this, event);
	}

	handleToolExecutionEnd(event: AgentEventOf<"tool_execution_end">): void {
		handleToolExecutionEnd(this, event);
	}

	handleAgentEnd(event: AgentEventOf<"agent_end">): void {
		handleAgentEnd(this, event);
	}

	async handleAgentSettled(): Promise<void> {
		return handleAgentSettled(this);
	}

	handleCompactionStart(event: AgentEventOf<"compaction_start">): void {
		handleCompactionStart(this, event);
	}

	handleCompactionEnd(event: AgentEventOf<"compaction_end">): void {
		handleCompactionEnd(this, event);
	}

	handleAutoRetryStart(event: AgentEventOf<"auto_retry_start">): void {
		handleAutoRetryStart(this, event);
	}

	handleAutoRetryEnd(event: AgentEventOf<"auto_retry_end">): void {
		handleAutoRetryEnd(this, event);
	}

	handleSummarizationRetryScheduled(
		event: AgentEventOf<"summarization_retry_scheduled">,
	): void {
		handleSummarizationRetryScheduled(this, event);
	}

	handleSummarizationRetryAttemptStart(
		event: AgentEventOf<"summarization_retry_attempt_start">,
	): void {
		handleSummarizationRetryAttemptStart(this, event);
	}

	handleSummarizationRetryFinished(): void {
		handleSummarizationRetryFinished(this);
	}

	getUserMessageText(message: Message): string {
		return getUserMessageText(message);
	}

	showStatus(
		message: string,
		tone: "dim" | "success" | "warning" | "error" = "dim",
	): void {
		showStatus(this, message, tone);
	}

	addCustomEntryToChat(
		entry: Extract<SessionEntry, { type: "custom" }>,
	): void {
		addCustomEntryToChat(this, entry);
	}

	isSilentTool(toolName: string): boolean {
		return isSilentTool(toolName);
	}

	resetActivity(): void {
		resetActivity(this);
	}

	trackActivity(
		toolCallId: string,
		name: string,
		args: unknown,
		timestamp = Date.now(),
	): void {
		trackActivity(this, toolCallId, name, args, timestamp);
	}

	addChatChild(component: Component): Spacer | null {
		return addChatChild(this, component);
	}

	dropChatChild(component: Component, spacer: Spacer | null): void {
		dropChatChild(this, component, spacer);
	}

	ensureActions(startedAt?: number): void {
		ensureActions(this, startedAt);
	}

	settleRunningActivities(message: string, aborted = false): void {
		settleRunningActivities(this, message, aborted);
	}

	updateActivity(toolCallId: string, update: Partial<ActivityRecord>): void {
		updateActivity(this, toolCallId, update);
	}

	addMessageToChat(
		message: AgentMessage,
		options?: AddMessageToChatOptions,
	): void {
		addMessageToChat(this, message, options);
	}

	renderSessionItems(
		items: readonly RenderSessionItem[],
		options: { updateFooter?: boolean; populateHistory?: boolean } = {},
	): void {
		renderSessionItems(this, items, options);
	}

	renderSessionEntries(
		entries: SessionEntry[],
		options: { updateFooter?: boolean; populateHistory?: boolean } = {},
	): void {
		renderSessionEntries(this, entries, options);
	}

	addCompactionCostNotice(notice: CompactionCostNotice): void {
		addCompactionCostNotice(this, notice);
	}

	maybeShowThinkingDropNotice(message: AssistantMessage): void {
		maybeShowThinkingDropNotice(this, message);
	}

	renderInitialMessages(): void {
		renderInitialMessages(this);
	}

	async getUserInput(): Promise<string> {
		const queuedInput = this.pendingUserInputs.shift();
		if (queuedInput !== undefined) {
			return queuedInput;
		}

		return new Promise((resolve) => {
			this.onInputCallback = (text: string) => {
				this.onInputCallback = undefined;
				resolve(text);
			};
		});
	}

	handleCtrlC(): void {
		handleCtrlC(this);
	}

	private handleCtrlD(): void {
		handleCtrlD(this);
	}

	isShuttingDown = false;

	async shutdown(options?: {
		fromSignal?: boolean;
		signal?: NodeJS.Signals;
	}): Promise<void> {
		return shutdown(this, options);
	}

	emergencyTerminalExit(): never {
		return emergencyTerminalExit(this);
	}

	uncaughtCrash(error: Error): never {
		return uncaughtCrash(this, error);
	}

	async checkShutdownRequested(): Promise<void> {
		return checkShutdownRequested(this);
	}

	private registerSignalHandlers(): void {
		registerSignalHandlers(this);
	}

	unregisterSignalHandlers(): void {
		unregisterSignalHandlers(this);
	}

	private handleCtrlZ(): void {
		handleCtrlZ(this);
	}

	async handleFollowUp(): Promise<void> {
		return handleFollowUp(this);
	}

	private handleDequeue(): void {
		handleDequeue(this);
	}

	updateEditorBorderColor(): void {
		if (this.isBashMode) {
			this.editor.borderColor = theme.getBashModeBorderColor();
		} else {
			const level = this.session.thinkingLevel || "off";
			this.editor.borderColor = theme.getThinkingBorderColor(level);
		}
		this.activeStatusIndicator?.invalidate();
		this.ui.requestRender();
	}

	refreshModelIndicators(): void {
		this.footer.invalidate();
		this.updateEditorBorderColor();
	}

	async handleReasonCommand(argument: string | undefined): Promise<void> {
		await handleReasonCommand(this, argument);
	}

	applyReasoningLevel(level: ThinkingLevel): void {
		applyReasoningLevel(this, level);
	}

	private cycleThinkingLevel(): void {
		cycleThinkingLevel(this);
	}

	private async cycleModel(direction: "forward" | "backward"): Promise<void> {
		return cycleModel(this, direction);
	}

	private toggleToolOutputExpansion(): void {
		toggleToolOutputExpansion(this);
	}

	setToolsExpanded(expanded: boolean): void {
		setToolsExpanded(this, expanded);
	}

	updateThinkingBlockVisibility(): void {
		updateThinkingBlockVisibility(this);
	}

	toggleThinkingBlockVisibility(): void {
		toggleThinkingBlockVisibility(this);
	}

	private async handleOpenExternalEditor(): Promise<void> {
		const editorCmd = this.settingsManager.getExternalEditorCommand();
		const content = this.editor.getExpandedText?.() ?? this.editor.getText();
		this.ui.stop();
		try {
			const result = await editInExternalEditor({
				command: editorCmd,
				content,
			});
			if (result.status === "complete") {
				this.editor.setText(result.content);
			} else if (result.reason === "timeout") {
				this.showStatus("Editor timed out");
			}
		} finally {
			this.ui.start();
			this.ui.requestRender(true);
		}
	}

	clearEditor(): void {
		this.editor.setText("");
		this.ui.requestRender();
	}

	private showPromptWithoutModel(text: string): void {
		this.editor.addToHistory?.(text);
		this.editor.setText("");
		const component = new UserMessageComponent(
			text,
			this.outputPad,
			this.getMarkdownTransformers(),
		);
		this.addChatChild(component);
		this.showError(formatNoModelsAvailableMessage());
	}

	showError(errorMessage: string): void {
		showError(this, errorMessage);
	}

	showWarning(warningMessage: string): void {
		showWarning(this, warningMessage);
	}

	showNewVersionNotification(release: LatestGamaRelease): void {
		const isInstalled = () => this.updateNoticeVersion === release.version;

		const title = () =>
			isInstalled()
				? theme.bold(theme.fg("success", "Update Installed"))
				: theme.bold(theme.fg("warning", "Update Available"));
		const updateInstruction = () =>
			isInstalled()
				? theme.fg(
						"success",
						`Updated to ${release.version}. Restart ${APP_NAME}`,
					)
				: theme.fg("muted", `New version ${release.version}, run `) +
					theme.fg("accent", `${APP_NAME} update`);
		const changelogLine = () =>
			theme.fg("muted", "Run ") +
			theme.fg("accent", "/changelog") +
			theme.fg("muted", " for details");
		const note = release.note?.trim();

		const card = new ThemedText(
			() => `${title()}\n${updateInstruction()}`,
			1,
			0,
		);
		this.updateNoticeCard = card;

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(
			new DynamicBorder((line) =>
				theme.fg(isInstalled() ? "success" : "warning", line),
			),
		);
		this.chatContainer.addChild(
			new MouseRegion(card, (event) => {
				if (event.type !== "click" || event.button !== "left")
					return undefined;
				void installRelease(this, release);
				return { handled: true };
			}),
		);
		if (note) {
			this.chatContainer.addChild(new Spacer(1));
			this.chatContainer.addChild(
				new Markdown(note, 1, 0, this.getMarkdownThemeWithSettings(), {
					color: (text) => theme.fg("muted", text),
				}),
			);
			this.chatContainer.addChild(new Spacer(1));
		}
		this.chatContainer.addChild(new ThemedText(changelogLine, 1, 0));
		this.chatContainer.addChild(
			new DynamicBorder((line) =>
				theme.fg(isInstalled() ? "success" : "warning", line),
			),
		);
		this.ui.requestRender();
	}

	handleUpdateCommand(): void {
		const release = this.availableRelease;
		if (!release) {
			this.showStatus("No update available");
			return;
		}
		void installRelease(this, release);
	}

	showChangelogPanel(version: string | undefined, markdown: string): void {
		const body = markdown
			.replace(/^##\s+\[?\d+\.\d+\.\d+\]?[^\n]*\n?/, "")
			.trim();
		const label = version ?? VERSION;
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DynamicBorder());
		this.chatContainer.addChild(
			new ThemedText(
				() =>
					`${theme.fg("accent", "Changelog")}  ` +
					`${chip(theme.fg("accent", label))}`,
				1,
				0,
			),
		);
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(
			new Markdown(body, 1, 0, this.getMarkdownThemeWithSettings()),
		);
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DynamicBorder());
		this.ui.requestRender();
	}

	showPackageUpdateNotification(packages: string[]): void {
		const updateInstruction = () =>
			theme.fg("muted", "Package updates ready, run ") +
			theme.fg("accent", `${APP_NAME} update --extensions`);
		const packageLines = packages.map((pkg) => `- ${pkg}`).join("\n");

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(
			new DynamicBorder((text) => theme.fg("warning", text)),
		);
		this.chatContainer.addChild(
			new ThemedText(
				() => {
					const title = theme.bold(
						theme.fg("warning", "Package Updates Available"),
					);
					const packagesLabel = theme.fg("muted", "Packages:");
					return `${title}\n${updateInstruction()}\n${packagesLabel}\n${packageLines}`;
				},
				1,
				0,
			),
		);
		this.chatContainer.addChild(
			new DynamicBorder((text) => theme.fg("warning", text)),
		);
		this.ui.requestRender();
	}

	private compactionQueuedTexts(mode: "steer" | "followUp"): string[] {
		return this.compactionQueuedMessages
			.filter((msg) => msg.mode === mode)
			.map((msg) => msg.text);
	}

	private getAllQueuedMessages(): { steering: string[]; followUp: string[] } {
		return {
			steering: [
				...this.session.getSteeringMessages(),
				...this.compactionQueuedTexts("steer"),
			],
			followUp: [
				...this.session.getFollowUpMessages(),
				...this.compactionQueuedTexts("followUp"),
			],
		};
	}

	private clearAllQueues(): { steering: string[]; followUp: string[] } {
		const { steering, followUp } = this.session.clearQueue();
		const compactionSteering = this.compactionQueuedTexts("steer");
		const compactionFollowUp = this.compactionQueuedTexts("followUp");
		this.compactionQueuedMessages = [];
		return {
			steering: [...steering, ...compactionSteering],
			followUp: [...followUp, ...compactionFollowUp],
		};
	}

	updatePendingMessagesDisplay(): void {
		this.pendingMessagesContainer.clear();
		if (this.handViewId !== undefined) return;
		for (const component of this.pendingBashComponents) {
			this.pendingMessagesContainer.addChild(component);
		}

		const { steering, followUp } = this.getAllQueuedMessages();
		const addSpacer = () => {
			const children = this.pendingMessagesContainer.children;
			if (
				children.length === 0 ||
				!(children[children.length - 1] instanceof Spacer)
			) {
				this.pendingMessagesContainer.addChild(new Spacer(1));
			}
		};

		for (const message of steering) {
			addSpacer();
			this.pendingMessagesContainer.addChild(
				new UserMessageComponent(
					message,
					this.outputPad,
					this.getMarkdownTransformers(),
				),
			);
		}

		if (followUp.length === 0) return;
		addSpacer();
		this.pendingMessagesContainer.addChild(
			this.getQueuedMessagesComponent(followUp),
		);
	}

	private getQueuedMessagesComponent(
		messages: string[],
	): QueuedMessagesComponent {
		if (!this.queuedMessagesComponent) {
			this.queuedMessagesComponent = new QueuedMessagesComponent(() =>
				this.ui.requestRender(),
			);
		}

		this.queuedMessagesComponent.setMessages(messages);
		return this.queuedMessagesComponent;
	}

	restoreQueuedMessagesToEditor(options?: {
		abort?: boolean;
		currentText?: string;
	}): number {
		const { steering, followUp } = this.clearAllQueues();
		const allQueued = [...steering, ...followUp];
		if (allQueued.length === 0) {
			this.updatePendingMessagesDisplay();
			if (options?.abort) {
				void this.session.abort();
			}
			return 0;
		}
		const queuedText = allQueued.join("\n\n");
		const currentText = options?.currentText ?? this.editor.getText();
		const combinedText = [queuedText, currentText]
			.filter((t) => t.trim())
			.join("\n\n");
		this.editor.setText(combinedText);
		this.updatePendingMessagesDisplay();
		if (options?.abort) {
			void this.session.abort();
		}
		return allQueued.length;
	}

	reportPromptFailure(text: string, error: unknown): void {
		this.showError(errorMessage(error, "Unknown error"));
		const current = this.editor.getText().trim();
		this.editor.setText(current ? `${text}\n\n${current}` : text);
		this.ui.requestRender();
	}

	queueCompactionMessage(text: string, mode: "steer" | "followUp"): void {
		queueCompactionMessage(this, text, mode);
	}

	isExtensionCommand(text: string): boolean {
		return isExtensionCommand(this, text);
	}

	async flushCompactionQueue(options?: {
		willRetry?: boolean;
	}): Promise<void> {
		return flushCompactionQueue(this, options);
	}

	private flushPendingBashComponents(): void {
		flushPendingBashComponents(this);
	}

	private setModalMouse(active: boolean): void {
		if (this.renderer instanceof MainScreen)
			this.renderer.setMouseTracking(active);
	}

	private disposeActiveSelector(): void {
		const dispose = this.activeSelectorDispose;
		this.activeSelectorToken = undefined;
		this.activeSelectorDispose = undefined;
		dispose?.();
	}

	showSelector(
		create: (done: () => void) => {
			component: Component;
			focus: Component;
			dispose?: () => void;
		},
	): void {
		const token = {};
		let dispose: (() => void) | undefined;
		const done = () => {
			dispose?.();
			if (this.activeSelectorToken !== token) return;
			this.activeSelectorToken = undefined;
			this.activeSelectorDispose = undefined;
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.ui.setFocus(this.editor);
			this.setModalMouse(false);
			this.ui.requestRender();
		};
		const created = create(done);
		dispose = created.dispose;
		this.disposeActiveSelector();
		this.activeSelectorToken = token;
		this.activeSelectorDispose = dispose;
		this.editorContainer.clear();
		this.editorContainer.addChild(created.component);
		this.ui.setFocus(created.focus);
		this.setModalMouse(true);
		this.ui.requestRender();
	}

	showContextPanel(rows: ReadonlyArray<[string, string]>): void {
		showContextPanel(this, rows);
	}

	showCachePanel(): void {
		showCachePanel(this);
	}

	showStatsPanel(): void {
		showStatsPanel(this);
	}

	async fetchModelCatalogsWithLoader(): Promise<void> {
		const loader = new BorderedLoader(this.ui, theme, "Fetching models", {
			cancellable: false,
		});
		const controller = new AbortController();
		let timedOut = false;
		const timeout = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, CATALOG_TIMEOUT_MS);
		this.editorContainer.clear();
		this.editorContainer.addChild(loader);
		this.ui.requestRender();
		try {
			await refreshModelCatalogs(
				this.session.modelRuntime,
				controller.signal,
			);
		} catch (error) {
			const failure = errorMessage(error);
			const message = timedOut
				? "Refresh timed out"
				: `Refresh failed: ${failure}`;
			this.showWarning(message);
		} finally {
			clearTimeout(timeout);
			loader.dispose();
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.ui.setFocus(this.editor);
			this.ui.requestRender();
		}
	}

	async findExactModelMatch(
		searchTerm: string,
	): Promise<Model<any> | undefined> {
		await this.fetchModelCatalogsWithLoader();
		return findExactModelReferenceMatch(searchTerm, [
			...availableModelsFor(this.session),
		]);
	}

	updateAvailableProviderCount(): void {
		const models = availableModelsFor(this.session);
		const uniqueProviders = new Set(models.map((model) => model.provider));
		this.footerDataProvider.setAvailableProviderCount(uniqueProviders.size);
	}

	async maybeWarnAboutAnthropicSubscriptionAuth(
		model: Model<any> | undefined = this.session.model,
	): Promise<void> {
		if (this.settingsManager.getWarnings().anthropicExtraUsage === false) {
			return;
		}
		if (this.anthropicSubscriptionWarningShown) {
			return;
		}
		if (!model || model.provider !== "anthropic") {
			return;
		}

		try {
			const apiKey = (
				await this.session.modelRuntime.getAuth(model.provider)
			)?.auth.apiKey;
			if (!isAnthropicSubscriptionAuthKey(apiKey)) {
				return;
			}
			this.anthropicSubscriptionWarningShown = true;
			this.showWarning(ANTHROPIC_SUBSCRIPTION_AUTH_WARNING);
		} catch {
			// auth missing
		}
	}

	showConnectProviderDialog(prefill?: ConnectProviderInput): void {
		this.showSelector((done) => {
			const dialog = new ConnectProviderDialogComponent({
				onContinue: (input) => {
					done();
					void connectProvider(this, input);
				},
				onCancel: () => {
					done();
					this.ui.requestRender();
				},
				initialBaseUrl: prefill?.baseUrl,
				initialApiKey: prefill?.apiKey,
			});
			return { component: dialog, focus: dialog };
		});
	}

	showProviderSelector(providers: readonly ProviderChoice[]): void {
		this.showSelector((done) => {
			const selector = new ProviderSelectorComponent({
				providers,
				onSelect: (providerId) => {
					done();
					this.showEditProviderDialog(providerId);
				},
				onDelete: (providerId) => {
					done();
					void deleteProvider(this, providerId);
				},
				onCancel: () => {
					done();
					this.ui.requestRender();
				},
			});
			return { component: selector, focus: selector };
		});
	}

	showEditProviderDialog(providerId: string): void {
		const provider = this.session.modelRuntime.getProvider(providerId);
		this.showSelector((done) => {
			const dialog = new ConnectProviderDialogComponent({
				title: `Edit provider ${providerId}`,
				submitLabel: "Save",
				apiKeyPlaceholder: "unchanged",
				baseUrlOptional: true,
				onContinue: (input) => {
					done();
					const baseUrl =
						input.baseUrl.trim() !== ""
							? input.baseUrl
							: (provider?.baseUrl ?? "");
					void this.saveProviderEndpoint(providerId, {
						...input,
						baseUrl,
					});
				},
				onCancel: () => {
					done();
					this.ui.requestRender();
				},
			});
			return { component: dialog, focus: dialog };
		});
	}

	private async saveProviderEndpoint(
		providerId: string,
		input: ConnectProviderInput,
	): Promise<void> {
		const baseUrl = normalizeBaseUrl(input.baseUrl);
		if (!baseUrl) {
			this.showError(BASE_URL_REQUIRED_MESSAGE);
			this.showEditProviderDialog(providerId);
			return;
		}
		const apiKey = input.apiKey.trim();
		try {
			await saveProviderBaseUrl(getModelsPath(), providerId, baseUrl);
			if (apiKey !== "") {
				const authStorage = AuthStorage.create(getAuthPath());
				await authStorage.modify(providerId, async () => ({
					type: "api_key",
					key: apiKey,
				}));
			}
			await this.session.modelRuntime.refresh({
				allowNetwork: false,
				providers: [providerId],
			});
			this.updateAvailableProviderCount();
			this.refreshModelIndicators();
			this.footer.invalidate();
			this.showStatus(`Updated ${providerId}`, "success");
		} catch (error) {
			this.showError(errorMessage(error));
			this.showEditProviderDialog(providerId);
		}
	}

	showModelSelector(
		initialSearchInput?: string,
		providerFilter?: string,
		options?: { skipInitialRefresh?: boolean },
	): void {
		this.showSelector((done) => {
			const selectModel = async (model: Model<any>) => {
				try {
					await this.session.setModel(model, { persist: true });
					try {
						await rememberCustomProviderModel(getModelsPath(), model);
					} catch (error) {
						this.showWarning(`Model not saved: ${errorMessage(error)}`);
					}
					this.updateAvailableProviderCount();
					this.refreshModelIndicators();
					done();
					void this.maybeWarnAboutAnthropicSubscriptionAuth(model);
				} catch (error) {
					done();
					this.showError(errorMessage(error));
				}
			};
			const defaultProvider = this.settingsManager.getDefaultProvider();
			const defaultModel = this.settingsManager.getDefaultModel();
			const selector = new ModelSelectorComponent(
				this.ui,
				this.session.model,
				this.session.modelRuntime,
				this.session.scopedModels,
				(model) => selectModel(model),
				() => {
					done();
					this.ui.requestRender();
				},
				initialSearchInput,
				(model) => selectModel(model),
				defaultProvider && defaultModel
					? { provider: defaultProvider, id: defaultModel }
					: undefined,
				providerFilter,
				() => this.showConnectProviderDialog(),
				options?.skipInitialRefresh ?? false,
			);
			return {
				component: selector,
				focus: selector,
				dispose: () => selector.dispose(),
			};
		});
	}

	private showUserMessageSelector(): void {
		const userMessages = this.session.getUserMessagesForForking();

		if (userMessages.length === 0) {
			this.showStatus("No messages found");
			return;
		}

		const initialSelectedId = userMessages[userMessages.length - 1]?.entryId;

		this.showSelector((done) => {
			const selector = new UserMessageSelectorComponent(
				userMessages.map((m) => ({ id: m.entryId, text: m.text })),
				async (entryId) => {
					done();
					try {
						const result = await this.runtimeHost.fork(entryId);
						if (result.cancelled) {
							this.ui.requestRender();
							return;
						}

						this.editor.setText(result.selectedText ?? "");
						this.showStatus("Forked session");
					} catch (error: unknown) {
						this.showError(errorMessage(error));
					}
				},
				() => {
					done();
					this.ui.requestRender();
				},
				initialSelectedId,
			);
			return { component: selector, focus: selector.getMessageList() };
		});
	}

	showSessionSelector(): void {
		this.showSelector((done) => {
			const selector = new SessionSelectorComponent(
				(onProgress, signal) =>
					SessionStore.list(
						this.sessionManager.getCwd(),
						this.sessionManager.getSessionDir(),
						onProgress,
						signal,
					),
				(onProgress, signal) =>
					this.sessionManager.usesDefaultSessionDir()
						? SessionStore.listAll(onProgress, signal)
						: SessionStore.listAll(
								this.sessionManager.getSessionDir(),
								onProgress,
								signal,
							),
				async (sessionPath) => {
					done();
					await this.handleResumeSession(sessionPath);
				},
				() => {
					done();
					this.ui.requestRender();
				},
				() => {
					void this.shutdown();
				},
				() => this.ui.requestRender(),
				{
					renameSession: async (
						sessionFilePath: string,
						nextName: string | undefined,
					) => {
						const next = (nextName ?? "").trim();
						if (!next) return;
						const mgr = SessionStore.open(sessionFilePath);
						mgr.appendSessionInfo(next);
					},
					keybindings: this.keybindings,
				},

				this.sessionManager.getSessionFile(),
			);
			return {
				component: selector,
				focus: selector,
				dispose: () => selector.dispose(),
			};
		});
	}

	private async handleResumeSession(
		sessionPath: string,
		options?: Parameters<ExtensionCommandContext["switchSession"]>[1],
	): Promise<{ cancelled: boolean }> {
		return handleResumeSession(this, sessionPath, options);
	}

	private async handleCopyCommand(
		options: { flashConfirmation?: boolean; preferSelection?: boolean } = {},
	): Promise<void> {
		if (
			options.preferSelection &&
			this.ui instanceof AltScreen &&
			!this.ui.getCopyOnSelect() &&
			this.ui.hasActiveSelection()
		) {
			await this.ui.copyActiveSelectionToClipboard();
			return;
		}

		const text = this.session.getLastAssistantText();
		if (!text) {
			this.showError("No messages");
			return;
		}

		try {
			await copyToClipboard(text);
			if (options.flashConfirmation && this.ui instanceof AltScreen) {
				this.ui.flash("Copied!");
			} else {
				this.showStatus("Message copied");
			}
		} catch (error) {
			this.showError(errorMessage(error));
		}
	}

	private async handleClearCommand(): Promise<void> {
		this.clearStatusIndicator();
		try {
			const result = await this.runtimeHost.newSession();
			if (result.cancelled) {
				return;
			}
			this.chatContainer.addChild(new Spacer(1));
			this.chatContainer.addChild(
				new ThemedText(
					() => theme.fg("accent", "New session started"),
					1,
					1,
				),
			);
			this.ui.requestRender();
		} catch (error: unknown) {
			await this.handleFatalRuntimeError("Create failed", error);
		}
	}

	private handleDebugCommand(): void {
		const width = this.ui.terminal.columns;
		const height = this.ui.terminal.rows;
		const allLines = this.ui.render(width);

		const debugLogPath = getDebugLogPath();
		const debugData = [
			`Debug output at ${new Date().toISOString()}`,
			`Terminal: ${width}x${height}`,
			`Total lines: ${allLines.length}`,
			"",
			"=== All rendered lines with visible widths ===",
			...allLines.map((line, idx) => {
				const lineWidth = visibleWidth(line);
				const escaped = JSON.stringify(line);

				return `[${idx}] (w=${lineWidth}) ${escaped}`;
			}),
			"",
			"=== Agent messages (JSONL) ===",
			...this.session.messages.map((msg) => JSON.stringify(msg)),
			"",
		].join("\n");

		fs.mkdirSync(path.dirname(debugLogPath), {
			recursive: true,
			mode: PRIVATE_DIR_MODE,
		});
		fs.writeFileSync(debugLogPath, debugData, { mode: PRIVATE_FILE_MODE });

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(
			new ThemedText(
				() =>
					`${theme.fg("accent", "Debug log written")}\n${theme.fg("muted", debugLogPath)}`,
				1,
				1,
			),
		);
		this.ui.requestRender();
	}

	stop(
		fullscreenExitOutput = this.settingsManager.getFullscreenExitOutput(),
	): void {
		this.disposeActiveSelector();
		if (this.settingsManager.getShowTerminalProgress()) {
			this.ui.terminal.setProgress(false);
		}
		this.clearStatusIndicator();
		this.themeController.disableAutoSync();
		this.clearExtensionTerminalInputListeners();
		this.welcomeLogo?.dispose();
		this.welcomeLogo = undefined;
		this.footer.dispose();
		this.footerDataProvider.dispose();
		if (this.unsubscribe) {
			this.unsubscribe();
		}
		if (this.isInitialized) {
			this.stopInteractiveTui(fullscreenExitOutput);
			this.isInitialized = false;
		}
		this.unregisterSignalHandlers();
	}
}
