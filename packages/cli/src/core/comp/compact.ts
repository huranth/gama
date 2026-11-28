// COMPACT ---------------------------------------------------------------------

import type {
	AgentMessage,
	StreamFn,
	ThinkingLevel,
} from "@huranth/gama-agent-core";
import {
	contentText,
	getCurrentSystemMessage,
	getSystemMessageText,
	normalizeContext,
	type RetryCallbacks,
	type RetryPolicy,
	retryAssistantCall,
	uuidv7,
} from "@huranth/gama-ai";
import type {
	Api,
	AssistantMessage,
	Model,
	SimpleStreamOptions,
	TranscriptContext,
	Usage,
} from "@huranth/gama-ai/compat";
import { completeSimple, isContextOverflow } from "@huranth/gama-ai/compat";
import { calculateContextTokens } from "@huranth/gama-ai/utils/estimate";
import { convertToLlm } from "../msg.ts";
import {
	buildSessionProjection,
	type CompactionEntry,
	type ProjectedSessionEntry,
	type SessionEntry,
	type SessionProjection,
	sessionEntryToContextMessages,
} from "../sessions.ts";
import { combineUsage } from "../usage.ts";
import { buildCompactionMemory } from "./memory.ts";
import {
	estimateMessagesTokens,
	estimateTokens,
	type TokenProfile,
	tokenProfileOf,
} from "./tokens.ts";
import {
	computeFileLists,
	createFileOps,
	extractFileOpsFromMessage,
	type FileOperations,
	SUMMARIZATION_SYSTEM_PROMPT,
	serializeConversation,
} from "./utils.ts";

export {
	estimateTokens,
	type TokenEstimateHints,
	type TokenModel,
	type TokenProfile,
} from "./tokens.ts";

// CONSTANTS -------------------------------------------------------------------

const MIN_SUMMARY_TOKENS = 1024;

const MAX_SUMMARY_TOKENS = 2000;

const DEFAULT_RESERVE_TOKENS = 16_384;

const DEFAULT_KEEP_RECENT_TOKENS = 20_000;

const SUMMARY_BUDGET_RATIO = 0.8;

const TURN_PREFIX_BUDGET_RATIO = 0.5;

const AUTO_COMPACT_TRIGGER_RATIO = 0.8;

const MAX_SUMMARY_RESERVE_RATIO = 0.9;

const MAX_MEMORY_CHARS = 6000;

const MIN_MEMORY_CHARS = 1200;

const MEMORY_RESERVE_RATIO = 0.75;

// TYPES -----------------------------------------------------------------------

export interface CompactionDetails {
	readFiles: string[];
	modifiedFiles: string[];
}

// compaction result

export interface CompactionResult<T = unknown> {
	summary: string;
	firstKeptEntryId: string;
	tokensBefore: number;
	estimatedTokensAfter?: number;
	usage?: Usage;
	details?: T;
}

// overflow error

export class SummarizationContextOverflowError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SummarizationContextOverflowError";
	}
}

// compaction settings

export interface CompactionSettings {
	enabled: boolean;
	reserveTokens: number;
	keepRecentTokens: number;
	limitTokens?: number;
}

// usage estimate

export interface ContextUsageEstimate {
	tokens: number;
	usageTokens: number;
	trailingTokens: number;
	lastUsageIndex: number | null;
}

// point result

export interface CutPointResult {
	firstKeptEntryIndex: number;
	turnStartIndex: number;
	isSplitTurn: boolean;
}

// summarization lineage

export interface SummarizationLineage {
	messages: AgentMessage[];
	tools?: Parameters<typeof normalizeContext>[0]["tools"];
}

// compaction preparation

export interface CompactionPreparation {
	firstKeptEntryId: string;
	messagesToSummarize: AgentMessage[];
	turnPrefixMessages: AgentMessage[];
	isSplitTurn: boolean;
	tokensBefore: number;
	previousSummary?: string;
	fileOps: FileOperations;
	settings: CompactionSettings;
}

// HELPERS ---------------------------------------------------------------------

function extractFileOperations(
	messages: AgentMessage[],
	entries: SessionEntry[],
	prevCompactionIndex: number,
): FileOperations {
	const fileOps = createFileOps();

	if (prevCompactionIndex >= 0) {
		const prevCompaction = entries[prevCompactionIndex] as CompactionEntry;
		if (!prevCompaction.fromHook && prevCompaction.details) {
			const details = prevCompaction.details as CompactionDetails;
			if (Array.isArray(details.modifiedFiles)) {
				for (const f of details.modifiedFiles) {
					fileOps.edited.add(f);
				}
			}
		}
	}

	for (const msg of messages) {
		extractFileOpsFromMessage(msg, fileOps);
	}

	return fileOps;
}

