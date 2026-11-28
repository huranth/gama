// IMAGES ----------------------------------------------------------------------

import { getImagesApiProvider } from "./images-api-registry.ts";
import type {
	AssistantImages,
	ImageApi,
	ImageModel,
	ImagesContext,
	ProviderImagesOptions,
} from "./types.ts";

// api provider

function resolveImagesApiProvider(api: ImageApi) {
	const provider = getImagesApiProvider(api);

	if (!provider) {
		throw new Error(`No API provider: ${api}`);
	}
	return provider;
}

// generate images

export async function generateImages(
	model: ImageModel<ImageApi>,
	context: ImagesContext,
	options?: ProviderImagesOptions,
): Promise<AssistantImages> {
	const provider = resolveImagesApiProvider(model.api);
	return provider.generateImages(model, context, options);
}
