// OPENROUTER IMAGES -----------------------------------------------------------

import OpenAI from "openai";
import type {
	ChatCompletion,
	ChatCompletionContentPart,
	ChatCompletionContentPartImage,
	ChatCompletionContentPartText,
	ChatCompletionCreateParamsNonStreaming,
} from "openai/resources/chat/completions.js";
import { calculateCost } from "../registry.ts";
import type {
	AssistantImages,
	ImageApi,
	ImageContent,
	ImageModel,
	ImagesContext,
	ImagesFunction,
	ImagesOptions,
	ProviderHeaders,
	TextContent,
	Usage,
} from "../types.ts";
import {
	formatProviderError,
	MAX_PROVIDER_ERROR_BODY_CHARS,
	normalizeProviderError,
	requireApiKey,
	safeJsonStringify,
	truncateErrorText,
} from "../utils/error-body.ts";
import { headersToRecord, providerHeadersToRecord } from "../utils/headers.ts";
import { retryProviderRequest } from "../utils/provider-retry.ts";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.ts";
import { toDataUrl } from "../utils/text.ts";
import { buildRequestOptions } from "./shared-stream.ts";

// CONSTANTS -------------------------------------------------------------------

const DATA_URL_PATTERN = /^data:([^;]+);base64,(.+)$/;

// TYPES -----------------------------------------------------------------------

interface OpenRouterGeneratedImage {
	image_url?: string | { url?: string };
}

// generation message

type OpenRouterImageGenerationMessage =
	ChatCompletion["choices"][number]["message"] & {
		images?: OpenRouterGeneratedImage[];
	};

// generation choice

type OpenRouterImageGenerationChoice = ChatCompletion["choices"][number] & {
	message: OpenRouterImageGenerationMessage;
};

// generation response

type OpenRouterImageGenerationResponse = ChatCompletion & {
	choices: OpenRouterImageGenerationChoice[];
};

// images params

type OpenRouterImagesCreateParams = Omit<
	ChatCompletionCreateParamsNonStreaming,
	"modalities"
> & {
	modalities: Array<"image" | "text">;
};

// PARSE -----------------------------------------------------------------------

function createClient(
	model: ImageModel<ImageApi>,
	apiKey: string,
	optionsHeaders?: ProviderHeaders,
	fetch?: typeof globalThis.fetch,
): OpenAI {
	return new OpenAI({
		apiKey,
		baseURL: model.baseUrl,
		dangerouslyAllowBrowser: true,
		fetch,
		defaultHeaders: providerHeadersToRecord({
			...model.headers,
			...optionsHeaders,
		}),
	});
}

// content part

function toContentPart(
	item: TextContent | ImageContent,
): ChatCompletionContentPart {
	if (item.type === "text") {
		return {
			type: "text",
			text: sanitizeSurrogates(item.text),
		} satisfies ChatCompletionContentPartText;
	}

	return {
		type: "image_url",
		image_url: {
			url: toDataUrl(item.mimeType, item.data),
		},
	} satisfies ChatCompletionContentPartImage;
}

// build params

function buildParams(
	model: ImageModel<ImageApi>,
	context: ImagesContext,
): OpenRouterImagesCreateParams {
	const content = context.input.map(toContentPart);

	return {
		model: model.id,
		messages: [
			{
				role: "user" as const,
				content,
			},
		],
		stream: false,
		modalities: model.output.includes("text") ? ["image", "text"] : ["image"],
	};
}

// generated images

function parseGeneratedImages(
	images: OpenRouterGeneratedImage[] | undefined,
): ImageContent[] {
	const result: ImageContent[] = [];

	for (const image of images ?? []) {
		const url =
			typeof image.image_url === "string"
				? image.image_url
				: image.image_url?.url;
		if (!url?.startsWith("data:")) continue;

		const matches = url.match(DATA_URL_PATTERN);
		if (!matches) continue;

		result.push({
			type: "image",
			mimeType: matches[1],
			data: matches[2],
		});
	}

	return result;
}

// describe payload

function describePayload(value: unknown): string {
	return truncateErrorText(
		safeJsonStringify(value),
		MAX_PROVIDER_ERROR_BODY_CHARS,
	);
}

// parse usage

function parseUsage(
	rawUsage: {
		prompt_tokens?: number;
		completion_tokens?: number;
		prompt_tokens_details?: {
			cached_tokens?: number;
			cache_write_tokens?: number;
		};
	},
	model: ImageModel<ImageApi>,
): Usage {
	const promptTokens = rawUsage.prompt_tokens || 0;
	const reportedCachedTokens =
		rawUsage.prompt_tokens_details?.cached_tokens || 0;
	const cacheWriteTokens =
		rawUsage.prompt_tokens_details?.cache_write_tokens || 0;

	const cacheReadTokens = reportedCachedTokens;

	const input = Math.max(0, promptTokens - cacheReadTokens - cacheWriteTokens);
	const output = rawUsage.completion_tokens || 0;

	const usage: Usage = {
		input,
		output,
		cacheRead: cacheReadTokens,
		cacheWrite: cacheWriteTokens,
		totalTokens: input + output + cacheReadTokens + cacheWriteTokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};

	calculateCost(model, usage);

	return usage;
}

// PARTS -----------------------------------------------------------------------

export const generateImages: ImagesFunction<ImagesOptions> = async (
	model: ImageModel<ImageApi>,
	context: ImagesContext,
	options?: ImagesOptions,
) => {
	const output: AssistantImages = {
		api: model.api,
		provider: model.provider,
		model: model.id,
		output: [],
		stopReason: "stop",
		timestamp: Date.now(),
	};

	try {
		const apiKey = requireApiKey(model.provider, options?.apiKey);

		const client = createClient(
			model,
			apiKey,
			options?.headers,
			options?.fetch,
		);
		let params = buildParams(model, context);
		const nextParams = await options?.onPayload?.(params, model);
		if (nextParams !== undefined) params = nextParams as typeof params;

		const requestOptions = buildRequestOptions(options);
		const { data: response, response: rawResponse } =
			await retryProviderRequest(
				() =>
					client.chat.completions
						.create(
							params as unknown as ChatCompletionCreateParamsNonStreaming,
							requestOptions,
						)
						.withResponse(),
				{
					maxRetries: options?.maxRetries,
					maxRetryDelayMs: options?.maxRetryDelayMs,
					signal: options?.signal,
				},
			);
		await options?.onResponse?.(
			{
				status: rawResponse.status,
				headers: headersToRecord(rawResponse.headers),
			},
			model,
		);

		const imageResponse = response as OpenRouterImageGenerationResponse;
		output.responseId = imageResponse.id;
		if (imageResponse.usage)
			output.usage = parseUsage(imageResponse.usage, model);

		const choice = imageResponse.choices?.[0];
		if (!choice) throw new Error("No image returned");

		const images = parseGeneratedImages(choice.message.images);
		if (images.length === 0) {
			const payload = describePayload(choice.message.images);

			throw new Error(`No image data in response: ${payload}`, {
				cause: choice.message.images,
			});
		}

		const content = choice.message.content;
		if (typeof content === "string" && content.length > 0) {
			output.output.push({ type: "text", text: content });
		}

		output.output.push(...images);

		return output;
	} catch (error) {
		output.stopReason = options?.signal?.aborted ? "aborted" : "error";
		output.errorMessage = formatProviderError(normalizeProviderError(error));

		return output;
	}
};