// for compaction

function getMessagesFromProjectedEntryForCompaction(
	entry: ProjectedSessionEntry,
): AgentMessage[] {
	if (entry.sourceEntry.type === "compaction") return [];
	return entry.messages.filter((message) => message.role !== "system");
}

export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
	enabled: true,
	reserveTokens: DEFAULT_RESERVE_TOKENS,
	keepRecentTokens: DEFAULT_KEEP_RECENT_TOKENS,
};

// memory budget

function memoryBudget(reserveTokens: number): number {
	const scaled = Math.floor(reserveTokens * MEMORY_RESERVE_RATIO);
	return Math.min(MAX_MEMORY_CHARS, Math.max(MIN_MEMORY_CHARS, scaled));
}

// context tokens

export { calculateContextTokens };

// assistant usage

function getAssistantUsage(msg: AgentMessage): Usage | undefined {
	if (msg.role === "assistant" && "usage" in msg) {
		const assistantMsg = msg as AssistantMessage;
		if (
			assistantMsg.stopReason !== "aborted" &&
			assistantMsg.stopReason !== "error" &&
			assistantMsg.usage &&
			calculateContextTokens(assistantMsg.usage) > 0
		) {
			return assistantMsg.usage;
		}
	}
	return undefined;
}

// assistant usage

export function getLastAssistantUsage(
	entries: SessionEntry[],
): Usage | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type === "message") {
			const usage = getAssistantUsage(entry.message);
			if (usage) return usage;
		}
	}
	return undefined;
}

// usage info

function getLastAssistantUsageInfo(
	messages: AgentMessage[],
): { usage: Usage; index: number } | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const usage = getAssistantUsage(messages[i]);
		if (usage) return { usage, index: i };
	}
	return undefined;
}

// context tokens

export function estimateContextTokens(
	messages: AgentMessage[],
	profile: TokenProfile = tokenProfileOf(undefined),
): ContextUsageEstimate {
	const usageInfo = getLastAssistantUsageInfo(messages);

	if (!usageInfo) {
		const estimated = estimateMessagesTokens(messages, profile);
		return {
			tokens: estimated,
			usageTokens: 0,
			trailingTokens: estimated,
			lastUsageIndex: null,
		};
	}

	const usageTokens = calculateContextTokens(usageInfo.usage);
	let trailingTokens = 0;
	for (let i = usageInfo.index + 1; i < messages.length; i++) {
		trailingTokens += estimateTokens(messages[i], profile);
	}

	return {
		tokens: usageTokens + trailingTokens,
		usageTokens,
		trailingTokens,
		lastUsageIndex: usageInfo.index,
	};
}

// context tokens

export function estimateProjectedContextTokens(
	projection: SessionProjection,
	branchEntries: SessionEntry[],
	profile: TokenProfile = tokenProfileOf(undefined),
): ContextUsageEstimate {
	const estimate = estimateContextTokens(projection.messages, profile);
	if (estimate.lastUsageIndex !== null) {
		let projectedMessageIndex = 0;
		let usageEntryId: string | undefined;
		for (const entry of projection.entries) {
			const nextMessageIndex = projectedMessageIndex + entry.messages.length;
			if (estimate.lastUsageIndex < nextMessageIndex) {
				usageEntryId = entry.sourceEntry.id;
				break;
			}
			projectedMessageIndex = nextMessageIndex;
		}

		const usageEntryIndex = usageEntryId
			? branchEntries.findIndex((entry) => entry.id === usageEntryId)
			: -1;
		let latestInvalidatingEntryIndex = -1;
		for (let i = branchEntries.length - 1; i >= 0; i--) {
			const entry = branchEntries[i];
			if (entry.type === "context_edit" || entry.type === "compaction") {
				latestInvalidatingEntryIndex = i;
				break;
			}
		}
		if (usageEntryIndex > latestInvalidatingEntryIndex) return estimate;
	}

	const currentSystem = getCurrentSystemMessage(projection.messages);
	let tokens = currentSystem ? estimateTokens(currentSystem, profile) : 0;
	for (const message of projection.messages) {
		if (message.role !== "system") tokens += estimateTokens(message, profile);
	}
	return {
		tokens,
		usageTokens: 0,
		trailingTokens: tokens,
		lastUsageIndex: null,
	};
}

// reserve tokens

function clampReserveTokens(configured: number, contextWindow: number): number {
	const wanted = Math.max(0, configured);
	return Math.min(
		wanted,
		Math.floor(contextWindow * MAX_SUMMARY_RESERVE_RATIO),
	);
}

