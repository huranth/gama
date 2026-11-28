// BUG REPORT ------------------------------------------------------------------

import * as os from "node:os";
import type {
	AgentMessage,
	StreamFn,
	ThinkingLevel,
} from "@huranth/gama-agent-core";
import {
	contentText,
	normalizeContext,
	type RetryPolicy,
	uuidv7,
} from "@huranth/gama-ai";
import type {
	Api,
	Model,
	Provider,
	SimpleStreamOptions,
} from "@huranth/gama-ai/compat";
import { BRAND, VERSION } from "../config.ts";
import { getGamaUserAgent } from "../utils/gama-user-agent.ts";
import { writeZipArchive } from "../utils/zip.ts";
import {
	completeSummarization,
	estimateTokens,
	getSummarizationFailure,
} from "./comp/compact.ts";
import { serializeConversation } from "./comp/utils.ts";
import type { CrashRecord } from "./crash-log.ts";
import { DEFAULT_CONTEXT_WINDOW } from "./custom-provider.ts";
import type { Extension } from "./ext/types.ts";
import type { ModelHub } from "./model-run.ts";
import { convertToLlm } from "./msg.ts";
import type { ReadonlySessionManager } from "./sessions.ts";
import type { Settings } from "./settings.ts";

// TYPES -----------------------------------------------------------------------

interface CollectBugReportMetadataOptions {
	id?: string;
	hint?: string;
	sessionId: string;
	cwd: string;
	includeSession: boolean;
	includeSummary: boolean;
	messageCount: number;
	model?: Model<Api>;
	modelRuntime: ModelHub;
	thinkingLevel: ThinkingLevel;
	extensions: readonly Extension[];
	extensionErrors: ReadonlyArray<{ path: string; error: string }>;
	globalSettings: Settings;
	projectSettings: Settings;
}

// report metadata

export type BugReportMetadata = ReturnType<typeof collectBugReportMetadata>;

// report diagnostics

export type BugReportDiagnostics = ReturnType<
	typeof collectBugReportDiagnostics
>;

// BUNDLE ----------------------------------------------------------------------

export interface BugReportBundle {
	metadata: BugReportMetadata;
	diagnostics: BugReportDiagnostics;
	sessionJsonl?: string;
	summary?: string;
}

// TYPES -----------------------------------------------------------------------

export interface BugReportSessionEntryData {
	id: string;
	createdAt: string;
	hint: string | null;
	sessionIncluded: boolean;
	summaryIncluded: boolean;
	delivery: "zip";
	path?: string;
}

// report file

interface BugReportFile {
	name: string;
	contentType: string;
	data: string;
}

// summary options

interface GenerateBugReportSummaryOptions {
	messages: readonly AgentMessage[];
	hint?: string;
	model: Model<Api>;
	apiKey?: string;
	headers?: Record<string, string>;
	env?: Record<string, string>;
	signal: AbortSignal;
	thinkingLevel?: ThinkingLevel;
	streamFn?: StreamFn;
	retry?: RetryPolicy;
	sessionId?: string;
}

// CONSTANTS -------------------------------------------------------------------

export const BUG_REPORT_CUSTOM_ENTRY_TYPE = "gama.bug-report";

const BUG_REPORT_SCHEMA_VERSION = 1;

const REDACTED = "<redacted>";

const SUMMARY_BUDGET_RATIO = 0.6;

const MAX_SUMMARY_TOKENS = 4096;

const SENSITIVE_KEY =
	/(?:^|[-_])(api[-_]?key|secret|token|password|passwd|credential|authorization|cookie)(?:$|[-_])/i;

const BUG_SUMMARY_SYSTEM_PROMPT =
	`You're helping someone file a bug report about ${BRAND.appName}, the ` +
	`coding ` +
	`agent they're using.
You'll see the conversation.
Write what the ${BRAND.appName} devs need: what the user was doing, what broke.

Don't continue the chat or answer anything in it. Just the report`;

const BUG_SUMMARY_INSTRUCTIONS =
	`Write the bug report in Markdown. Cover these points:

## What the user was doing
One short paragraph.

## What went wrong
Concrete description of the failure: wrong output, errors, hangs, tool ` +
	`failures, unexpected behavior.
Quote error messages and tool output verbatim where they exist.

## Steps to reproduce
Numbered list, as specific as the transcript allows.

## Relevant details
Tool calls involved, files touched, model behavior, anything else that ` +
	`helps a developer reproduce or locate the problem.

Don't include file contents, secrets, or credentials from the ` +
	`transcript; refer to files by path only.
Keep it factual and short`;

// sensitive key

function isSensitiveKey(key: string): boolean {
	return SENSITIVE_KEY.test(key.replace(/([a-z0-9])([A-Z])/g, "$1_$2"));
}

// redact settings

function redactSettings(settings: Settings): Settings {
	const { deviceId: _deviceId, ...rest } = settings;
	return redactJsonValue(rest) as Settings;
}

// describe extension

