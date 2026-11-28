// GOOGLE SHARED ---------------------------------------------------------------

import {
	type Content,
	FinishReason,
	FunctionCallingConfigMode,
	ThinkingLevel as GoogleSdkThinkingLevel,
	type Part,
	type ThinkingConfig,
} from "@google/genai";
import { clampThinkingLevel } from "../registry.ts";
import type {
	AssistantMessage,
	GoogleApiThinkingLevel,
	ImageContent,
	Model,
	ProviderHeaders,
	ResolvedGoogleThinkingLevel,
	StopReason,
	StreamOptions,
	TextContent,
	ThinkingBudgets,
	ThinkingContent,
	ThinkingLevel,
	Tool,
	ToolResultMessage,
	TranscriptContext,
	UserMessage,
} from "../types.ts";
import { getGamaUserAgent } from "../utils/gama-user-agent.ts";
import { providerHeadersToRecord } from "../utils/headers.ts";
import { retryProviderRequest } from "../utils/provider-retry.ts";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.ts";
import { ATTACHED_IMAGE_TEXT } from "../utils/text.ts";
import { normalizeToolCallId } from "../utils/tool-call-id.ts";
import {
	appendSystemUpdatesAsUser,
	withoutInitialSystemMessage,
} from "../utils/transcript.ts";
import {
	getJsonSchemaToolParameters,
	resolveJsonSchemaStrictSampling,
} from "./constrained-sampling.ts";
import { transformMessages } from "./transform-messages.ts";

// TYPES -----------------------------------------------------------------------

type GoogleApiType = "google-generative-ai" | "google-vertex";

export type {
	GoogleApiThinkingLevel,
	ResolvedGoogleThinkingLevel,
} from "../types.ts";

// budget entry

interface GoogleBudgetEntry {
	match: string;
	budgets: Record<ResolvedGoogleThinkingLevel, number>;
}

// CONSTANTS -------------------------------------------------------------------

export const CUSTOM_FETCH_MESSAGE = "Custom fetch unsupported";

export const GOOGLE_SINGLE_ATTEMPT = 1;

// thinking config

export interface GoogleThinking {
	enabled: true;
	budgetTokens?: number;
	level?: GoogleApiThinkingLevel;
}

const GOOGLE_SDK_THINKING_LEVEL_MAP: Record<
	GoogleApiThinkingLevel,
	GoogleSdkThinkingLevel
> = {
	THINKING_LEVEL_UNSPECIFIED:
		GoogleSdkThinkingLevel.THINKING_LEVEL_UNSPECIFIED,
	MINIMAL: GoogleSdkThinkingLevel.MINIMAL,
	LOW: GoogleSdkThinkingLevel.LOW,
	MEDIUM: GoogleSdkThinkingLevel.MEDIUM,
	HIGH: GoogleSdkThinkingLevel.HIGH,
};

const GOOGLE_BUDGETS: GoogleBudgetEntry[] = [
	{
		match: "2.5-pro",
		budgets: { minimal: 128, low: 2048, medium: 8192, high: 32768 },
	},
	{
		match: "2.5-flash-lite",
		budgets: { minimal: 512, low: 2048, medium: 8192, high: 24576 },
	},
	{
		match: "2.5-flash",
		budgets: { minimal: 128, low: 2048, medium: 8192, high: 24576 },
	},
];

const base64SignaturePattern = /^[A-Za-z0-9+/]+={0,2}$/;

const JSON_SCHEMA_META_DECLARATIONS = new Set([
	"$schema",
	"$id",
	"$anchor",
	"$dynamicAnchor",
	"$vocabulary",
	"$comment",
	"$defs",
	"definitions",
]);

// INTERNALS -------------------------------------------------------------------

function isBlank(text: string | undefined): boolean {
	if (!text) return true;

	return text.trim() === "";
}

// thinking level

export function toGoogleSdkThinkingLevel(
	level: GoogleApiThinkingLevel,
): GoogleSdkThinkingLevel {
	return GOOGLE_SDK_THINKING_LEVEL_MAP[level];
}

// thinking part

export function isThinkingPart(
	part: Pick<Part, "thought" | "thoughtSignature">,
): boolean {
	return part.thought === true;
}

// thought signature

export function retainThoughtSignature(
	existing: string | undefined,
	incoming: string | undefined,
): string | undefined {
	if (typeof incoming === "string" && incoming.length > 0) return incoming;

	return existing;
}

// major version

function getGeminiMajorVersion(modelId: string): number | undefined {
	const match = modelId.toLowerCase().match(/^gemini(?:-live)?-(\d+)/);
	if (!match) return undefined;

	return Number.parseInt(match[1], 10);
}

// GUARDS ----------------------------------------------------------------------

function isValidThoughtSignature(signature: string | undefined): boolean {
	if (!signature) return false;
	if (signature.length % 4 !== 0) return false;

	return base64SignaturePattern.test(signature);
}