// limit tokens

export function getCompactionLimitTokens(
	contextWindow: number,
	settings: CompactionSettings,
): number {
	const configured = settings.limitTokens;
	if (configured === undefined) return Math.max(0, Math.floor(contextWindow));
	const limit = Math.max(0, Math.floor(configured));
	return contextWindow > 0
		? Math.min(limit, Math.floor(contextWindow))
		: limit;
}

// trigger tokens

export function getCompactionTriggerTokens(
	contextWindow: number,
	settings: CompactionSettings,
): number {
	const limit = getCompactionLimitTokens(contextWindow, settings);
	return limit > 0
		? Math.max(1, Math.floor(limit * AUTO_COMPACT_TRIGGER_RATIO))
		: 0;
}

// BUDGETS AND CUT -------------------------------------------------------------

export function shouldCompact(
	contextTokens: number,
	contextWindow: number,
	settings: CompactionSettings,
): boolean {
	if (!settings.enabled) return false;
	if (contextWindow <= 0) return false;
	return contextTokens >= getCompactionTriggerTokens(contextWindow, settings);
}

// cut-points ------------------------------------------------------------------

function isCutPointMessage(message: AgentMessage): boolean {
	switch (message.role) {
		case "user":
		case "assistant":
		case "bashExecution":
		case "custom":
		case "branchSummary":
		case "compactionSummary":
			return true;
		case "toolResult":
			return false;
	}
	return false;
}

// turn message

function isTurnStartMessage(message: AgentMessage): boolean {
	switch (message.role) {
		case "user":
		case "bashExecution":
		case "custom":
		case "branchSummary":
		case "compactionSummary":
			return true;
		case "assistant":
		case "toolResult":
			return false;
	}
	return false;
}

// turn entry

function isTurnStartEntry(entry: SessionEntry): boolean {
	if (entry.type === "compaction") {
		return false;
	}
	return sessionEntryToContextMessages(entry).some(isTurnStartMessage);
}

// cut points

function collectCutPoints<T>(
	entries: T[],
	startIndex: number,
	endIndex: number,
	isSkipped: (entry: T) => boolean,
	hasCutPoint: (entry: T) => boolean,
): number[] {
	const cutPoints: number[] = [];
	for (let i = startIndex; i < endIndex; i++) {
		const entry = entries[i];
		if (isSkipped(entry)) continue;
		if (hasCutPoint(entry)) cutPoints.push(i);
	}
	return cutPoints;
}

// cut index

function scanBackForCutIndex<T>(
	entries: T[],
	startIndex: number,
	endIndex: number,
	keepRecentTokens: number,
	cutPoints: number[],
	tokensAt: (entry: T) => number,
): { cutIndex: number; exceededBudget: boolean } {
	let accumulatedTokens = 0;
	let cutIndex = cutPoints[0];
	for (let i = endIndex - 1; i >= startIndex; i--) {
		const messageTokens = tokensAt(entries[i]);
		if (messageTokens === 0) continue;
		accumulatedTokens += messageTokens;
		if (accumulatedTokens >= keepRecentTokens) {
			const nextCut = cutPoints.find((candidate) => candidate >= i);
			cutIndex = nextCut ?? cutPoints[cutPoints.length - 1];
			return { cutIndex, exceededBudget: true };
		}
	}
	return { cutIndex, exceededBudget: false };
}

// empty prefix

function trimEmptyPrefix<T>(
	entries: T[],
	cutIndex: number,
	startIndex: number,
	isStopping: (entry: T) => boolean,
): number {
	while (cutIndex > startIndex) {
		if (isStopping(entries[cutIndex - 1])) break;
		cutIndex--;
	}
	return cutIndex;
}

// find turn

function findTurnStart<T>(
	entries: T[],
	entryIndex: number,
	startIndex: number,
	isStart: (entry: T) => boolean,
): number {
	for (let i = entryIndex; i >= startIndex; i--) {
		if (isStart(entries[i])) return i;
	}
	return -1;
}

// cut points

function findValidCutPoints(
	entries: SessionEntry[],
	startIndex: number,
	endIndex: number,
): number[] {
	return collectCutPoints(
		entries,
		startIndex,
		endIndex,
		(entry) => entry.type === "compaction",
		(entry) => sessionEntryToContextMessages(entry).some(isCutPointMessage),
	);
}

// turn index

export function findTurnStartIndex(
	entries: SessionEntry[],
	entryIndex: number,
	startIndex: number,
): number {
	return findTurnStart(entries, entryIndex, startIndex, isTurnStartEntry);
}

// cut point

