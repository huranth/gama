// SETTINGS --------------------------------------------------------------------

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ThinkingLevel } from "@huranth/gama-agent-core";
import {
	type CacheRetention,
	DEFAULT_MAX_AGENT_RETRY_DELAY_MS,
	type Model,
	type Transport,
} from "@huranth/gama-ai";
import type {
	TuiMode as RendererTuiMode,
	ScrollViewScrollbar,
	TerminalCapabilities,
	WheelScrollLines,
} from "@huranth/gama-tui";
import lockfile from "proper-lockfile";
import { BRAND, CONFIG_DIR_NAME, getAgentDir } from "../config.ts";
import { writeFileAtomicSync } from "../utils/atomic-write.ts";
import { PRIVATE_DIR_MODE } from "../utils/mode.ts";
import { normalizePath, resolvePath } from "../utils/paths.ts";
import { sleepSync } from "../utils/sleep.ts";
import { stripBom } from "../utils/text.ts";
import { MS_PER_SECOND } from "../utils/time.ts";
import { DEFAULT_COMPACTION_SETTINGS } from "./comp/compact.ts";
import {
	DEFAULT_HTTP_IDLE_TIMEOUT_MS,
	parseHttpIdleTimeoutMs,
} from "./http-dispatcher.ts";
import { defaultToolNames } from "./tools/meta.ts";

// TYPES -----------------------------------------------------------------------

export interface CompactionModelOverride {
	reserveTokens?: number;
	keepRecentTokens?: number;
}

// compaction settings

export interface CompactionSettings {
	enabled?: boolean;
	reserveTokens?: number;
	keepRecentTokens?: number;
	limitTokens?: number;
	triggerTokens?: number;
	modelOverrides?: Record<string, CompactionModelOverride>;
}

// summary settings

export interface BranchSummarySettings {
	reserveTokens?: number;
	skipPrompt?: boolean;
}

// retry settings

export interface ProviderRetrySettings {
	timeoutMs?: number;
	maxRetries?: number;
	maxRetryDelayMs?: number;
}

// retry settings

export interface RetrySettings {
	enabled?: boolean;
	maxRetries?: number;
	baseDelayMs?: number;
	maxAgentDelayMs?: number;
	provider?: ProviderRetrySettings;
}

// tui mode

export type TuiMode = RendererTuiMode;

// exit output

export type FullscreenExitOutput = "transcript" | "resume-hint";

// terminal settings

export interface TerminalSettings {
	showImages?: boolean;
	imageWidthCells?: number;
	clearOnShrink?: boolean;
	showTerminalProgress?: boolean;
	hyperlinks?: boolean | "auto";
	images?: "kitty" | "iterm2" | "auto" | false;
	trueColor?: boolean | "auto";
}

// image settings

export interface ImageSettings {
	autoResize?: boolean;
	blockImages?: boolean;
}

// budgets settings

export interface ThinkingBudgetsSettings {
	minimal?: number;
	low?: number;
	medium?: number;
	high?: number;
}

// rendering mode

export type MermaidRenderingMode = "off" | "final" | "streaming";

// CONSTANTS -------------------------------------------------------------------

export const CACHE_WARMING_MODES = ["off", "streaming", "idle"] as const;

// warming mode

export type CacheWarmingMode = (typeof CACHE_WARMING_MODES)[number];

const CACHE_RETENTIONS: readonly CacheRetention[] = ["short", "long", "none"];

const DEFAULT_ASSUMED_CACHE_TTL_SECONDS = 300;

export const DEFAULT_CACHE_WARM_SAVINGS_RATIO = 3;

// markdown settings

export interface MarkdownSettings {
	codeBlockIndent?: string;
	mermaid?: MermaidRenderingMode;
}

// warning settings

export interface WarningSettings {
	anthropicExtraUsage?: boolean;
}

// codemode mode

export type CodemodeMode = "on" | "only";

// codemode settings

export interface CodemodeSettings {
	mode?: CodemodeMode;
	inlineBudget?: number;
}

// quiet startup

export type QuietStartup = boolean | "header";

// transport setting

export type TransportSetting = Transport;

// source object

export interface PackageSourceObject {
	source: string;
	autoload?: boolean;
	extensions?: string[];
	skills?: string[];
	prompts?: string[];
	themes?: string[];
}

// package source

export type PackageSource = string | PackageSourceObject;

// SCHEMA ----------------------------------------------------------------------

export interface Settings {
	lastChangelogVersion?: string;
	defaultProvider?: string;
	defaultModel?: string;
	defaultThinkingLevel?: ThinkingLevel;
	modelThinkingLevels?: Record<string, ThinkingLevel>;
	transport?: TransportSetting;
	steeringMode?: "all" | "one-at-a-time";
	followUpMode?: "all" | "one-at-a-time";
	defaultDeliveryMode?: "steer" | "followUp";
	theme?: string;
	compaction?: CompactionSettings;
	branchSummary?: BranchSummarySettings;
	retry?: RetrySettings;
	hideThinkingBlock?: boolean;
	promptSummaries?: boolean;
	notifyOnTurnEnd?: boolean;
	externalEditor?: string;
	shellPath?: string;
	quietStartup?: QuietStartup;
	shellCommandPrefix?: string;
	npmCommand?: string[];
	collapseChangelog?: boolean;
	enableInstallTelemetry?: boolean;
	deviceId?: string;
	packages?: PackageSource[];
	extensions?: string[];
	skills?: string[];
	prompts?: string[];
	themes?: string[];
	enableSkillCommands?: boolean;
	terminal?: TerminalSettings;
	images?: ImageSettings;
	enabledModels?: string[];
	defaultTools?: string[];
	doubleEscapeAction?: "fork" | "none";
	thinkingBudgets?: ThinkingBudgetsSettings;
	editorPaddingX?: number;
	outputPad?: 0 | 1;
	autocompleteMaxVisible?: number;
	showHardwareCursor?: boolean;
	markdown?: MarkdownSettings;
	warnings?: WarningSettings;
	codemode?: CodemodeSettings;
	sessionDir?: string;
	httpProxy?: string;
	httpIdleTimeoutMs?: number;
	cacheWarming?: CacheWarmingMode;
	cacheTtlSeconds?: number;
	cacheWarmSavingsRatio?: number;
	cacheRetention?: CacheRetention;
	websocketConnectTimeoutMs?: number;
	tuiMode?: TuiMode;
	fullscreenExitOutput?: FullscreenExitOutput;
	fullscreenScrollbar?: ScrollViewScrollbar;
	fullscreenCopyOnSelect?: boolean;
	fullscreenWheelScrollLines?: WheelScrollLines;
}