// thought signature

function resolveThoughtSignature(
	isSameProviderAndModel: boolean,
	signature: string | undefined,
): string | undefined {
	if (!isSameProviderAndModel) return undefined;
	if (!isValidThoughtSignature(signature)) return undefined;

	return signature;
}

// function response

function supportsMultimodalFunctionResponse(modelId: string): boolean {
	const majorVersion = getGeminiMajorVersion(modelId);
	if (majorVersion === undefined) return true;

	return majorVersion >= 3;
}

// tool sampling

export function supportsGoogleStrictToolSampling(modelId: string): boolean {
	const majorVersion = getGeminiMajorVersion(modelId);
	if (majorVersion === undefined) return false;

	return majorVersion >= 3;
}

// thinking level

export function usesGoogleThinkingLevel<T extends GoogleApiType>(
	model: Model<T>,
): boolean {
	if (model.thinkingLevelMode) return model.thinkingLevelMode === "level";

	const id = model.id.toLowerCase();
	const isGemini3LevelModel = /gemini-3(?:\.\d+)?-(?:pro|flash)/.test(id);
	const isGemma4 = /gemma-?4/.test(id);

	return (
		isGemini3LevelModel ||
		id === "gemini-flash-latest" ||
		id === "gemini-flash-lite-latest" ||
		isGemma4
	);
}

// SETUP -----------------------------------------------------------------------

export function requiresToolCallId(modelId: string): boolean {
	const majorVersion = getGeminiMajorVersion(modelId);

	return (
		modelId.startsWith("claude-") ||
		modelId.startsWith("gpt-oss-") ||
		(majorVersion !== undefined && majorVersion >= 3)
	);
}

// THINKING --------------------------------------------------------------------

export function resolveGoogleThinkingLevel<T extends GoogleApiType>(
	model: Model<T>,
	level: ThinkingLevel,
): ResolvedGoogleThinkingLevel {
	const mapped = model.thinkingLevelMap?.[level];
	const resolvedLevel =
		typeof mapped === "string" ? mapped.toLowerCase() : level;

	switch (resolvedLevel) {
		case "minimal":
		case "low":
		case "medium":
		case "high":
			return resolvedLevel;
		default:
			throw new Error(`Invalid thinking level: ${level}`);
	}
}

// thinking level

export function toGoogleThinkingLevel(
	level: ResolvedGoogleThinkingLevel,
): GoogleApiThinkingLevel {
	switch (level) {
		case "minimal":
			return "MINIMAL";
		case "low":
			return "LOW";
		case "medium":
			return "MEDIUM";
		case "high":
			return "HIGH";
	}
}

// thinking config

export function getDisabledGoogleThinkingConfig<T extends GoogleApiType>(
	model: Model<T>,
): ThinkingConfig {
	if (!usesGoogleThinkingLevel(model)) return { thinkingBudget: 0 };

	const fallback = clampThinkingLevel(model, "off");
	if (fallback === "off") {
		return { thinkingLevel: GoogleSdkThinkingLevel.MINIMAL };
	}

	const resolvedLevel = resolveGoogleThinkingLevel(model, fallback);
	const apiLevel = toGoogleThinkingLevel(resolvedLevel);

	return { thinkingLevel: toGoogleSdkThinkingLevel(apiLevel) };
}

// simple thinking

export function googleThinkingOptions<T extends GoogleApiType>(
	model: Model<T>,
	reasoning: ThinkingLevel | undefined,
	customBudgets?: ThinkingBudgets,
): GoogleThinking | undefined {
	if (!reasoning) return undefined;

	const clamped = clampThinkingLevel(model, reasoning);
	if (clamped === "off") return undefined;

	const level = resolveGoogleThinkingLevel(model, clamped);
	if (usesGoogleThinkingLevel(model)) {
		return { enabled: true, level: toGoogleThinkingLevel(level) };
	}

	const budgetTokens = resolveGoogleBudget(model.id, level, customBudgets);

	return { enabled: true, budgetTokens };
}

// google budget

export function resolveGoogleBudget(
	modelId: string,
	level: ResolvedGoogleThinkingLevel,
	customBudgets?: ThinkingBudgets,
): number {
	const customBudget = customBudgets?.[level];
	if (customBudget !== undefined) return customBudget;

	const entry = GOOGLE_BUDGETS.find((item) => modelId.includes(item.match));
	if (!entry) return -1;

	return entry.budgets[level];
}

// TOOLS AND MESSAGES ----------------------------------------------------------