export function findCutPoint(
	entries: SessionEntry[],
	startIndex: number,
	endIndex: number,
	keepRecentTokens: number,
	profile: TokenProfile = tokenProfileOf(undefined),
): CutPointResult {
	const cutPoints = findValidCutPoints(entries, startIndex, endIndex);

	if (cutPoints.length === 0) {
		return {
			firstKeptEntryIndex: startIndex,
			turnStartIndex: -1,
			isSplitTurn: false,
		};
	}

	const scan = scanBackForCutIndex(
		entries,
		startIndex,
		endIndex,
		keepRecentTokens,
		cutPoints,
		(entry) =>
			estimateMessagesTokens(sessionEntryToContextMessages(entry), profile),
	);
	const cutIndex = trimEmptyPrefix(
		entries,
		scan.cutIndex,
		startIndex,
		(entry) =>
			entry.type === "compaction" ||
			sessionEntryToContextMessages(entry).length > 0,
	);

	const cutEntry = entries[cutIndex];
	const startsTurn = isTurnStartEntry(cutEntry);
	const turnStartIndex = startsTurn
		? -1
		: findTurnStartIndex(entries, cutIndex, startIndex);

	return {
		firstKeptEntryIndex: cutIndex,
		turnStartIndex,
		isSplitTurn: !startsTurn && turnStartIndex !== -1,
	};
}

// PROMPTS ---------------------------------------------------------------------

export const SUMMARY_FORMAT = `## Goal
[What the user wants, in one or two sentences. Keep their wording where it defines scope.]

## Now
- Done: [finished work]
- Active: [work in progress]
- Next: [the next concrete action]

## Rules
- [User constraints or preferences that still apply]

## Decisions
- [What was decided and why]

## Open
- [Unanswered questions, blockers, or unfinished requests, in the user's words]

## Verified
- [Command or check and its result. Say what has not been run yet.]`;

const CHECKPOINT_RULES = `Checkpoint rules:
- Keep every item short and concrete.
- Preserve exact paths, names, commands, numbers, and error text.
- Write only what the next agent cannot recover from the files or the code.
- Don't describe the conversation or the checkpoint itself.
- Newer information wins. Drop what the work has moved past.
- An exact appendix follows your checkpoint. Don't repeat it; add meaning`;

const SUMMARIZATION_PROMPT =
	`The messages above are a conversation to summarize.
Write a handoff checkpoint that another agent will read instead ` +
	`of this history when it resumes the work.

Use this shape. Leave out any section that has nothing to say:

${SUMMARY_FORMAT}

${CHECKPOINT_RULES}`;

const UPDATE_SUMMARIZATION_INSTRUCTIONS = `Rewrite the existing checkpoint as one current state.
- Merge the new messages into the sections.
- Move finished work into Done and drop stale items.
- Keep unresolved requests in the user's words.
- Newer information wins.

Use this shape. Leave out any section that has nothing to say:

${SUMMARY_FORMAT}

${CHECKPOINT_RULES}`;

const UPDATE_SUMMARIZATION_PROMPT =
	`The messages above are new conversation since the checkpoint in ` +
	`<previous-summary>.

${UPDATE_SUMMARIZATION_INSTRUCTIONS}`;

// summary text

function readSummaryText(response: AssistantMessage): string {
	const text = contentText(response.content);
	if (text.trim() !== "") return text;

	const usedTool = response.content.some((block) => block.type === "toolCall");
	throw new Error(usedTool ? "Summary used tool" : "Empty summary");
}

// summarization failure

export function getSummarizationFailure(
	response: AssistantMessage,
	label: string,
): string | undefined {
	if (response.stopReason === "error") {
		return `${label} failed: ${response.errorMessage || "Unknown error"}`;
	}
	if (response.stopReason === "length") {
		return (
			`${label} failed: generation hit the token cap and the summary ` +
			`is incomplete`
		);
	}
	if (response.stopReason === "aborted") {
		return `${label} was aborted`;
	}
	return undefined;
}

// summarization options

function createSummarizationOptions(
	model: Model<Api>,
	maxTokens: number,
	apiKey: string | undefined,
	headers: Record<string, string> | undefined,
	env: Record<string, string> | undefined,
	signal: AbortSignal | undefined,
	thinkingLevel: ThinkingLevel | undefined,
	sessionId: string | undefined,
): SimpleStreamOptions {
	const options: SimpleStreamOptions = {
		maxTokens,
		signal,
		apiKey,
		headers,
		env,
		sessionId,
		toolChoice: "none",
	};
	if (model.reasoning && thinkingLevel && thinkingLevel !== "off") {
		options.reasoning = thinkingLevel;
	}
	return options;
}

