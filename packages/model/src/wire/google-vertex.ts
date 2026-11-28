// GOOGLE VERTEX ---------------------------------------------------------------

import {
	type GenerateContentParameters,
	GoogleGenAI,
	type HttpOptions,
	ResourceScope,
} from "@google/genai";
import type {
	GoogleApiThinkingLevel,
	Model,
	ProviderEnv,
	ProviderHeaders,
	SimpleStreamOptions,
	StreamFunction,
	StreamOptions,
	TranscriptContext,
} from "../types.ts";
import { createEmptyAssistantMessage } from "../types.ts";
import {
	formatProviderError,
	NO_FINISH_REASON,
	normalizeProviderError,
} from "../utils/error-body.ts";
import { ReplyStream } from "../utils/event-stream.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";
import { appendSystemUpdatesAsUser } from "../utils/transcript.ts";
import {
	buildGoogleHeaders,
	CUSTOM_FETCH_MESSAGE,
	GOOGLE_SINGLE_ATTEMPT,
	googleThinkingOptions,
	retryGoogleRequest,
} from "./google-shared.ts";
import {
	buildGoogleParams,
	consumeGoogleStream,
	resolveTimeoutMs,
	stripBlockIndexes,
} from "./google-stream.ts";
import { failStream } from "./shared-stream.ts";
import { buildBaseOptions } from "./simple-options.ts";

// PUBLIC SURFACE --------------------------------------------------------------

export interface GoogleVertexOptions extends StreamOptions {
	toolChoice?: "auto" | "none" | "any";
	thinking?: {
		enabled: boolean;
		budgetTokens?: number;
		level?: GoogleApiThinkingLevel;
	};
	project?: string;
	location?: string;
}

// CONSTANTS -------------------------------------------------------------------

const API_VERSION = "v1";

const GCP_VERTEX_CREDENTIALS_MARKER = "gcp-vertex-credentials";

// CLIENT SETUP ----------------------------------------------------------------

function createClient(
	model: Model<"google-vertex">,
	project: string,
	location: string,
	optionsHeaders?: ProviderHeaders,
	env?: ProviderEnv,
	timeoutMs?: number,
): GoogleGenAI {
	const googleAuthOptions = buildGoogleAuthOptions(env);

	return new GoogleGenAI({
		vertexai: true,
		project,
		location,
		apiVersion: API_VERSION,
		...(googleAuthOptions ? { googleAuthOptions } : {}),
		httpOptions: buildHttpOptions(model, optionsHeaders, timeoutMs),
	});
}

// api key

function createClientWithApiKey(
	model: Model<"google-vertex">,
	apiKey: string,
	optionsHeaders?: ProviderHeaders,
	timeoutMs?: number,
): GoogleGenAI {
	return new GoogleGenAI({
		vertexai: true,
		apiKey,
		apiVersion: API_VERSION,
		httpOptions: buildHttpOptions(model, optionsHeaders, timeoutMs),
	});
}

// http options

function buildHttpOptions(
	model: Model<"google-vertex">,
	optionsHeaders?: ProviderHeaders,
	timeoutMs?: number,
): HttpOptions | undefined {
	const httpOptions: HttpOptions = {};
	const baseUrl = resolveCustomBaseUrl(model.baseUrl);
	const timeout = resolveTimeoutMs(timeoutMs);
	if (timeout !== undefined) httpOptions.timeout = timeout;
	httpOptions.retryOptions = { attempts: GOOGLE_SINGLE_ATTEMPT };
	const headers = buildGoogleHeaders(model, optionsHeaders);

	if (baseUrl) {
		httpOptions.baseUrl = baseUrl;
		httpOptions.baseUrlResourceScope = ResourceScope.COLLECTION;

		if (baseUrlIncludesApiVersion(baseUrl)) httpOptions.apiVersion = "";
	}

	if (headers) httpOptions.headers = headers;

	return Object.keys(httpOptions).length > 0 ? httpOptions : undefined;
}

// base url

function resolveCustomBaseUrl(baseUrl: string): string | undefined {
	const trimmed = baseUrl.trim();
	if (!trimmed) return undefined;
	if (trimmed.includes("{location}")) return undefined;

	return trimmed;
}