export function convertTools(
	tools: Tool[],
	useParameters = false,
	supportsStrictMode = true,
): { functionDeclarations: Record<string, unknown>[] }[] | undefined {
	if (tools.length === 0) return undefined;

	const functionDeclarations = tools.map((tool) => {
		const strict = resolveJsonSchemaStrictSampling(tool, supportsStrictMode);
		const parameters = getJsonSchemaToolParameters(tool, strict);
		const schema = useParameters
			? { parameters: sanitizeForOpenApi(parameters) }
			: { parametersJsonSchema: parameters };

		return { name: tool.name, description: tool.description, ...schema };
	});

	return [{ functionDeclarations }];
}

// headers

export function buildGoogleHeaders(
	model: Model<GoogleApiType>,
	optionsHeaders?: ProviderHeaders,
): Record<string, string> | undefined {
	return providerHeadersToRecord({
		"User-Agent": getGamaUserAgent(),
		...model.headers,
		...optionsHeaders,
	});
}

// tool choice

export function mapToolChoice(choice: string): FunctionCallingConfigMode {
	switch (choice) {
		case "auto":
			return FunctionCallingConfigMode.AUTO;
		case "none":
			return FunctionCallingConfigMode.NONE;
		case "any":
			return FunctionCallingConfigMode.ANY;
		default:
			return FunctionCallingConfigMode.AUTO;
	}
}

// calling mode

export function resolveGoogleFunctionCallingMode(
	tools: Tool[],
	toolChoice: string | undefined,
	supportsStrictMode: boolean,
): FunctionCallingConfigMode | undefined {
	const useStrictMode = tools.some(
		(tool) =>
			resolveJsonSchemaStrictSampling(tool, supportsStrictMode) === true,
	);

	if (toolChoice === "none" || toolChoice === "any") {
		return mapToolChoice(toolChoice);
	}

	if (useStrictMode) return FunctionCallingConfigMode.VALIDATED;

	return toolChoice ? mapToolChoice(toolChoice) : undefined;
}

// map reason

export function mapStopReason(reason: FinishReason): StopReason {
	switch (reason) {
		case FinishReason.STOP:
			return "stop";
		case FinishReason.MAX_TOKENS:
			return "length";
		case FinishReason.BLOCKLIST:
		case FinishReason.PROHIBITED_CONTENT:
		case FinishReason.SPII:
		case FinishReason.SAFETY:
		case FinishReason.IMAGE_SAFETY:
		case FinishReason.IMAGE_PROHIBITED_CONTENT:
		case FinishReason.IMAGE_RECITATION:
		case FinishReason.IMAGE_OTHER:
		case FinishReason.RECITATION:
		case FinishReason.FINISH_REASON_UNSPECIFIED:
		case FinishReason.OTHER:
		case FinishReason.LANGUAGE:
		case FinishReason.MALFORMED_FUNCTION_CALL:
		case FinishReason.UNEXPECTED_TOOL_CALL:
		case FinishReason.TOO_MANY_TOOL_CALLS:
		case FinishReason.NO_IMAGE:
			return "error";
		default: {
			const unhandled: never = reason;

			throw new Error(`Unhandled stop reason: ${unhandled}`);
		}
	}
}

// for api

function sanitizeForOpenApi(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(sanitizeForOpenApi);
	if (typeof schema !== "object" || schema === null) return schema;

	const result: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(schema)) {
		if (JSON_SCHEMA_META_DECLARATIONS.has(key)) continue;
		result[key] = sanitizeForOpenApi(value);
	}

	return result;
}

// RENDER ----------------------------------------------------------------------

export function convertMessages<T extends GoogleApiType>(
	model: Model<T>,
	context: TranscriptContext,
): Content[] {
	const conversation = withoutInitialSystemMessage(
		appendSystemUpdatesAsUser(context).messages,
	);
	const contents: Content[] = [];
	const deferredImageTurns: Content[] = [];

	for (const message of transformMessages(
		conversation,
		model,
		toolCallIdNormalizer(model),
	)) {
		if (message.role === "toolResult") {
			pushToolResult(contents, model, message, deferredImageTurns);
			continue;
		}

		contents.push(...deferredImageTurns.splice(0));
		if (message.role === "user") pushUserContent(contents, message);
		else if (message.role === "assistant")
			pushAssistantContent(contents, model, message);
	}

	contents.push(...deferredImageTurns);

	return contents;
}

// id normalizer

function toolCallIdNormalizer<T extends GoogleApiType>(
	model: Model<T>,
): (id: string) => string {
	if (!requiresToolCallId(model.id)) return (id) => id;

	return normalizeToolCallId;
}

// user content

function pushUserContent(contents: Content[], message: UserMessage): void {
	if (typeof message.content === "string") {
		contents.push({
			role: "user",
			parts: [{ text: sanitizeSurrogates(message.content) }],
		});

		return;
	}

	const parts: Part[] = message.content.map((item) => {
		if (item.type === "text") {
			return { text: sanitizeSurrogates(item.text) };
		}

		return { inlineData: { mimeType: item.mimeType, data: item.data } };
	});

	if (parts.length === 0) return;

	contents.push({ role: "user", parts });
}

