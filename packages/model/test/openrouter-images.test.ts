// OPENROUTER IMAGES -----------------------------------------------------------

import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateImages } from "../src/images.ts";
import { registerImagesApiProvider } from "../src/images-api-registry.ts";
import type { ImageModel, ImagesContext } from "../src/types.ts";
import { generateImages as generateOpenRouterImages } from "../src/wire/openrouter-images.ts";

// CONSTANTS -------------------------------------------------------------------

const defaultImages = [{ image_url: "data:image/png;base64,ZmFrZS1wbmc=" }];

const mockState = vi.hoisted(() => ({
	lastParams: undefined as unknown,
	lastRequestOptions: undefined as unknown,
	images: [{ image_url: "data:image/png;base64,ZmFrZS1wbmc=" }],
}));

vi.mock("openai", () => {
	class FakeOpenAI {
		chat = {
			completions: {
				create: (params: unknown, requestOptions?: unknown) => {
					mockState.lastParams = params;
					mockState.lastRequestOptions = requestOptions;
					const signal = (
						requestOptions as { signal?: AbortSignal } | undefined
					)?.signal;
					if (signal?.aborted) {
						const error = new Error("Request aborted");
						return {
							withResponse: async () => {
								throw error;
							},
						};
					}
					const response = {
						id: "img-1",
						usage: {
							prompt_tokens: 12,
							completion_tokens: 34,
							prompt_tokens_details: { cached_tokens: 0 },
						},
						choices: [
							{
								message: {
									content: "Here is your image.",
									images: mockState.images,
								},
							},
						],
					};
					const promise = Promise.resolve(response) as Promise<
						typeof response
					> & {
						withResponse: () => Promise<{
							data: typeof response;
							response: { status: number; headers: Headers };
						}>;
					};
					promise.withResponse = async () => ({
						data: response,
						response: { status: 200, headers: new Headers() },
					});
					return promise;
				},
			},
		};
	}

	return { default: FakeOpenAI };
});

describe("openrouter images", () => {
	beforeEach(() => {
		registerImagesApiProvider({
			api: "openrouter-images",
			generateImages: generateOpenRouterImages,
		});
		mockState.lastParams = undefined;
		mockState.lastRequestOptions = undefined;
		mockState.images = defaultImages;
	});

	it("returns text plus images in final output", async () => {
		const model: ImageModel<"openrouter-images"> = {
			type: "image",
			id: "google/gemini-3.1-flash-image-preview",
			name: "Gemini 3.1 Flash Image Preview",
			api: "openrouter-images",
			provider: "openrouter",
			baseUrl: "https://openrouter.ai/api/v1",
			input: ["text", "image"],
			output: ["text", "image"],
			cost: { input: 0.015, output: 0.03, cacheRead: 0, cacheWrite: 0 },
			headers: { "HTTP-Referer": "https://example.com" },
		};
		const context: ImagesContext = {
			input: [{ type: "text", text: "Generate a dog" }],
		};

		const output = await generateImages(model, context, { apiKey: "test" });
		expect(output.stopReason).toBe("stop");
		expect(output.responseId).toBe("img-1");
		expect(output.output[0]).toMatchObject({
			type: "text",
			text: "Here is your image.",
		});
		expect(output.output[1]).toMatchObject({
			type: "image",
			mimeType: "image/png",
			data: "ZmFrZS1wbmc=",
		});

		const params = mockState.lastParams as {
			stream?: boolean;
			modalities?: string[];
			messages?: [{ content?: [{ type: string; text?: string }] }];
		};
		expect(params.stream).toBe(false);
		expect(params.modalities).toEqual(["image", "text"]);
		expect(params.messages?.[0]?.content?.[0]).toMatchObject({
			type: "text",
			text: "Generate a dog",
		});
	});

	it.each([
		["hosted", "https://example.com/cat.png"],
		["malformed", "data:image/png;base64"],
	])("errors when the only image is %s", async (_label, url) => {
		mockState.images = [{ image_url: url }];
		const model: ImageModel<"openrouter-images"> = {
			type: "image",
			id: "black-forest-labs/flux.2-pro",
			name: "FLUX.2 Pro",
			api: "openrouter-images",
			provider: "openrouter",
			baseUrl: "https://openrouter.ai/api/v1",
			input: ["text", "image"],
			output: ["image"],
			cost: { input: 0.015, output: 0.03, cacheRead: 0, cacheWrite: 0 },
		};
		const context: ImagesContext = {
			input: [{ type: "text", text: "Generate a dog" }],
		};

		const output = await generateImages(model, context, { apiKey: "test" });
		expect(output.stopReason).toBe("error");
		expect(output.errorMessage).toContain("No image data");
		expect(output.errorMessage).toContain(url);
	});

	it(
		"returns aborted result without " + "requesting when already aborted",
		async () => {
			const model: ImageModel<"openrouter-images"> = {
				type: "image",
				id: "black-forest-labs/flux.2-pro",
				name: "FLUX.2 Pro",
				api: "openrouter-images",
				provider: "openrouter",
				baseUrl: "https://openrouter.ai/api/v1",
				input: ["text", "image"],
				output: ["image"],
				cost: { input: 0.015, output: 0.03, cacheRead: 0, cacheWrite: 0 },
			};
			const context: ImagesContext = {
				input: [{ type: "text", text: "Generate a dog" }],
			};
			const controller = new AbortController();
			controller.abort();

			const output = await generateImages(model, context, {
				apiKey: "test",
				signal: controller.signal,
			});
			expect(output.stopReason).toBe("aborted");
			expect(output.errorMessage).toBe("Request aborted");
			expect(mockState.lastRequestOptions).toBeUndefined();
		},
	);

	it("generateImages resolves the final assistant images result", async () => {
		const model: ImageModel<"openrouter-images"> = {
			type: "image",
			id: "black-forest-labs/flux.2-pro",
			name: "FLUX.2 Pro",
			api: "openrouter-images",
			provider: "openrouter",
			baseUrl: "https://openrouter.ai/api/v1",
			input: ["text", "image"],
			output: ["image"],
			cost: { input: 0.015, output: 0.03, cacheRead: 0, cacheWrite: 0 },
		};
		const context: ImagesContext = {
			input: [{ type: "text", text: "Generate a dog" }],
		};

		const output = await generateImages(model, context, { apiKey: "test" });
		expect(output.output.some((item) => item.type === "image")).toBe(true);
		expect(
			(mockState.lastParams as { modalities?: string[] }).modalities,
		).toEqual(["image"]);
	});
});