// settings scope

export type SettingsScope = "global" | "project";

// STORAGE ---------------------------------------------------------------------

export interface SettingsStorage {
	withLock(
		scope: SettingsScope,
		fn: (current: string | undefined) => string | undefined,
	): void;
}

// settings error

export interface SettingsError {
	scope: SettingsScope;
	path?: string;
	error: Error;
}

// settings paths

type SettingsPaths = Partial<Record<SettingsScope, string>>;

const DEFAULT_COMPACTION_TOKEN_SETTINGS: Required<CompactionModelOverride> = {
	reserveTokens: DEFAULT_COMPACTION_SETTINGS.reserveTokens,
	keepRecentTokens: DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
};

const DEFAULT_MAX_RETRIES = 3;

const DEFAULT_RETRY_BASE_DELAY_MS = 2000;

const MIN_WHEEL_SCROLL_LINES = 1;

const MAX_WHEEL_SCROLL_LINES = 100;

const LOCK_ATTEMPTS = 10;

const LOCK_RETRY_DELAY_MS = 20;

const DIR_MODE = PRIVATE_DIR_MODE;

const DEFAULT_IMAGE_WIDTH_CELLS = 60;

const MIN_IMAGE_WIDTH_CELLS = 1;

const MIN_EDITOR_PADDING_X = 0;

const MAX_EDITOR_PADDING_X = 3;

const MIN_AUTOCOMPLETE_VISIBLE = 3;

const MAX_AUTOCOMPLETE_VISIBLE = 20;

const DEFAULT_AUTOCOMPLETE_VISIBLE = 5;

const DEFAULT_CODE_BLOCK_INDENT = "  ";

const DEFAULT_EDITORS = { windows: "notepad", unix: "nano" } as const;

// default editor

export function getDefaultExternalEditorCommand(): string {
	const environmentEditor = process.env.VISUAL || process.env.EDITOR;
	if (environmentEditor) return environmentEditor;

	return process.platform === "win32"
		? DEFAULT_EDITORS.windows
		: DEFAULT_EDITORS.unix;
}

export const DEFAULT_TOOL_NAMES: readonly string[] = defaultToolNames();

// clamp

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, Math.floor(value)));
}

// scroll lines

function clampWheelScrollLines(lines: number): number {
	return clamp(lines, MIN_WHEEL_SCROLL_LINES, MAX_WHEEL_SCROLL_LINES);
}

// padding x

function clampEditorPaddingX(padding: number): number {
	return clamp(padding, MIN_EDITOR_PADDING_X, MAX_EDITOR_PADDING_X);
}

// autocomplete visible

// clamp setting

function clampSetting(
	value: unknown,
	fallback: number,
	clamp: (value: number) => number,
): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;

	return clamp(value);
}

function clampAutocompleteVisible(count: number): number {
	return clamp(count, MIN_AUTOCOMPLETE_VISIBLE, MAX_AUTOCOMPLETE_VISIBLE);
}

// mergeable object

function isMergeableObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// merge key

function isUnsafeMergeKey(key: string): boolean {
	return key === "__proto__" || key === "constructor" || key === "prototype";
}

// negative integer

function isNonNegativeInteger(value: unknown): value is number {
	return (
		typeof value === "number" && Number.isSafeInteger(value) && value >= 0
	);
}

// negative integer

function readNonNegativeInteger(value: unknown, fallback: number): number {
	return isNonNegativeInteger(value) ? value : fallback;
}

// negative integer

function readOptionalNonNegativeInteger(value: unknown): number | undefined {
	return isNonNegativeInteger(value) ? value : undefined;
}

// mark field

function markField(
	fields: Set<keyof Settings>,
	nestedFields: Map<keyof Settings, Set<string>>,
	field: keyof Settings,
	nestedKey?: string,
): void {
	fields.add(field);
	if (!nestedKey) return;

	const nested = nestedFields.get(field) ?? new Set<string>();
	nested.add(nestedKey);
	nestedFields.set(field, nested);
}

// nested fields

function mergeNestedFields(
	base: unknown,
	inMemory: unknown,
	nestedKeys: Set<string>,
): Record<string, unknown> {
	const merged = { ...(base as Record<string, unknown>) };
	const source = inMemory as Record<string, unknown>;

	for (const key of nestedKeys) {
		if (isUnsafeMergeKey(key)) continue;
		merged[key] = source[key];
	}

	return merged;
}

// READER ----------------------------------------------------------------------

function readTokenSetting(value: unknown, label: string): number | undefined {
	assertNonNegativeInteger(value, label);

	return typeof value === "number" ? value : undefined;
}

// negative integer

function assertNonNegativeInteger(value: unknown, label: string): void {
	if (value === undefined) return;
	if (isNonNegativeInteger(value)) return;

	throw new Error(`Invalid setting: ${label}`);
}

// READER ----------------------------------------------------------------------

function getErrorCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	if (!("code" in error)) return undefined;

	return String((error as { code?: unknown }).code);
}

// HELPERS ---------------------------------------------------------------------

function deepMergeObjects(
	base: Record<string, unknown>,
	overrides: Record<string, unknown>,
): Record<string, unknown> {
	const result = { ...base };

	for (const key of Object.keys(overrides)) {
		if (isUnsafeMergeKey(key)) continue;

		const overrideValue = overrides[key];
		if (overrideValue === undefined) continue;

		const baseValue = base[key];
		const canMerge =
			isMergeableObject(baseValue) && isMergeableObject(overrideValue);
		result[key] = canMerge
			? deepMergeObjects(
					baseValue as Record<string, unknown>,
					overrideValue as Record<string, unknown>,
				)
			: overrideValue;
	}

	return result;
}

// GUARDS ----------------------------------------------------------------------

function isToolModifier(entry: unknown): boolean {
	return (
		typeof entry === "string" &&
		(entry.startsWith("+") || entry.startsWith("-"))
	);
}

// default tools

function mergeDefaultTools(
	base: string[] | undefined,
	overrides: string[] | undefined,
): string[] | undefined {
	if (overrides === undefined) return base;
	if (!Array.isArray(base)) return overrides;
	if (!overrides.every(isToolModifier)) return overrides;

	return [...base, ...overrides];
}

// MATH ------------------------------------------------------------------------