function describeExtension(extension: Extension) {
	return {
		path: extension.path,
		source: redactUrl(extension.sourceInfo.source),
		scope: extension.sourceInfo.scope,
		origin: extension.sourceInfo.origin,
		hidden: extension.hidden === true,
	};
}

// report archive

export function writeBugReportArchive(
	bundle: BugReportBundle,
	filePath: string,
): Promise<void> {
	return writeZipArchive(filePath, bugReportFiles(bundle));
}

// file name

export function bugReportArchiveFileName(id: string): string {
	return `${BRAND.slug}-bug-report-${id}.zip`;
}

// describe model

function describeModel(model: Model<Api>) {
	return {
		provider: model.provider,
		id: model.id,
		name: model.name,
		api: model.api,
		baseUrl: redactUrl(model.baseUrl),
		reasoning: model.reasoning,
		input: model.input,
		contextWindow: model.contextWindow,
		maxTokens: model.maxTokens,
		samplingParams: model.samplingParams
			? redactJsonValue(model.samplingParams)
			: null,
		compat: model.compat ? redactJsonValue(model.compat) : null,
		thinkingLevelMap: model.thinkingLevelMap ?? null,
		headerNames: Object.keys(model.headers ?? {}).sort(),
	};
}

// COLLECTION ------------------------------------------------------------------

export function collectBugReportMetadata(
	options: CollectBugReportMetadataOptions,
) {
	const hint = options.hint?.trim() || null;
	const provider = options.model
		? options.modelRuntime.getProvider(options.model.provider)
		: undefined;

	return {
		schemaVersion: BUG_REPORT_SCHEMA_VERSION,
		id: options.id ?? uuidv7(),
		createdAt: new Date().toISOString(),
		hint,
		environment: collectEnvironment(),
		session: {
			id: options.sessionId,
			included: options.includeSession,
			summaryIncluded: options.includeSummary,
			messageCount: options.messageCount,
			...(options.includeSession ? { cwd: options.cwd } : {}),
		},
		model: options.model ? describeModel(options.model) : null,
		provider: provider
			? describeProvider(options.modelRuntime, provider)
			: null,
		thinkingLevel: options.thinkingLevel,
		extensions: options.extensions.map(describeExtension),
		extensionErrors: options.extensionErrors.map(({ path, error }) => ({
			path,
			error,
		})),
		settings: {
			global: redactSettings(options.globalSettings),
			project: redactSettings(options.projectSettings),
		},
	};
}

// describe provider

function describeProvider(modelRuntime: ModelHub, provider: Provider) {
	const authTypes: Array<"api_key"> = [];

	if (provider.auth.apiKey) {
		authTypes.push("api_key");
	}

	return {
		id: provider.id,
		name: provider.name,
		baseUrl: provider.baseUrl ? redactUrl(provider.baseUrl) : null,
		headerNames: Object.keys(provider.headers ?? {}).sort(),
		authTypes,
		authStatus: modelRuntime.getProviderAuthStatus(provider.id),
		registeredByExtension: modelRuntime
			.getRegisteredProviderIds()
			.includes(provider.id),
	};
}

// collect environment

function collectEnvironment() {
	const env = (name: string): string | null => process.env[name] || null;

	return {
		version: VERSION,
		userAgent: getGamaUserAgent(VERSION),
		runtime: process.versions.bun
			? `bun/${process.versions.bun}`
			: `node/${process.version}`,
		platform: process.platform,
		arch: process.arch,
		osRelease: os.release(),
		osVersion: os.version(),
		shell: process.env.SHELL?.split(/[\\/]/).pop() || null,
		terminal: {
			term: env("TERM"),
			program: env("TERM_PROGRAM"),
			programVersion: env("TERM_PROGRAM_VERSION"),
			colorterm: env("COLORTERM"),
			tmux: Boolean(process.env.TMUX),
			ssh: Boolean(
				process.env.SSH_CONNECTION ||
					process.env.SSH_CLIENT ||
					process.env.SSH_TTY,
			),
			ci: Boolean(process.env.CI),
		},
		gamaEnvironmentVariables: Object.keys(process.env)
			.filter((name) => name.startsWith(`${BRAND.env.prefix}_`))
			.sort(),
	};
}

// report files

function bugReportFiles(bundle: BugReportBundle): BugReportFile[] {
	const files: BugReportFile[] = [
		{
			name: "report.json",
			contentType: "application/json",
			data: `${JSON.stringify(bundle.metadata, null, 2)}\n`,
		},
		{
			name: "diagnostics.json",
			contentType: "application/json",
			data: `${JSON.stringify(bundle.diagnostics, null, 2)}\n`,
		},
	];
	if (bundle.sessionJsonl !== undefined) {
		files.push({
			name: "session.jsonl",
			contentType: "application/x-ndjson",
			data: bundle.sessionJsonl,
		});
	}
	if (bundle.summary !== undefined) {
		files.push({
			name: "summary.md",
			contentType: "text/markdown",
			data: bundle.summary.endsWith("\n")
				? bundle.summary
				: `${bundle.summary}\n`,
		});
	}
	return files;
}

// select messages