// assistant content

function pushAssistantContent<T extends GoogleApiType>(
	contents: Content[],
	model: Model<T>,
	message: AssistantMessage,
): void {
	const parts: Part[] = [];
	const isSameProviderAndModel =
		message.provider === model.provider && message.model === model.id;

	for (const block of message.content) {
		if (block.type === "text") {
			const signature = resolveThoughtSignature(
				isSameProviderAndModel,
				block.textSignature,
			);
			if (isBlank(block.text) && !signature) continue;

			parts.push({
				text: sanitizeSurrogates(block.text),
				...(signature && { thoughtSignature: signature }),
			});
		} else if (block.type === "thinking") {
			pushThinkingPart(parts, block, isSameProviderAndModel);
		} else if (block.type === "toolCall") {
			const signature = resolveThoughtSignature(
				isSameProviderAndModel,
				block.thoughtSignature,
			);
			const id = requiresToolCallId(model.id) ? { id: block.id } : {};

			parts.push({
				functionCall: {
					name: block.name,
					args: block.arguments ?? {},
					...id,
				},
				...(signature && { thoughtSignature: signature }),
			});
		}
	}

	if (parts.length === 0) return;

	contents.push({ role: "model", parts });
}

// thinking part

function pushThinkingPart(
	parts: Part[],
	block: ThinkingContent,
	isSameProviderAndModel: boolean,
): void {
	if (!isSameProviderAndModel) {
		if (isBlank(block.thinking)) return;

		parts.push({ text: sanitizeSurrogates(block.thinking) });

		return;
	}

	const signature = resolveThoughtSignature(
		isSameProviderAndModel,
		block.thinkingSignature,
	);
	if (isBlank(block.thinking) && !signature) return;

	parts.push({
		thought: true,
		text: sanitizeSurrogates(block.thinking),
		...(signature && { thoughtSignature: signature }),
	});
}

// PUBLIC API ------------------------------------------------------------------

function functionResponseValue(
	hasText: boolean,
	text: string,
	hasImages: boolean,
): string {
	if (hasText) {
		return sanitizeSurrogates(text);
	}

	if (hasImages) {
		return ATTACHED_IMAGE_TEXT;
	}

	return "";
}

// tool result

function pushToolResult<T extends GoogleApiType>(
	contents: Content[],
	model: Model<T>,
	message: ToolResultMessage,
	deferredImageTurns: Content[],
): void {
	const textResult = message.content
		.filter((part): part is TextContent => part.type === "text")
		.map((part) => part.text)
		.join("\n");

	const imageParts = toImageParts(model, message);
	const hasText = textResult.length > 0;
	const hasImages = imageParts.length > 0;
	const isMultimodal = supportsMultimodalFunctionResponse(model.id);
	const includeId = requiresToolCallId(model.id);

	const value = functionResponseValue(hasText, textResult, hasImages);

	const part: Part = {
		functionResponse: {
			name: message.toolName,
			response: message.isError ? { error: value } : { output: value },
			...(hasImages && isMultimodal && { parts: imageParts }),
			...(includeId ? { id: message.toolCallId } : {}),
		},
	};

	attachToolResult(contents, part);

	if (hasImages && !isMultimodal) {
		deferredImageTurns.push({
			role: "user",
			parts: [{ text: "Tool result image:" }, ...imageParts],
		});
	}
}

// tool result

function attachToolResult(contents: Content[], part: Part): void {
	const last = contents[contents.length - 1];
	const parts = last?.role === "user" ? last.parts : undefined;

	if (parts?.some((item) => item.functionResponse)) {
		parts.push(part);

		return;
	}

	contents.push({ role: "user", parts: [part] });
}

// image parts

function toImageParts<T extends GoogleApiType>(
	model: Model<T>,
	message: ToolResultMessage,
): Part[] {
	if (!model.input.includes("image")) return [];

	return message.content
		.filter((part): part is ImageContent => part.type === "image")
		.map((part) => ({
			inlineData: { mimeType: part.mimeType, data: part.data },
		}));
}

// RETRIES ---------------------------------------------------------------------

export function retryGoogleRequest<T>(
	request: () => Promise<T>,
	options?: Pick<StreamOptions, "maxRetries" | "maxRetryDelayMs" | "signal">,
): Promise<T> {
	return retryProviderRequest(
		async () => {
			try {
				return await request();
			} catch (error) {
				if (
					error instanceof Error &&
					"status" in error &&
					!("headers" in error)
				) {
					(error as { headers?: Headers }).headers = undefined;
				}

				throw error;
			}
		},
		{
			maxRetries: options?.maxRetries,
			maxRetryDelayMs: options?.maxRetryDelayMs,
			signal: options?.signal,
		},
	);
}