// SUMMARIES -------------------------------------------------------------------

export async function completeSummarization(
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions,
	streamFn?: StreamFn,
	retry?: RetryPolicy,
	callbacks?: RetryCallbacks,
): Promise<AssistantMessage> {
	const requestOptions: SimpleStreamOptions = {
		...options,
		cacheRetention: options.cacheRetention === "short" ? "short" : "none",
		sessionId: options.sessionId ?? uuidv7(),
	};
	requestOptions.signal?.throwIfAborted();
	const produce = async (): Promise<AssistantMessage> =>
		streamFn
			? (await streamFn(model, context, requestOptions)).result()
			: completeSimple(model, context, requestOptions);
	const response = await retryAssistantCall(
		produce,
		retry,
		requestOptions.signal,
		callbacks,
	);
	requestOptions.signal?.throwIfAborted();
	return response;
}

// summary input

export interface SummaryInput {
	currentMessages: AgentMessage[];
	model: Model<Api>;
	reserveTokens: number;
	prompt?: string;
	maxTokens?: number;
	apiKey: string | undefined;
	headers?: Record<string, string>;
	signal?: AbortSignal;
	customInstructions?: string;
	previousSummary?: string;
	thinkingLevel?: ThinkingLevel;
	streamFn?: StreamFn;
	env?: Record<string, string>;
	retry?: RetryPolicy;
	callbacks?: RetryCallbacks;
	sessionId?: string;
	lineage?: SummarizationLineage;
}

// GENERATION ------------------------------------------------------------------

export async function generateSummary(input: SummaryInput): Promise<string> {
	return (await generateSummaryWithUsage(input)).text;
}

// summarization context

function buildSummarizationContext(promptText: string): TranscriptContext {
	return normalizeContext({
		systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,
		messages: [
			{
				role: "user",
				content: [{ type: "text", text: promptText }],
				timestamp: Date.now(),
			},
		],
	});
}

// summary usage

export async function generateSummaryWithUsage(
	input: SummaryInput,
): Promise<{ text: string; usage: Usage }> {
	const {
		currentMessages,
		model,
		reserveTokens,
		prompt,
		maxTokens: requestedMaxTokens,
		apiKey,
		headers,
		signal,
		customInstructions,
		previousSummary,
		thinkingLevel,
		streamFn,
		env,
		retry,
		callbacks,
		sessionId,
		lineage,
	} = input;
	signal?.throwIfAborted();
	const contextWindow =
		model.contextWindow > 0 ? model.contextWindow : Number.POSITIVE_INFINITY;
	const reserve = clampReserveTokens(reserveTokens, contextWindow);
	const budget = Math.max(
		MIN_SUMMARY_TOKENS,
		Math.floor(SUMMARY_BUDGET_RATIO * reserve),
	);
	const maxTokens = Math.min(
		requestedMaxTokens ?? budget,
		model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY,
		Math.max(MAX_SUMMARY_TOKENS, requestedMaxTokens ?? 0),
	);

	let basePrompt =
		prompt ??
		(previousSummary ? UPDATE_SUMMARIZATION_PROMPT : SUMMARIZATION_PROMPT);
	if (customInstructions) {
		basePrompt = `${basePrompt}\n\nAdditional focus: ${customInstructions}`;
	}

	const lineageMessages = lineage ? convertToLlm(lineage.messages) : undefined;
	let promptText = "";
	if (!lineageMessages) {
		const conversationText = serializeConversation(
			convertToLlm(currentMessages),
		);
		promptText = `<conversation>\n${conversationText}\n</conversation>\n\n`;
	}
	if (previousSummary) {
		promptText += `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`;
	}
	promptText += basePrompt;

	const completionOptions = createSummarizationOptions(
		model,
		maxTokens,
		apiKey,
		headers,
		env,
		signal,
		thinkingLevel,
		sessionId,
	);
	if (lineage) completionOptions.cacheRetention = "short";

	const systemHead =
		lineageMessages?.[0]?.role === "system" ? lineageMessages[0] : undefined;
	const context = lineageMessages
		? normalizeContext({
				...(systemHead
					? { systemPrompt: getSystemMessageText(systemHead) }
					: {}),
				...(lineage?.tools ? { tools: lineage.tools } : {}),
				messages: [
					...(systemHead ? lineageMessages.slice(1) : lineageMessages),
					{
						role: "user",
						content: [{ type: "text", text: promptText }],
						timestamp: Date.now(),
					},
				],
			})
		: buildSummarizationContext(promptText);

	const response = await completeSummarization(
		model,
		context,
		completionOptions,
		streamFn,
		retry,
		callbacks,
	);

	const failure = getSummarizationFailure(response, "Summarization");
	if (failure && isContextOverflow(response, model.contextWindow)) {
		throw new SummarizationContextOverflowError(failure);
	}
	if (failure) {
		throw new Error(failure);
	}
	return { text: readSummaryText(response), usage: response.usage };
}

