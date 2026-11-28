// TOOL TEXT -------------------------------------------------------------------

import type { AgentToolResult } from "@huranth/gama-agent-core";
import type { TextContent } from "@huranth/gama-ai";

// text of

export function toolResultText(result: AgentToolResult<unknown>): string {
	return (result.content ?? [])
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}
