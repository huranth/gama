// AUTH ------------------------------------------------------------------------

import type {
	AgentMessage,
	Runner,
	ThinkingLevel,
} from "@huranth/gama-agent-core";
import type { AuthResult, Model } from "@huranth/gama-ai/compat";
import { streamSimple } from "@huranth/gama-ai/compat";
import {
	AUTH_HEADER_REQUIRES_KEY,
	formatNoApiKeyFoundMessage,
} from "../auth-guidance.ts";
import { isVirtualModel } from "../fake-models.ts";
import type { ModelHub } from "../model-run.ts";
import { convertToLlm } from "../msg.ts";

// request auth

export interface RequestAuth {
	model: Model<any>;
	apiKey?: string;
	headers?: Record<string, string>;
	env?: Record<string, string>;
}

// HELPERS ---------------------------------------------------------------------

function withoutDeletedHeaders(
	headers: Record<string, string | null> | undefined,
): Record<string, string> | undefined {
	return headers
		? Object.fromEntries(
				Object.entries(headers).filter(
					(entry): entry is [string, string] => entry[1] !== null,
				),
			)
		: undefined;
}

// request auth

function toRequestAuth(model: Model<any>, result: AuthResult): RequestAuth {
	const requestModel = result.auth.baseUrl
		? { ...model, baseUrl: result.auth.baseUrl }
		: model;

	return {
		model: requestModel,
		apiKey: result.auth.apiKey,
		headers: withoutDeletedHeaders(result.auth.headers),
		env: result.env,
	};
}

export async function getRequiredRequestAuth(
	modelRuntime: ModelHub,
	model: Model<any>,
	signal?: AbortSignal,
): Promise<RequestAuth> {
	let result: AuthResult | undefined;

	try {
		result = await modelRuntime.getAuth(model, { signal });
	} catch (error) {
		const cause = error instanceof Error ? error.cause : undefined;
		const needsKey =
			cause instanceof Error && cause.message === AUTH_HEADER_REQUIRES_KEY;
		if (needsKey) throw new Error(formatNoApiKeyFoundMessage(model.provider));

		throw error;
	}

	if (!result || (!result.auth.apiKey && !result.auth.headers)) {
		throw new Error(formatNoApiKeyFoundMessage(model.provider));
	}

	return toRequestAuth(model, result);
}

// auth input

export interface SummarizationAuthInput {
	modelRuntime: ModelHub;
	thinkingLevel: ThinkingLevel;
	streamFunction: Runner["streamFunction"];
	messages: AgentMessage[];
}

// request auth

export async function getSummarizationRequestAuth(
	input: SummarizationAuthInput,
	selectedModel: Model<any>,
	signal?: AbortSignal,
): Promise<RequestAuth & { thinkingLevel: ThinkingLevel }> {
	const resolved = isVirtualModel(selectedModel)
		? await input.modelRuntime.resolveModel(
				selectedModel,
				convertToLlm(input.messages),
				{
					reason: "direct",
					thinkingLevel: input.thinkingLevel,
					signal,
				},
			)
		: { model: selectedModel, thinkingLevel: input.thinkingLevel };
	const { model, thinkingLevel } = resolved;

	if (input.streamFunction === streamSimple) {
		return {
			...(await getRequiredRequestAuth(input.modelRuntime, model, signal)),
			thinkingLevel,
		};
	}

	try {
		const result = await input.modelRuntime.getAuth(model, { signal });
		if (!result) return { model, thinkingLevel };

		return { ...toRequestAuth(model, result), thinkingLevel };
	} catch (error) {
		if (signal?.aborted) throw error;

		// no auth
		return { model, thinkingLevel };
	}
}
