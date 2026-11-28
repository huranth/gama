// TOOL DEFINITION -------------------------------------------------------------

import type { AgentTool } from "@huranth/gama-agent-core";
import type { ExtensionToolContext, ToolDefinition } from "../ext/types.ts";

// context factory

export type ToolContextFactory = (
	toolCallId: string,
	signal: AbortSignal | undefined,
) => ExtensionToolContext;

// tool definition

export function wrapToolDefinition<TDetails = unknown>(
	definition: ToolDefinition<any, TDetails>,
	ctxFactory?: ToolContextFactory,
): AgentTool<any, TDetails> {
	const { execute: _execute, ...metadata } = definition;

	return {
		...metadata,
		execute: (
			toolCallId,
			params,
			signal,
			onUpdate,
			ctx?: ExtensionToolContext,
		) => {
			const resolved: ExtensionToolContext | undefined =
				ctx ?? ctxFactory?.(toolCallId, signal);

			return definition.execute(
				toolCallId,
				params,
				signal,
				onUpdate,
				resolved as ExtensionToolContext,
			);
		},
	} as AgentTool<any, TDetails>;
}

// agent tool

export function createToolDefinitionFromAgentTool(
	tool: AgentTool<any>,
): ToolDefinition<any, unknown> {
	const metadata = {
		...(tool as AgentTool<any> & Partial<ToolDefinition<any>>),
	};
	delete (metadata as { execute?: unknown }).execute;

	return {
		...metadata,
		name: tool.name,
		label: tool.label,
		description: tool.description,
		parameters: tool.parameters as any,
		execute: async (toolCallId, params, signal, onUpdate) =>
			tool.execute(toolCallId, params, signal, onUpdate),
	} as ToolDefinition<any, unknown>;
}