// PROJECTED -------------------------------------------------------------------

function isProjectedTurnStart(entry: ProjectedSessionEntry): boolean {
	if (entry.sourceEntry.type === "compaction") return false;
	return entry.messages.some(isTurnStartMessage);
}

// turn index

function findProjectedTurnStartIndex(
	entries: ProjectedSessionEntry[],
	entryIndex: number,
	startIndex: number,
): number {
	return findTurnStart(entries, entryIndex, startIndex, isProjectedTurnStart);
}

// cut point

function findProjectedCutPoint(
	entries: ProjectedSessionEntry[],
	startIndex: number,
	endIndex: number,
	keepRecentTokens: number,
	profile: TokenProfile,
): CutPointResult {
	const cutPoints = collectCutPoints(
		entries,
		startIndex,
		endIndex,
		(entry) => entry.sourceEntry.type === "compaction",
		(entry) => entry.messages.some(isCutPointMessage),
	);
	if (cutPoints.length === 0) {
		return {
			firstKeptEntryIndex: startIndex,
			turnStartIndex: -1,
			isSplitTurn: false,
		};
	}

	const scan = scanBackForCutIndex(
		entries,
		startIndex,
		endIndex,
		keepRecentTokens,
		cutPoints,
		(entry) => estimateMessagesTokens(entry.messages, profile),
	);
	const exceededBudget = scan.exceededBudget;
	let cutIndex = scan.cutIndex;

	const suffix = entries.slice(cutIndex + 1, endIndex);
	const isIntrinsicallyVisible = (entry: ProjectedSessionEntry): boolean =>
		entry.sourceEntry.type !== "context_edit" &&
		sessionEntryToContextMessages(entry.sourceEntry).length > 0;
	const isOmitted = (entry: ProjectedSessionEntry): boolean =>
		isIntrinsicallyVisible(entry) && entry.messages.length === 0;
	const omittedSuffixIds = new Set(
		suffix.filter(isOmitted).map((entry) => entry.sourceEntry.id),
	);
	const hasExternalReplacement = suffix.some(
		(entry) =>
			entry.sourceEntry.type === "context_edit" &&
			entry.sourceEntry.replacement !== null &&
			!omittedSuffixIds.has(entry.sourceEntry.targetId),
	);
	const isRecoveryOmissionSuffix =
		exceededBudget &&
		!hasExternalReplacement &&
		suffix.some(
			(entry) =>
				entry.sourceEntry.type === "message" &&
				entry.sourceEntry.message.role === "assistant" &&
				isOmitted(entry),
		) &&
		suffix.every(
			(entry) =>
				entry.sourceEntry.type !== "compaction" &&
				(!isIntrinsicallyVisible(entry) || isOmitted(entry)),
		);
	if (isRecoveryOmissionSuffix) cutIndex++;

	cutIndex = trimEmptyPrefix(
		entries,
		cutIndex,
		startIndex,
		(entry) =>
			entry.sourceEntry.type === "compaction" || entry.messages.length > 0,
	);
	const startsTurn = isProjectedTurnStart(entries[cutIndex]);
	const turnStartIndex = startsTurn
		? -1
		: findProjectedTurnStartIndex(entries, cutIndex, startIndex);
	return {
		firstKeptEntryIndex: cutIndex,
		turnStartIndex,
		isSplitTurn: !startsTurn && turnStartIndex !== -1,
	};
}

// PREPARATION -----------------------------------------------------------------