function resolveDefaultTools(entries: string[]): string[] {
	const plain = entries.filter((entry) => !isToolModifier(entry));
	const tools =
		plain.length > 0 || entries.length === 0
			? plain
			: [...DEFAULT_TOOL_NAMES];

	for (const entry of entries) {
		if (!isToolModifier(entry)) continue;

		const name = entry.slice(1);
		const index = tools.indexOf(name);
		const isAdd = entry.startsWith("+");

		if (isAdd && index === -1 && name) {
			tools.push(name);
		} else if (!isAdd && index !== -1) {
			tools.splice(index, 1);
		}
	}

	return tools;
}

// merge settings

function deepMergeSettings(base: Settings, overrides: Settings): Settings {
	const merged = deepMergeObjects(
		base as Record<string, unknown>,
		overrides as Record<string, unknown>,
	) as Settings;
	const defaultTools = mergeDefaultTools(
		base.defaultTools,
		overrides.defaultTools,
	);
	return defaultTools === undefined ? merged : { ...merged, defaultTools };
}

// PARSE -----------------------------------------------------------------------

function parseTimeoutSetting(
	value: unknown,
	settingName: string,
): number | undefined {
	const timeoutMs = parseHttpIdleTimeoutMs(value);
	if (timeoutMs !== undefined) return timeoutMs;
	if (value !== undefined) throw new Error(`Invalid setting: ${settingName}`);

	return undefined;
}

// settings error

function toSettingsError(
	scope: SettingsScope,
	error: unknown,
	path?: string,
): SettingsError {
	return {
		scope,
		...(path ? { path } : {}),
		error: error instanceof Error ? error : new Error(String(error)),
	};
}

// API -------------------------------------------------------------------------

export class FileSettingsStorage implements SettingsStorage {
	private globalSettingsPath: string;
	private projectSettingsPath: string;

	constructor(cwd: string, agentDir: string) {
		const resolvedCwd = resolvePath(cwd);
		const resolvedAgentDir = resolvePath(agentDir);
		this.globalSettingsPath = join(resolvedAgentDir, "settings.json");
		this.projectSettingsPath = join(
			resolvedCwd,
			CONFIG_DIR_NAME,
			"settings.json",
		);
	}

	private acquireLockSyncWithRetry(path: string): () => void {
		let lastError: unknown;

		for (let attempt = 1; attempt <= LOCK_ATTEMPTS; attempt++) {
			try {
				return lockfile.lockSync(path, { realpath: false });
			} catch (error) {
				const code = getErrorCode(error);
				if (code !== "ELOCKED" || attempt === LOCK_ATTEMPTS) throw error;

				lastError = error;
				// retry
				sleepSync(LOCK_RETRY_DELAY_MS);
			}
		}

		throw (lastError as Error) ?? new Error("Settings lock failed");
	}

	withLock(
		scope: SettingsScope,
		fn: (current: string | undefined) => string | undefined,
	): void {
		const path =
			scope === "global"
				? this.globalSettingsPath
				: this.projectSettingsPath;

		if (existsSync(path)) {
			this.writeLocked(path, fn);
			return;
		}

		const next = fn(undefined);
		if (next === undefined) return;

		const dir = dirname(path);
		if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: DIR_MODE });

		this.writeLocked(path, fn, next);
	}

	private writeLocked(
		path: string,
		fn: (current: string | undefined) => string | undefined,
		first?: string,
	): void {
		const release = this.acquireLockSyncWithRetry(path);

		try {
			const current = existsSync(path)
				? readFileSync(path, "utf-8")
				: undefined;
			const next =
				current === undefined && first !== undefined ? first : fn(current);
			if (next !== undefined) writeFileAtomicSync(path, next);
		} finally {
			release();
		}
	}
}

// settings storage

export class InMemorySettingsStorage implements SettingsStorage {
	private global: string | undefined;
	private project: string | undefined;

	withLock(
		scope: SettingsScope,
		fn: (current: string | undefined) => string | undefined,
	): void {
		const current = scope === "global" ? this.global : this.project;
		const next = fn(current);
		if (next === undefined) return;

		if (scope === "global") {
			this.global = next;
		} else {
			this.project = next;
		}
	}
}

// STORE -----------------------------------------------------------------------

export class SettingsStore {
	private storage: SettingsStorage;
	private globalSettings: Settings;
	private projectSettings: Settings;
	private settings: Settings;
	private runtimeOverrides: Partial<Settings> = {};
	private modifiedFields = new Set<keyof Settings>();
	private modifiedNestedFields = new Map<keyof Settings, Set<string>>();
	private modifiedProjectFields = new Set<keyof Settings>();
	private modifiedProjectNestedFields = new Map<keyof Settings, Set<string>>();
	private globalSettingsLoadError: Error | null = null;
	private projectSettingsLoadError: Error | null = null;
	private writeQueue: Promise<void> = Promise.resolve();
	private errors: SettingsError[];
	private settingsPaths: SettingsPaths;

	private constructor(
		storage: SettingsStorage,
		initialGlobal: Settings,
		initialProject: Settings,
		globalLoadError: Error | null = null,
		projectLoadError: Error | null = null,
		initialErrors: SettingsError[] = [],
		settingsPaths: SettingsPaths = {},
	) {
		this.storage = storage;
		this.globalSettings = initialGlobal;
		this.projectSettings = initialProject;
		this.globalSettingsLoadError = globalLoadError;
		this.projectSettingsLoadError = projectLoadError;
		this.errors = [...initialErrors];
		this.settingsPaths = settingsPaths;
		this.settings = deepMergeSettings(
			this.globalSettings,
			this.projectSettings,
		);
	}

	static create(cwd: string, agentDir: string = getAgentDir()): SettingsStore {
		const resolvedCwd = resolvePath(cwd);
		const resolvedAgentDir = resolvePath(agentDir);
		const storage = new FileSettingsStorage(resolvedCwd, resolvedAgentDir);
		return SettingsStore.fromStorageWithPaths(storage, {
			global: join(resolvedAgentDir, "settings.json"),
			project: join(resolvedCwd, CONFIG_DIR_NAME, "settings.json"),
		});
	}

	static fromStorage(storage: SettingsStorage): SettingsStore {
		return SettingsStore.fromStorageWithPaths(storage);
	}

