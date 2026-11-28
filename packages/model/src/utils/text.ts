// TEXT ------------------------------------------------------------------------

import type {
	ImageContent,
	SystemMessage,
	TextContent,
	ThinkingContent,
	ToolCall,
} from "../types.ts";

// content

type Content = TextContent | ImageContent | ThinkingContent | ToolCall;

// image text

export const ATTACHED_IMAGE_TEXT = "(see attached image)";

// no output

export const NO_TOOL_OUTPUT_TEXT = "(no tool output)";

// no image

export const NON_VISION_IMAGE_TEXT =
	"(image omitted: model does not support images)";

// content text

export function contentText(
	content: string | readonly Content[],
	separator = "\n",
): string {
	if (typeof content === "string") {
		return content;
	}

	return content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join(separator);
}

// data url

export function toDataUrl(mimeType: string, data: string): string {
	return `data:${mimeType};base64,${data}`;
}

// message text

export function getSystemMessageText(message: SystemMessage): string {
	const parts = [contentText(message.content)];
	for (const text of Object.values(message.sections ?? {})) {
		if (text !== null) parts.push(text);
	}
	return parts.filter((part) => part.length > 0).join("\n\n");
}

// message update

export function renderSystemMessageUpdate(message: SystemMessage): string {
	const parts: string[] = [];
	const text = contentText(message.content);
	if (text.length > 0) parts.push(text);
	for (const [name, value] of Object.entries(message.sections ?? {})) {
		if (value === null) {
			parts.push(`Removed system prompt section "${name}".`);
			continue;
		}
		parts.push(`Updated system prompt section "${name}":\n\n${value}`);
	}
	return parts.join("\n\n");
}