export function prepareCompaction(
	pathEntries: SessionEntry[],
	settings: CompactionSettings,
	profile: TokenProfile = tokenProfileOf(undefined),
): CompactionPreparation | undefined {
	const lastEntry = pathEntries[pathEntries.length - 1];
	if (lastEntry?.type === "compaction" && lastEntry.pending !== true) {
		return undefined;
	}

	const projection = buildSessionProjection(pathEntries);
	const projectedEntries = projection.entries;
	const sourceEntries = projectedEntries.map((entry) => entry.sourceEntry);
	const prevCompactionIndex = projectedEntries.findIndex(
		(entry) =>
			entry.sourceEntry.type === "compaction" && entry.messages.length > 0,
	);

	let previousSummary: string | undefined;
	let boundaryStart = 0;
	if (prevCompactionIndex >= 0) {
		previousSummary = (
			projectedEntries[prevCompactionIndex].sourceEntry as CompactionEntry
		).summary;
		boundaryStart = prevCompactionIndex + 1;
	}
	const boundaryEnd = projectedEntries.length;
	const tokensBefore = estimateProjectedContextTokens(
		projection,
		pathEntries,
		profile,
	).tokens;
	const cutPoint = findProjectedCutPoint(
		projectedEntries,
		boundaryStart,
		boundaryEnd,
		settings.keepRecentTokens,
		profile,
	);

	const firstKeptEntry =
		projectedEntries[cutPoint.firstKeptEntryIndex]?.sourceEntry;
	if (!firstKeptEntry?.id) return undefined;
	const firstKeptEntryId = firstKeptEntry.id;
	const historyEnd = cutPoint.isSplitTurn
		? cutPoint.turnStartIndex
		: cutPoint.firstKeptEntryIndex;

	const messagesToSummarize = projectedEntries
		.slice(boundaryStart, historyEnd)
		.flatMap(getMessagesFromProjectedEntryForCompaction);
	const turnPrefixMessages = cutPoint.isSplitTurn
		? projectedEntries
				.slice(cutPoint.turnStartIndex, cutPoint.firstKeptEntryIndex)
				.flatMap(getMessagesFromProjectedEntryForCompaction)
		: [];

	if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0)
		return undefined;

	const fileOps = extractFileOperations(
		messagesToSummarize,
		sourceEntries,
		prevCompactionIndex,
	);

	if (cutPoint.isSplitTurn) {
		for (const msg of turnPrefixMessages) {
			extractFileOpsFromMessage(msg, fileOps);
		}
	}

	return {
		firstKeptEntryId,
		messagesToSummarize,
		turnPrefixMessages,
		isSplitTurn: cutPoint.isSplitTurn,
		tokensBefore,
		previousSummary,
		fileOps,
		settings,
	};
}

const TURN_PREFIX_SUMMARIZATION_PROMPT =
	"The messages above are earlier context from an ongoing conversation. " +
	"Later messages " +
	`are stored separately and do not need to be reconstructed.

Create a concise checkpoint of the user's request and the progress shown above. This ` +
	`checkpoint will be placed before the later messages so the conversation ` +
	`can continue ` +
	`with the necessary context.

Return 2 to 5 bullets, one line each, with no headings:
- What the user asked for
- Decisions and work completed
- Facts needed to understand the later messages

Only summarize information explicitly present above. Do not infer or recreate later messages`;

// COMPACTION ------------------------------------------------------------------

export interface CompactInput {
	preparation: CompactionPreparation;
	allowOverflowFallback?: boolean;
	model: Model<Api>;
	apiKey: string | undefined;
	headers?: Record<string, string>;
	customInstructions?: string;
	signal?: AbortSignal;
	thinkingLevel?: ThinkingLevel;
	streamFn?: StreamFn;
	env?: Record<string, string>;
	retry?: RetryPolicy;
	callbacks?: RetryCallbacks;
	sessionId?: string;
	lineage?: SummarizationLineage;
}

// mechanical compaction

export function buildMechanicalCompaction(
	preparation: CompactionPreparation,
): CompactionResult {
	const {
		firstKeptEntryId,
		messagesToSummarize,
		turnPrefixMessages,
		isSplitTurn,
		tokensBefore,
		fileOps,
		settings,
	} = preparation;
	const { readFiles, modifiedFiles } = computeFileLists(fileOps);
	const memory = buildCompactionMemory({
		messages: isSplitTurn
			? [...messagesToSummarize, ...turnPrefixMessages]
			: messagesToSummarize,
		fileOps,
		maxChars: memoryBudget(settings.reserveTokens),
	});
	const summary =
		"## History Compacted\n" +
		"Earlier conversation was condensed because it no longer fit the " +
		"model's context window. " +
		"Continue from the retained messages and the checkpoint below.\n" +
		memory;

	return {
		summary,
		firstKeptEntryId,
		tokensBefore,
		details: { readFiles, modifiedFiles } as CompactionDetails,
	};
}

// COMPACTION ------------------------------------------------------------------