	private static fromStorageWithPaths(
		storage: SettingsStorage,
		settingsPaths: SettingsPaths = {},
	): SettingsStore {
		const globalLoad = SettingsStore.tryLoadFromStorage(storage, "global");
		const projectLoad = SettingsStore.tryLoadFromStorage(storage, "project");
		const initialErrors: SettingsError[] = [];
		if (globalLoad.error) {
			initialErrors.push(
				toSettingsError("global", globalLoad.error, settingsPaths.global),
			);
		}
		if (projectLoad.error) {
			initialErrors.push(
				toSettingsError(
					"project",
					projectLoad.error,
					settingsPaths.project,
				),
			);
		}

		return new SettingsStore(
			storage,
			globalLoad.settings,
			projectLoad.settings,
			globalLoad.error,
			projectLoad.error,
			initialErrors,
			settingsPaths,
		);
	}

	static inMemory(settings: Partial<Settings> = {}): SettingsStore {
		const storage = new InMemorySettingsStorage();
		const initialSettings = SettingsStore.migrateSettings(
			structuredClone(settings) as Record<string, unknown>,
		);
		storage.withLock("global", () =>
			JSON.stringify(initialSettings, null, 2),
		);
		return SettingsStore.fromStorage(storage);
	}

	private static loadFromStorage(
		storage: SettingsStorage,
		scope: SettingsScope,
	): Settings {
		let content: string | undefined;
		storage.withLock(scope, (current) => {
			content = current;
			return undefined;
		});

		if (!content) {
			return {};
		}
		const settings: unknown = JSON.parse(stripBom(content));
		if (!isMergeableObject(settings)) {
			throw new Error(`Invalid settings: ${scope}`);
		}
		return SettingsStore.migrateSettings(settings);
	}

	private static tryLoadFromStorage(
		storage: SettingsStorage,
		scope: SettingsScope,
	): { settings: Settings; error: Error | null } {
		try {
			return {
				settings: SettingsStore.loadFromStorage(storage, scope),
				error: null,
			};
		} catch (error) {
			return { settings: {}, error: error as Error };
		}
	}

	private static migrateSettings(settings: Record<string, unknown>): Settings {
		if ("queueMode" in settings && !("steeringMode" in settings)) {
			settings.steeringMode = settings.queueMode;
			delete settings.queueMode;
		}

		if (
			!("transport" in settings) &&
			typeof settings.websockets === "boolean"
		) {
			settings.transport = settings.websockets ? "websocket" : "sse";
			delete settings.websockets;
		}

		if ("skills" in settings && isMergeableObject(settings.skills)) {
			const skillsSettings = settings.skills as {
				enableSkillCommands?: boolean;
				customDirectories?: unknown;
			};
			if (
				skillsSettings.enableSkillCommands !== undefined &&
				settings.enableSkillCommands === undefined
			) {
				settings.enableSkillCommands = skillsSettings.enableSkillCommands;
			}
			if (
				Array.isArray(skillsSettings.customDirectories) &&
				skillsSettings.customDirectories.length > 0
			) {
				settings.skills = skillsSettings.customDirectories;
			} else {
				delete settings.skills;
			}
		}

		if ("retry" in settings && isMergeableObject(settings.retry)) {
			const retrySettings = settings.retry;
			const providerSettings =
				typeof retrySettings.provider === "object" &&
				retrySettings.provider !== null
					? (retrySettings.provider as Record<string, unknown>)
					: undefined;
			if (
				typeof retrySettings.maxDelayMs === "number" &&
				(providerSettings?.maxRetryDelayMs === undefined ||
					providerSettings?.maxRetryDelayMs === null)
			) {
				retrySettings.provider = {
					...(providerSettings ?? {}),
					maxRetryDelayMs: retrySettings.maxDelayMs,
				};
			}
			delete retrySettings.maxDelayMs;
		}

		return settings as Settings;
	}

	getSettings(): Settings {
		return structuredClone(this.settings);
	}

	getGlobalSettings(): Settings {
		return structuredClone(this.globalSettings);
	}

	getProjectSettings(): Settings {
		return structuredClone(this.projectSettings);
	}

	async reload(): Promise<void> {
		await this.writeQueue;
		const globalLoad = SettingsStore.tryLoadFromStorage(
			this.storage,
			"global",
		);
		if (!globalLoad.error) {
			this.globalSettings = globalLoad.settings;
			this.globalSettingsLoadError = null;
		} else {
			this.globalSettingsLoadError = globalLoad.error;
			this.recordError("global", globalLoad.error);
		}

		this.modifiedFields.clear();
		this.modifiedNestedFields.clear();
		this.modifiedProjectFields.clear();
		this.modifiedProjectNestedFields.clear();

		const projectLoad = SettingsStore.tryLoadFromStorage(
			this.storage,
			"project",
		);
		if (!projectLoad.error) {
			this.projectSettings = projectLoad.settings;
			this.projectSettingsLoadError = null;
		} else {
			this.projectSettings = {};
			this.projectSettingsLoadError = projectLoad.error;
			this.recordError("project", projectLoad.error);
		}

		this.settings = this.mergeScopedSettings();
	}

	applyOverrides(overrides: Partial<Settings>): void {
		this.runtimeOverrides = deepMergeSettings(
			this.runtimeOverrides,
			overrides,
		);
		this.settings = deepMergeSettings(this.settings, overrides);
	}

	async flush(): Promise<void> {
		await this.writeQueue;
	}

	drainErrors(): SettingsError[] {
		const drained = [...this.errors];
		this.errors = [];
		return drained;
	}

	getLastChangelogVersion(): string | undefined {
		return this.settings.lastChangelogVersion;
	}

	setLastChangelogVersion(version: string): void {
		this.setGlobal("lastChangelogVersion", version);
	}

	getSessionDir(): string | undefined {
		const sessionDir = this.settings.sessionDir;
		return sessionDir ? normalizePath(sessionDir) : sessionDir;
	}

	getDefaultProvider(): string | undefined {
		return this.settings.defaultProvider;
	}

	getDefaultModel(): string | undefined {
		return this.settings.defaultModel;
	}

	setDefaultProvider(provider: string): void {
		this.setGlobal("defaultProvider", provider);
	}

	setDefaultModel(modelId: string): void {
		this.setGlobal("defaultModel", modelId);
	}

	setDefaultModelAndProvider(provider: string, modelId: string): void {
		this.globalSettings.defaultProvider = provider;
		this.globalSettings.defaultModel = modelId;
		this.markModified("defaultProvider");
		this.markModified("defaultModel");
		this.save();
	}

	clearDefaultModelAndProvider(): void {
		delete this.globalSettings.defaultProvider;
		delete this.globalSettings.defaultModel;
		this.markModified("defaultProvider");
		this.markModified("defaultModel");
		this.save();
	}

	getSteeringMode(): "all" | "one-at-a-time" {
		return this.settings.steeringMode === "one-at-a-time"
			? "one-at-a-time"
			: "all";
	}

