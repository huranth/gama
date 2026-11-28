// MARKDOWN TRANSFORM ----------------------------------------------------------

import type {
	MarkdownTransformContext,
	MarkdownTransformer,
} from "../../core/ext/types.ts";

// markdown transformers

function applyMarkdownTransformers(
	markdown: string,
	context: MarkdownTransformContext,
	transformers: readonly MarkdownTransformer[],
): string {
	let transformedMarkdown = markdown;
	for (const transformer of transformers) {
		try {
			const transformed = transformer(transformedMarkdown, context);
			if (typeof transformed === "string") {
				transformedMarkdown = transformed;
			}
		} catch {
			// best effort
		}
	}
	return transformedMarkdown;
}

// markdown transform

export function createMarkdownTransform(
	messageType: MarkdownTransformContext["messageType"],
	isStreaming: boolean,
	transformers: readonly MarkdownTransformer[],
): (markdown: string, availableWidth: number) => string {
	return (markdown, availableWidth) =>
		applyMarkdownTransformers(
			markdown,
			{ messageType, isStreaming, availableWidth },
			transformers,
		);
}