// api version

function baseUrlIncludesApiVersion(baseUrl: string): boolean {
	try {
		const url = new URL(baseUrl);
		const parts = url.pathname.split("/");

		return parts.some((part) => /^v\d+(?:beta\d*)?$/.test(part));
	} catch {
		// bad url
		return /(?:^|\/)v\d+(?:beta\d*)?(?:\/|$)/.test(baseUrl);
	}
}

// auth options

function buildGoogleAuthOptions(
	env?: ProviderEnv,
): { keyFilename: string } | undefined {
	const keyFilename = getProviderEnvValue(
		"GOOGLE_APPLICATION_CREDENTIALS",
		env,
	);
	if (!keyFilename) return undefined;

	return { keyFilename };
}

// api key

function resolveApiKey(options?: GoogleVertexOptions): string | undefined {
	const apiKey = options?.apiKey?.trim();
	if (!apiKey) return undefined;
	if (apiKey === GCP_VERTEX_CREDENTIALS_MARKER) return undefined;
	if (isPlaceholderApiKey(apiKey)) return undefined;

	return apiKey;
}

// api key

function isPlaceholderApiKey(apiKey: string): boolean {
	return /^<[^>]+>$/.test(apiKey);
}

// resolve project

function resolveProject(options?: GoogleVertexOptions): string {
	const project =
		options?.project ||
		getProviderEnvValue("GOOGLE_CLOUD_PROJECT", options?.env) ||
		getProviderEnvValue("GCLOUD_PROJECT", options?.env);

	if (!project) {
		throw new Error("Missing project ID");
	}

	return project;
}

// resolve location

function resolveLocation(options?: GoogleVertexOptions): string {
	const location =
		options?.location ||
		getProviderEnvValue("GOOGLE_CLOUD_LOCATION", options?.env);
	if (!location) {
		throw new Error("Missing location");
	}

	return location;
}

// API -------------------------------------------------------------------------

export const stream: StreamFunction<"google-vertex", GoogleVertexOptions> = (
	model: Model<"google-vertex">,
	context: TranscriptContext,
	options?: GoogleVertexOptions,
): ReplyStream => {
	const stream = new ReplyStream();
	const transcript = appendSystemUpdatesAsUser(context);

	void (async () => {
		const output = createEmptyAssistantMessage(model);

		try {
			if (options?.fetch && options.fetch !== globalThis.fetch) {
				throw new Error(CUSTOM_FETCH_MESSAGE);
			}

			const apiKey = resolveApiKey(options);
			const client = apiKey
				? createClientWithApiKey(
						model,
						apiKey,
						options?.headers,
						options?.timeoutMs,
					)
				: createClient(
						model,
						resolveProject(options),
						resolveLocation(options),
						options?.headers,
						options?.env,
						options?.timeoutMs,
					);

			let params = buildGoogleParams(model, transcript, options);

			const nextParams = await options?.onPayload?.(params, model);
			if (nextParams !== undefined)
				params = nextParams as GenerateContentParameters;

			const googleStream = await retryGoogleRequest(
				() => client.models.generateContentStream(params),
				options,
			);

			await consumeGoogleStream({
				googleStream,
				stream,
				output,
				model,
				options,
				pendingMessage: NO_FINISH_REASON,
			});
		} catch (error) {
			stripBlockIndexes(output);
			failStream(
				stream,
				output,
				formatProviderError(normalizeProviderError(error)),
				options?.signal,
			);
		}
	})();

	return stream;
};

export const streamSimple: StreamFunction<
	"google-vertex",
	SimpleStreamOptions
> = (
	model: Model<"google-vertex">,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): ReplyStream => {
	const base = {
		...buildBaseOptions(model, context, options, undefined),
		toolChoice: options?.toolChoice,
	} satisfies GoogleVertexOptions;
	const thinking = googleThinkingOptions(
		model,
		options?.reasoning,
		options?.thinkingBudgets,
	);

	if (!thinking) {
		return stream(model, context, { ...base, thinking: { enabled: false } });
	}

	return stream(model, context, { ...base, thinking });
};