	setSteeringMode(mode: "all" | "one-at-a-time"): void {
		this.setGlobal("steeringMode", mode);
	}

	getFollowUpMode(): "all" | "one-at-a-time" {
		return this.settings.followUpMode === "all" ? "all" : "one-at-a-time";
	}

	setFollowUpMode(mode: "all" | "one-at-a-time"): void {
		this.setGlobal("followUpMode", mode);
	}

	getDefaultDeliveryMode(): "steer" | "followUp" {
		return this.settings.defaultDeliveryMode === "followUp"
			? "followUp"
			: "steer";
	}

	setDefaultDeliveryMode(mode: "steer" | "followUp"): void {
		this.setGlobal("defaultDeliveryMode", mode);
	}

	getThemeSetting(): string | undefined {
		const value = this.settings.theme;
		if (typeof value === "string") return value;
		return undefined;
	}

	getTheme(): string | undefined {
		const theme = this.getThemeSetting();
		return theme?.includes("/") ? undefined : theme;
	}

	setTheme(theme: string): void {
		this.setGlobal("theme", theme);
	}

	getDefaultThinkingLevel(): ThinkingLevel | undefined {
		return this.settings.defaultThinkingLevel;
	}

	setDefaultThinkingLevel(level: ThinkingLevel): void {
		this.setGlobal("defaultThinkingLevel", level);
	}

	getModelThinkingLevel(
		provider: string,
		modelId: string,
	): ThinkingLevel | undefined {
		return this.settings.modelThinkingLevels?.[`${provider}/${modelId}`];
	}

	getAllModelThinkingLevels(): Record<string, ThinkingLevel> {
		return { ...(this.settings.modelThinkingLevels ?? {}) };
	}

	setModelThinkingLevel(
		provider: string,
		modelId: string,
		level: ThinkingLevel,
	): void {
		this.globalSettings.modelThinkingLevels ??= {};
		this.globalSettings.modelThinkingLevels[`${provider}/${modelId}`] = level;
		this.markModified("modelThinkingLevels");
		this.save();
	}

	removeModelThinkingLevel(provider: string, modelId: string): void {
		if (!this.globalSettings.modelThinkingLevels) return;
		delete this.globalSettings.modelThinkingLevels[`${provider}/${modelId}`];
		if (Object.keys(this.globalSettings.modelThinkingLevels).length === 0) {
			delete this.globalSettings.modelThinkingLevels;
		}
		this.markModified("modelThinkingLevels");
		this.save();
	}

	getTransport(): TransportSetting {
		return this.settings.transport ?? "auto";
	}

	setTransport(transport: TransportSetting): void {
		this.setGlobal("transport", transport);
	}

	getCacheWarmingMode(): CacheWarmingMode {
		const mode = this.globalSettings.cacheWarming;
		return mode !== undefined && CACHE_WARMING_MODES.includes(mode)
			? mode
			: "off";
	}

	setCacheWarmingMode(mode: CacheWarmingMode): void {
		this.setGlobal("cacheWarming", mode);
	}

	getCacheTtlMs(): number {
		const seconds = this.settings.cacheTtlSeconds;
		if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
			return DEFAULT_ASSUMED_CACHE_TTL_SECONDS * MS_PER_SECOND;
		}