export async function compact(input: CompactInput): Promise<CompactionResult> {
	const {
		preparation,
		allowOverflowFallback,
		model,
		apiKey,
		headers,
		customInstructions,
		signal,
		thinkingLevel,
		streamFn,
		env,
		retry,
		callbacks,
		sessionId,
		lineage,
	} = input;
	const {
		firstKeptEntryId,
		messagesToSummarize,
		turnPrefixMessages,
		isSplitTurn,
		tokensBefore,
		previousSummary,
		fileOps,
		settings,
	} = preparation;

	let summary: string;
	let summaryUsage: Usage | undefined;

	try {
		if (isSplitTurn && turnPrefixMessages.length > 0) {
			let historyText = previousSummary ?? "No prior history";
			let historyUsage: Usage | undefined;
			if (messagesToSummarize.length > 0) {
				const historyResult = await generateSummaryWithUsage({
					currentMessages: messagesToSummarize,
					model,
					reserveTokens: settings.reserveTokens,
					apiKey,
					headers,
					signal,
					customInstructions,
					previousSummary,
					thinkingLevel,
					streamFn,
					env,
					retry,
					callbacks,
					sessionId,
					lineage,
				});
				historyText = historyResult.text;
				historyUsage = historyResult.usage;
			}
			signal?.throwIfAborted();
			const turnPrefixResult = await generateTurnPrefixSummary(
				turnPrefixMessages,
				model,
				settings.reserveTokens,
				apiKey,
				headers,
				env,
				signal,
				thinkingLevel,
				streamFn,
				retry,
				callbacks,
				sessionId,
			);
			summary =
				`${historyText}\n\n## Earlier In This ` +
				`Turn\n\n${turnPrefixResult.text}`;
			summaryUsage = historyUsage
				? combineUsage(historyUsage, turnPrefixResult.usage)
				: turnPrefixResult.usage;
		} else {
			const result = await generateSummaryWithUsage({
				currentMessages: messagesToSummarize,
				model,
				reserveTokens: settings.reserveTokens,
				apiKey,
				headers,
				signal,
				customInstructions,
				previousSummary,
				thinkingLevel,
				streamFn,
				env,
				retry,
				callbacks,
				sessionId,
				lineage,
			});
			summary = result.text;
			summaryUsage = result.usage;
		}
	} catch (error) {
		if (
			allowOverflowFallback &&
			error instanceof SummarizationContextOverflowError
		) {
			signal?.throwIfAborted();
			return buildMechanicalCompaction(preparation);
		}
		throw error;
	}

	const { readFiles, modifiedFiles } = computeFileLists(fileOps);
	summary += buildCompactionMemory({
		messages: isSplitTurn
			? [...messagesToSummarize, ...turnPrefixMessages]
			: messagesToSummarize,
		fileOps,
		maxChars: memoryBudget(settings.reserveTokens),
	});

	if (!firstKeptEntryId) {
		throw new Error("Entry missing UUID");
	}

	signal?.throwIfAborted();

	return {
		summary,
		firstKeptEntryId,
		tokensBefore,
		usage: summaryUsage,
		details: { readFiles, modifiedFiles } as CompactionDetails,
	};
}

// turn-prefix -----------------------------------------------------------------

async function generateTurnPrefixSummary(
	messages: AgentMessage[],
	model: Model<Api>,
	reserveTokens: number,
	apiKey: string | undefined,
	headers?: Record<string, string>,
	env?: Record<string, string>,
	signal?: AbortSignal,
	thinkingLevel?: ThinkingLevel,
	streamFn?: StreamFn,
	retry?: RetryPolicy,
	callbacks?: RetryCallbacks,
	sessionId?: string,
): Promise<{ text: string; usage: Usage }> {
	signal?.throwIfAborted();
	const contextWindow =
		model.contextWindow > 0 ? model.contextWindow : Number.POSITIVE_INFINITY;
	const reserve = clampReserveTokens(reserveTokens, contextWindow);
	const budget = Math.max(
		MIN_SUMMARY_TOKENS,
		Math.floor(TURN_PREFIX_BUDGET_RATIO * reserve),
	);
	const maxTokens = Math.min(
		budget,
		model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY,
		MAX_SUMMARY_TOKENS,
	);
	const llmMessages = convertToLlm(messages);
	const conversationText = serializeConversation(llmMessages);
	const promptText = [
		"# Conversation",
		conversationText,
		"",
		"# Instructions",
		TURN_PREFIX_SUMMARIZATION_PROMPT,
	].join("\n");

	const response = await completeSummarization(
		model,
		buildSummarizationContext(promptText),
		createSummarizationOptions(
			model,
			maxTokens,
			apiKey,
			headers,
			env,
			signal,
			thinkingLevel,
			sessionId,
		),
		streamFn,
		retry,
		callbacks,
	);

	const failure = getSummarizationFailure(
		response,
		"Turn prefix summarization",
	);
	if (failure && isContextOverflow(response, model.contextWindow)) {
		throw new SummarizationContextOverflowError(failure);
	}
	if (failure) {
		throw new Error(failure);
	}
	return { text: readSummaryText(response).trim(), usage: response.usage };
}