function selectMessages(
	messages: readonly AgentMessage[],
	tokenBudget: number,
): AgentMessage[] {
	const selected: AgentMessage[] = [];
	let tokens = 0;
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		const next = estimateTokens(message);
		if (selected.length > 0 && tokens + next > tokenBudget) break;
		selected.push(message);
		tokens += next;
	}
	return selected.reverse();
}

// json value

export function redactJsonValue(value: unknown): unknown {
	if (value === undefined) return undefined;

	return JSON.parse(
		JSON.stringify(value, (key, child: unknown) => {
			if (child !== null && child !== undefined && isSensitiveKey(key))
				return REDACTED;
			return typeof child === "string" ? redactUrl(child) : child;
		}),
	);
}

// redact url

export function redactUrl(value: string): string {
	const nested = /^([a-z][a-z0-9+.-]*:)([a-z][a-z0-9+.-]*:\/\/.*)$/i.exec(
		value,
	);
	if (nested) return `${nested[1]}${redactUrl(nested[2])}`;

	try {
		const url = new URL(value);
		let changed = false;

		if (url.username || url.password) {
			url.username = "";
			url.password = "";
			changed = true;
		}

		for (const key of url.searchParams.keys()) {
			if (isSensitiveKey(key)) {
				url.searchParams.set(key, REDACTED);
				changed = true;
			}
		}
		return changed ? url.toString() : value;
	} catch {
		// bad url
		return value;
	}
}

// OUTPUT ----------------------------------------------------------------------

export async function generateBugReportSummary(
	options: GenerateBugReportSummaryOptions,
): Promise<string> {
	const { model } = options;
	const contextWindow =
		model.contextWindow > 0 ? model.contextWindow : DEFAULT_CONTEXT_WINDOW;
	const budget = Math.floor(contextWindow * SUMMARY_BUDGET_RATIO);
	const messages = selectMessages(options.messages, budget);
	const hint = options.hint?.trim();
	const prompt = [
		messages.length < options.messages.length
			? `Note: only the last ${messages.length} of ` +
				`${options.messages.length} messages are shown`
			: undefined,
		`<conversation>\n${serializeConversation(convertToLlm(messages))}\n</conversation>`,
		hint ? `<user-report>\n${hint}\n</user-report>` : undefined,
		BUG_SUMMARY_INSTRUCTIONS,
	]
		.filter((part) => part !== undefined)
		.join("\n\n");
	const requestOptions: SimpleStreamOptions = {
		maxTokens: Math.min(
			MAX_SUMMARY_TOKENS,
			model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY,
		),
		signal: options.signal,
		apiKey: options.apiKey,
		headers: options.headers,
		env: options.env,
		sessionId: options.sessionId,
		...(model.reasoning &&
		options.thinkingLevel &&
		options.thinkingLevel !== "off"
			? { reasoning: options.thinkingLevel }
			: {}),
	};
	const response = await completeSummarization(
		model,
		normalizeContext({
			systemPrompt: BUG_SUMMARY_SYSTEM_PROMPT,
			messages: [
				{
					role: "user",
					content: [{ type: "text", text: prompt }],
					timestamp: Date.now(),
				},
			],
		}),
		requestOptions,
		options.streamFn,
		options.retry,
	);
	if (response.stopReason === "aborted") throw new Error("Summary cancelled");
	const failure = getSummarizationFailure(response, "Bug report summary");
	if (failure) throw new Error(failure);
	if (response.content.some((block) => block.type === "toolCall")) {
		throw new Error("Summary used tool");
	}
	const text = contentText(response.content).trim();
	if (!text) throw new Error("Summary empty");
	return text;
}

// report diagnostics

export function collectBugReportDiagnostics(
	sessionManager: ReadonlySessionManager,
	crashes: readonly CrashRecord[] = [],
) {
	const entries = sessionManager.getEntries();
	const assistant: unknown[] = [];
	let assistantMessageCount = 0;

	for (const entry of entries) {
		if (entry.type !== "message" || entry.message.role !== "assistant")
			continue;

		assistantMessageCount++;
		const message = entry.message;
		const diagnostics = message.diagnostics ?? [];
		if (
			diagnostics.length === 0 &&
			message.stopReason !== "error" &&
			message.stopReason !== "aborted" &&
			!message.errorMessage
		) {
			continue;
		}
		assistant.push({
			entryId: entry.id,
			timestamp: entry.timestamp,
			provider: message.provider,
			model: message.model,
			api: message.api,
			stopReason: message.stopReason,
			...(message.rawStopReason === undefined
				? {}
				: { rawStopReason: message.rawStopReason }),
			...(message.errorMessage === undefined
				? {}
				: { errorMessage: message.errorMessage }),
			diagnostics,
		});
	}
	return {
		schemaVersion: BUG_REPORT_SCHEMA_VERSION,
		sessionId: sessionManager.getSessionId(),
		entryCount: entries.length,
		assistantMessageCount,
		assistant,
		crashes: crashes.map(({ notified: _notified, ...record }) => record),
	};
}