		return seconds * MS_PER_SECOND;
	}

	getCacheWarmSavingsRatio(): number {
		const ratio = this.settings.cacheWarmSavingsRatio;
		if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) {
			return DEFAULT_CACHE_WARM_SAVINGS_RATIO;
		}
		return ratio;
	}

	getCacheRetention(): CacheRetention | undefined {
		const retention = this.settings.cacheRetention;
		return retention !== undefined && CACHE_RETENTIONS.includes(retention)
			? retention
			: undefined;
	}

	setCacheRetention(retention: CacheRetention): void {
		this.setGlobal("cacheRetention", retention);
	}

	getCompactionEnabled(): boolean {
		return this.settings.compaction?.enabled ?? true;
	}

	setCompactionEnabled(enabled: boolean): void {
		this.setGlobalNested("compaction", "enabled", enabled);
	}

	getCompactionLimitTokens(): number | undefined {
		const compaction = this.settings.compaction;
		const value = compaction?.limitTokens ?? compaction?.triggerTokens;
		if (value === undefined) return undefined;
		if (!Number.isSafeInteger(value) || value <= 0) {
			throw new Error("Invalid setting: compaction.limitTokens");
		}
		return value;
	}

	setCompactionLimitTokens(tokens: number | undefined): void {
		if (
			tokens !== undefined &&
			(!Number.isSafeInteger(tokens) || tokens <= 0)
		) {
			throw new Error("Invalid setting: compaction.limitTokens");
		}
		this.globalSettings.compaction ??= {};
		delete this.globalSettings.compaction.triggerTokens;
		if (tokens === undefined) {
			delete this.globalSettings.compaction.limitTokens;
		} else {
			this.globalSettings.compaction.limitTokens = tokens;
		}
		this.markModified("compaction", "limitTokens");
		this.save();
	}

	getCompactionReserveTokens(
		model?: Pick<Model<string>, "provider" | "id">,
	): number {
		return this.getCompactionTokenSetting("reserveTokens", model);
	}

	getCompactionKeepRecentTokens(
		model?: Pick<Model<string>, "provider" | "id">,
	): number {
		return this.getCompactionTokenSetting("keepRecentTokens", model);
	}

	getCompactionSettings(model?: Pick<Model<string>, "provider" | "id">): {
		enabled: boolean;
		reserveTokens: number;
		keepRecentTokens: number;
		limitTokens?: number;
	} {
		const limitTokens = this.getCompactionLimitTokens();
		return {
			enabled: this.getCompactionEnabled(),
			reserveTokens: this.getCompactionReserveTokens(model),
			keepRecentTokens: this.getCompactionKeepRecentTokens(model),
			...(limitTokens !== undefined ? { limitTokens } : {}),
		};
	}

	getBranchSummarySettings(): { reserveTokens: number; skipPrompt: boolean } {
		return {
			reserveTokens: readNonNegativeInteger(
				this.settings.branchSummary?.reserveTokens,
				DEFAULT_COMPACTION_SETTINGS.reserveTokens,
			),
			skipPrompt: this.settings.branchSummary?.skipPrompt ?? false,
		};
	}

	getBranchSummarySkipPrompt(): boolean {
		return this.settings.branchSummary?.skipPrompt ?? false;
	}

	getRetryEnabled(): boolean {
		return this.settings.retry?.enabled ?? true;
	}

	setRetryEnabled(enabled: boolean): void {
		this.setGlobalNested("retry", "enabled", enabled);
	}

	getRetrySettings(): {
		enabled: boolean;
		maxRetries: number;
		baseDelayMs: number;
		maxAgentDelayMs: number;
	} {
		return {
			enabled: this.getRetryEnabled(),
			maxRetries: readNonNegativeInteger(
				this.settings.retry?.maxRetries,
				DEFAULT_MAX_RETRIES,
			),
			baseDelayMs: readNonNegativeInteger(
				this.settings.retry?.baseDelayMs,
				DEFAULT_RETRY_BASE_DELAY_MS,
			),
			maxAgentDelayMs: readNonNegativeInteger(
				this.settings.retry?.maxAgentDelayMs,
				DEFAULT_MAX_AGENT_RETRY_DELAY_MS,
			),
		};
	}

	getHttpIdleTimeoutMs(): number {
		return (
			parseTimeoutSetting(
				this.settings.httpIdleTimeoutMs,
				"httpIdleTimeoutMs",
			) ?? DEFAULT_HTTP_IDLE_TIMEOUT_MS
		);
	}

	setHttpIdleTimeoutMs(timeoutMs: number): void {
		if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
			throw new Error("Invalid setting: httpIdleTimeoutMs");
		}

		this.setGlobal("httpIdleTimeoutMs", Math.floor(timeoutMs));
	}

	getProviderRetrySettings(): {
		timeoutMs?: number;
		maxRetries?: number;
		maxRetryDelayMs: number;
	} {
		return {
			timeoutMs: readOptionalNonNegativeInteger(
				this.settings.retry?.provider?.timeoutMs,
			),
			maxRetries: readOptionalNonNegativeInteger(
				this.settings.retry?.provider?.maxRetries,
			),
			maxRetryDelayMs: readNonNegativeInteger(
				this.settings.retry?.provider?.maxRetryDelayMs,
				DEFAULT_MAX_AGENT_RETRY_DELAY_MS,
			),
		};
	}

	getWebSocketConnectTimeoutMs(): number | undefined {
		return parseTimeoutSetting(
			this.settings.websocketConnectTimeoutMs,
			"websocketConnectTimeoutMs",
		);
	}

	getHideThinkingBlock(): boolean {
		return this.settings.hideThinkingBlock ?? true;
	}

	getExternalEditorCommand(): string {
		const configuredEditor = this.settings.externalEditor;
		if (
			typeof configuredEditor === "string" &&
			configuredEditor.trim() !== ""
		) {
			return configuredEditor;
		}

		return getDefaultExternalEditorCommand();
	}

	setHideThinkingBlock(hide: boolean): void {
		this.setGlobal("hideThinkingBlock", hide);
	}

	getPromptSummaries(): boolean {
		return this.settings.promptSummaries ?? false;
	}

	setPromptSummaries(enabled: boolean): void {
		this.setGlobal("promptSummaries", enabled);
	}

	getNotifyOnTurnEnd(): boolean {
		return this.settings.notifyOnTurnEnd ?? true;
	}

	setNotifyOnTurnEnd(enabled: boolean): void {
		this.setGlobal("notifyOnTurnEnd", enabled);
	}

	getShellPath(): string | undefined {
		const shellPath = this.settings.shellPath;
		return shellPath ? normalizePath(shellPath) : shellPath;
	}

	setShellPath(path: string | undefined): void {
		this.setGlobal("shellPath", path);
	}

	getQuietStartup(): QuietStartup {
		const value = this.settings.quietStartup;
		return value === false || value === "header" ? value : true;
	}

	setQuietStartup(quiet: QuietStartup): void {
		this.setGlobal("quietStartup", quiet);
	}

	getShellCommandPrefix(): string | undefined {
		return this.settings.shellCommandPrefix;
	}

	setShellCommandPrefix(prefix: string | undefined): void {
		this.setGlobal("shellCommandPrefix", prefix);
	}

	getNpmCommand(): string[] | undefined {
		return this.settings.npmCommand
			? [...this.settings.npmCommand]
			: undefined;
	}

	setNpmCommand(command: string[] | undefined): void {
		this.setGlobal("npmCommand", command ? [...command] : undefined);
	}

	getCollapseChangelog(): boolean {
		return this.settings.collapseChangelog ?? true;
	}

	setCollapseChangelog(collapse: boolean): void {
		this.setGlobal("collapseChangelog", collapse);
	}

	getEnableInstallTelemetry(): boolean {
		return this.settings.enableInstallTelemetry ?? true;
	}

	setEnableInstallTelemetry(enabled: boolean): void {
		this.setGlobal("enableInstallTelemetry", enabled);
	}

	getOrCreateDeviceId(): string {
		if (this.globalSettings.deviceId) return this.globalSettings.deviceId;

		const deviceId = randomUUID();
		this.setGlobal("deviceId", deviceId);

		return deviceId;
	}

	getPackages(): PackageSource[] {
		return [...(this.settings.packages ?? [])];
	}

	setPackages(packages: PackageSource[]): void {
		this.setGlobal("packages", packages);
	}

	setProjectPackages(packages: PackageSource[]): void {
		this.updateProjectSettings("packages", (settings) => {
			settings.packages = packages;
		});
	}

	getExtensionPaths(): string[] {
		return [...(this.settings.extensions ?? [])];
	}

	setExtensionPaths(paths: string[]): void {
		this.setGlobal("extensions", paths);
	}

	setProjectExtensionPaths(paths: string[]): void {
		this.updateProjectSettings("extensions", (settings) => {
			settings.extensions = paths;
		});
	}

	getSkillPaths(): string[] {
		return [...(this.settings.skills ?? [])];
	}

	setSkillPaths(paths: string[]): void {
		this.setGlobal("skills", paths);
	}

	setProjectSkillPaths(paths: string[]): void {
		this.updateProjectSettings("skills", (settings) => {
			settings.skills = paths;
		});
	}

	getPromptTemplatePaths(): string[] {
		return [...(this.settings.prompts ?? [])];
	}

	setPromptTemplatePaths(paths: string[]): void {
		this.setGlobal("prompts", paths);
	}

	setProjectPromptTemplatePaths(paths: string[]): void {
		this.updateProjectSettings("prompts", (settings) => {
			settings.prompts = paths;
		});
	}

	getThemePaths(): string[] {
		return [...(this.settings.themes ?? [])];
	}

	setThemePaths(paths: string[]): void {
		this.setGlobal("themes", paths);
	}

	setProjectThemePaths(paths: string[]): void {
		this.updateProjectSettings("themes", (settings) => {
			settings.themes = paths;
		});
	}

	getEnableSkillCommands(): boolean {
		return this.settings.enableSkillCommands ?? true;
	}

	setEnableSkillCommands(enabled: boolean): void {
		this.setGlobal("enableSkillCommands", enabled);
	}

	getThinkingBudgets(): ThinkingBudgetsSettings | undefined {
		return this.settings.thinkingBudgets;
	}

	getTerminalCapabilityOverrides(): Partial<TerminalCapabilities> {
		const terminal = this.settings.terminal;
		const images = terminal?.images;
		const overrides: Partial<TerminalCapabilities> = {};

		if (images === "kitty" || images === "iterm2") {
			overrides.images = images;
		} else if (images === false) {
			overrides.images = null;
		}

		if (typeof terminal?.trueColor === "boolean")
			overrides.trueColor = terminal.trueColor;
		if (typeof terminal?.hyperlinks === "boolean")
			overrides.hyperlinks = terminal.hyperlinks;

		return overrides;
	}

	getShowImages(): boolean {
		return this.settings.terminal?.showImages ?? true;
	}

	setShowImages(show: boolean): void {
		this.setGlobalNested("terminal", "showImages", show);
	}

	getImageWidthCells(): number {
		const width = this.settings.terminal?.imageWidthCells;
		if (typeof width !== "number" || !Number.isFinite(width)) {
			return DEFAULT_IMAGE_WIDTH_CELLS;
		}

		return Math.max(MIN_IMAGE_WIDTH_CELLS, Math.floor(width));
	}

	setImageWidthCells(width: number): void {
		this.setGlobalNested(
			"terminal",
			"imageWidthCells",
			Math.max(MIN_IMAGE_WIDTH_CELLS, Math.floor(width)),
		);
	}

	getClearOnShrink(): boolean {
		if (this.settings.terminal?.clearOnShrink !== undefined) {
			return this.settings.terminal.clearOnShrink;
		}
		return process.env[BRAND.env.clearOnShrink] === "1";
	}

	setClearOnShrink(enabled: boolean): void {
		this.setGlobalNested("terminal", "clearOnShrink", enabled);
	}

	getShowTerminalProgress(): boolean {
		return this.settings.terminal?.showTerminalProgress ?? false;
	}

	setShowTerminalProgress(enabled: boolean): void {
		this.setGlobalNested("terminal", "showTerminalProgress", enabled);
	}

	getTuiMode(): TuiMode {
		return this.settings.tuiMode === "regular" ? "regular" : "fullscreen";
	}

	setTuiMode(mode: TuiMode): void {
		this.setGlobal("tuiMode", mode);
	}

	getFullscreenExitOutput(): FullscreenExitOutput {
		return this.settings.fullscreenExitOutput === "resume-hint"
			? "resume-hint"
			: "transcript";
	}

	setFullscreenExitOutput(output: FullscreenExitOutput): void {
		this.setGlobal("fullscreenExitOutput", output);
	}

	getFullscreenScrollbar(): ScrollViewScrollbar {
		const mode = this.settings.fullscreenScrollbar;
		return mode === "always" || mode === "hidden" ? mode : "auto";
	}

	setFullscreenScrollbar(mode: ScrollViewScrollbar): void {
		this.setGlobal("fullscreenScrollbar", mode);
	}

	getFullscreenCopyOnSelect(): boolean {
		return this.settings.fullscreenCopyOnSelect ?? true;
	}

	setFullscreenCopyOnSelect(enabled: boolean): void {
		this.setGlobal("fullscreenCopyOnSelect", enabled);
	}

	getFullscreenWheelScrollLines(): WheelScrollLines {
		const lines = this.settings.fullscreenWheelScrollLines;
		return typeof lines === "number" && Number.isFinite(lines)
			? clampWheelScrollLines(lines)
			: "auto";
	}

	setFullscreenWheelScrollLines(lines: WheelScrollLines): void {
		this.setGlobal(
			"fullscreenWheelScrollLines",
			lines === "auto" ? lines : clampWheelScrollLines(lines),
		);
	}

	getImageAutoResize(): boolean {
		return this.settings.images?.autoResize ?? true;
	}

	setImageAutoResize(enabled: boolean): void {
		this.setGlobalNested("images", "autoResize", enabled);
	}

	getBlockImages(): boolean {
		return this.settings.images?.blockImages ?? false;
	}

	setBlockImages(blocked: boolean): void {
		this.setGlobalNested("images", "blockImages", blocked);
	}

	getEnabledModels(): string[] | undefined {
		return this.settings.enabledModels;
	}

	getDefaultTools(): string[] | undefined {
		const tools = this.settings.defaultTools;
		if (tools === undefined) return undefined;
		return resolveDefaultTools(
			Array.isArray(tools)
				? tools.filter((tool) => typeof tool === "string")
				: [],
		);
	}

	setEnabledModels(patterns: string[] | undefined): void {
		this.setGlobal("enabledModels", patterns);
	}

	getDoubleEscapeAction(): "fork" | "none" {
		return this.settings.doubleEscapeAction === "fork" ? "fork" : "none";
	}

	setDoubleEscapeAction(action: "fork" | "none"): void {
		this.setGlobal("doubleEscapeAction", action);
	}

	getShowHardwareCursor(): boolean {
		return (
			this.settings.showHardwareCursor ??
			process.env[BRAND.env.hardwareCursor] === "1"
		);
	}

	setShowHardwareCursor(enabled: boolean): void {
		this.setGlobal("showHardwareCursor", enabled);
	}

	getEditorPaddingX(): number {
		return clampSetting(
			this.settings.editorPaddingX,
			MIN_EDITOR_PADDING_X,
			clampEditorPaddingX,
		);
	}

	setEditorPaddingX(padding: number): void {
		this.setGlobal("editorPaddingX", clampEditorPaddingX(padding));
	}

	getOutputPad(): 0 | 1 {
		return this.settings.outputPad === 0 ? 0 : 1;
	}

	setOutputPad(padding: 0 | 1): void {
		this.setGlobal("outputPad", padding);
	}

	getAutocompleteMaxVisible(): number {
		return clampSetting(
			this.settings.autocompleteMaxVisible,
			DEFAULT_AUTOCOMPLETE_VISIBLE,
			clampAutocompleteVisible,
		);
	}

	setAutocompleteMaxVisible(maxVisible: number): void {
		this.setGlobal(
			"autocompleteMaxVisible",
			clampAutocompleteVisible(maxVisible),
		);
	}

	getCodeBlockIndent(): string {
		return (
			this.settings.markdown?.codeBlockIndent ?? DEFAULT_CODE_BLOCK_INDENT
		);
	}

	getMermaidRenderingMode(): MermaidRenderingMode {
		const mode = this.settings.markdown?.mermaid;
		return mode === "off" || mode === "final" ? mode : "streaming";
	}

	setMermaidRenderingMode(mode: MermaidRenderingMode): void {
		this.setGlobalNested("markdown", "mermaid", mode);
	}

	getWarnings(): WarningSettings {
		return { ...(this.settings.warnings ?? {}) };
	}

	setWarnings(warnings: WarningSettings): void {
		this.setGlobal("warnings", { ...warnings });
	}

	private getCompactionTokenSetting(
		field: keyof CompactionModelOverride,
		model?: Pick<Model<string>, "provider" | "id">,
	): number {
		const compaction = this.settings.compaction;
		const ordinary = readTokenSetting(
			compaction?.[field],
			`compaction.${field}`,
		);

		const modelKey = model ? `${model.provider}/${model.id}` : undefined;
		const entry =
			modelKey !== undefined
				? compaction?.modelOverrides?.[modelKey]
				: undefined;
		if (entry !== undefined && !isMergeableObject(entry)) {
			throw new Error(`Invalid setting: ${modelKey}`);
		}

		const override = readTokenSetting(
			entry?.[field],
			`compaction.modelOverrides["${modelKey}"].${field}`,
		);

		return override ?? ordinary ?? DEFAULT_COMPACTION_TOKEN_SETTINGS[field];
	}

	private mergeScopedSettings(): Settings {
		const merged = deepMergeSettings(
			this.globalSettings,
			this.projectSettings,
		);
		return deepMergeSettings(merged, this.runtimeOverrides);
	}

	private setGlobal<K extends keyof Settings>(
		field: K,
		value: Settings[K],
	): void {
		this.globalSettings[field] = value;
		this.markModified(field);
		this.save();
	}

	private setGlobalNested(
		field: keyof Settings,
		key: string,
		value: unknown,
	): void {
		const settings = this.globalSettings as Record<string, unknown>;
		const nested = (settings[field] ?? {}) as Record<string, unknown>;
		nested[key] = value;
		settings[field] = nested;
		this.markModified(field, key);
		this.save();
	}

	private markModified(field: keyof Settings, nestedKey?: string): void {
		markField(
			this.modifiedFields,
			this.modifiedNestedFields,
			field,
			nestedKey,
		);
	}

	private markProjectModified(
		field: keyof Settings,
		nestedKey?: string,
	): void {
		markField(
			this.modifiedProjectFields,
			this.modifiedProjectNestedFields,
			field,
			nestedKey,
		);
	}

	private recordError(scope: SettingsScope, error: unknown): void {
		this.errors.push(
			toSettingsError(scope, error, this.settingsPaths[scope]),
		);
	}

	private clearModifiedScope(scope: SettingsScope): void {
		if (scope === "global") {
			this.modifiedFields.clear();
			this.modifiedNestedFields.clear();
			return;
		}

		this.modifiedProjectFields.clear();
		this.modifiedProjectNestedFields.clear();
	}

	private enqueueWrite(scope: SettingsScope, task: () => void): void {
		this.writeQueue = this.writeQueue
			.then(() => {
				task();
				this.clearModifiedScope(scope);
			})
			.catch((error) => {
				// record error
				this.recordError(scope, error);
			});
	}

	private cloneModifiedNestedFields(
		source: Map<keyof Settings, Set<string>>,
	): Map<keyof Settings, Set<string>> {
		const snapshot = new Map<keyof Settings, Set<string>>();
		for (const [key, value] of source.entries()) {
			snapshot.set(key, new Set(value));
		}
		return snapshot;
	}

	private persistScopedSettings(
		scope: SettingsScope,
		snapshotSettings: Settings,
		modifiedFields: Set<keyof Settings>,
		modifiedNestedFields: Map<keyof Settings, Set<string>>,
	): void {
		this.storage.withLock(scope, (current) => {
			const currentFileSettings = current
				? SettingsStore.migrateSettings(
						JSON.parse(stripBom(current)) as Record<string, unknown>,
					)
				: {};
			const mergedSettings: Settings = { ...currentFileSettings };
			const target = mergedSettings as Record<string, unknown>;

			for (const field of modifiedFields) {
				const value = snapshotSettings[field];
				const nestedKeys = modifiedNestedFields.get(field);

				if (nestedKeys && typeof value === "object" && value !== null) {
					target[field] = mergeNestedFields(
						currentFileSettings[field],
						value,
						nestedKeys,
					);
					continue;
				}

				target[field] = value;
			}

			return JSON.stringify(mergedSettings, null, 2);
		});
	}

	private save(): void {
		this.settings = this.mergeScopedSettings();

		if (this.globalSettingsLoadError) {
			// read only
			return;
		}

		const snapshotGlobalSettings = structuredClone(this.globalSettings);
		const modifiedFields = new Set(this.modifiedFields);
		const modifiedNestedFields = this.cloneModifiedNestedFields(
			this.modifiedNestedFields,
		);

		this.enqueueWrite("global", () => {
			this.persistScopedSettings(
				"global",
				snapshotGlobalSettings,
				modifiedFields,
				modifiedNestedFields,
			);
		});
	}

	private saveProjectSettings(settings: Settings): void {
		this.projectSettings = structuredClone(settings);
		this.settings = this.mergeScopedSettings();

		if (this.projectSettingsLoadError) {
			// read only
			return;
		}

		const snapshotProjectSettings = structuredClone(this.projectSettings);
		const modifiedFields = new Set(this.modifiedProjectFields);
		const modifiedNestedFields = this.cloneModifiedNestedFields(
			this.modifiedProjectNestedFields,
		);
		this.enqueueWrite("project", () => {
			this.persistScopedSettings(
				"project",
				snapshotProjectSettings,
				modifiedFields,
				modifiedNestedFields,
			);
		});
	}

	private updateProjectSettings(
		field: keyof Settings,
		update: (settings: Settings) => void,
	): void {
		const projectSettings = structuredClone(this.projectSettings);
		update(projectSettings);
		this.markProjectModified(field);
		this.saveProjectSettings(projectSettings);
	}
}
