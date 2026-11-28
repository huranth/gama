// HARNESS SUPPORT -------------------------------------------------------------

import type {
	AssistantMessage,
	Message,
	Models,
	StopReason,
	SystemMessage,
	ToolCall,
	ToolResultMessage,
	UserMessage,
} from "@huranth/gama-ai";
import {
	createModels,
	fauxAssistantMessage,
	fauxText,
	Type,
} from "@huranth/gama-ai";
import type { Context } from "@huranth/gama-bus";
import {
	type AnyTask,
	createRegistry,
	defineExtension,
	defineTool,
	type EntryRecord,
	type Extension,
	Harness,
	type HooksOf,
	hook,
	type PromptSection,
	type Registry,
	type Storage,
	section,
	type ToolRegistration,
	ToolResultEntry,
} from "@huranth/gama-durable";
import { context } from "./session-support.ts";

// tool

export function tool(
	name: string,
	description = `${name} tool`,
): ToolRegistration {
	return defineTool({
		name,
		description,
		parameters: Type.Object({}),
		execute: async () => ({ content: [] }),
	});
}

// open harness

export async function openHarness(
	storage: Storage,
	toolNames: readonly string[] = [],
	options: {
		readonly registry?: Registry;
		readonly onReport?: (error: unknown) => void;
	} = {},
): Promise<{ readonly harness: Harness; readonly registry: Registry }> {
	const registry = options.registry ?? createRegistry();
	if (toolNames.length > 0) {
		registry.install(
			defineExtension({
				name: "tools",
				tools: toolNames.map((name) => tool(name)),
			}),
		);
	}

	const harness = await Harness.open(
		storage,
		{
			models: createModels(),
			registry,
			...(options.onReport === undefined
				? {}
				: { onReport: options.onReport }),
		},
		context,
	);
	return { harness, registry };
}

// user

export function user(text: string): UserMessage {
	return { role: "user", content: text, timestamp: 1 };
}

// assistant

export function assistant(
	text: string,
	options: {
		readonly calls?: readonly string[];
		readonly stopReason?: StopReason;
	} = {},
): AssistantMessage {
	const calls: ToolCall[] = (options.calls ?? []).map((id) => ({
		type: "toolCall",
		id,
		name: `tool-${id}`,
		arguments: {},
	}));
	return {
		role: "assistant",
		content: [{ type: "text", text }, ...calls],
		api: "faux",
		provider: "faux",
		model: "faux",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: options.stopReason ?? (calls.length > 0 ? "toolUse" : "stop"),
		timestamp: 2,
	};
}

// tool result

export function toolResult(
	id: string,
	text = `result ${id}`,
): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: id,
		toolName: `tool-${id}`,
		content: [{ type: "text", text }],
		isError: false,
		timestamp: 3,
	};
}

// system

export function system(sections: Record<string, string | null>): SystemMessage {
	return { role: "system", content: "", sections, timestamp: 4 };
}

// describe message

export function describeMessage(message: Message): string {
	switch (message.role) {
		case "user":
			return `user:${message.content as string}`;
		case "assistant": {
			const text = message.content.find(
				(content) => content.type === "text",
			);
			return `assistant:${text?.type === "text" ? text.text : ""}`;
		}
		case "toolResult": {
			const text = message.content.find(
				(content) => content.type === "text",
			);
			const body = text?.type === "text" ? text.text : "";
			return `result:${message.toolCallId}:${message.isError ? "error" : body}`;
		}
		case "system":
			return `system:${Object.keys(message.sections ?? {}).join(",")}`;
	}
}

// drained

export async function drained(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

// answer

export function answer(text: string): AssistantMessage {
	return fauxAssistantMessage([fauxText(text)]);
}

// with signal

export function withSignal(signal: AbortSignal): Context {
	return { ...context, abortSignal: signal };
}

// results

export function results(entries: readonly EntryRecord[]): ToolResultMessage[] {
	return entries
		.filter((entry) => ToolResultEntry.is(entry))
		.map((entry) => entry.model![0] as ToolResultMessage);
}

// TYPES -----------------------------------------------------------------------

export type Installed = { dispose(): void };

// install one

function installOne<Tool extends ToolRegistration>(
	registry: Registry<Tool>,
	extension: Extension<Tool>,
): Installed {
	registry.install(extension);
	return { dispose: () => registry.uninstall(extension) };
}

// add tool

export function addTool<Tool extends ToolRegistration>(
	registry: Registry<Tool>,
	tool: Tool,
	name = `tool:${tool.name}`,
): Installed {
	return installOne(registry, defineExtension<Tool>({ name, tools: [tool] }));
}

// add task

export function addTask(
	registry: Registry,
	task: AnyTask,
	name = `task:${task.definition.name}`,
): Installed {
	return installOne(registry, defineExtension({ name, tasks: [task] }));
}

let hookExtensions = 0;

// add hooks

export function addHooks<K extends AnyTask>(
	registry: Registry,
	task: K,
	handlers: Partial<HooksOf<K>>,
	name = `hooks:${++hookExtensions}`,
): Installed {
	return installOne(
		registry,
		defineExtension({ name, hooks: [hook(task, handlers)] }),
	);
}

// add section

export function addSection<Tool extends ToolRegistration = ToolRegistration>(
	registry: Registry<Tool>,
	key: string,
	render: PromptSection<Tool>["render"],
	options?: { readonly tag?: boolean },
	name = `section:${key}`,
): Installed {
	return installOne(
		registry,
		defineExtension<Tool>({
			name,
			sections: [section(key, render, options)],
		}),
	);
}

// invalid stream

export function invalidFinalStream(): ReturnType<Models["streamSimple"]> {
	const events = async function* () {
		yield {
			type: "start",
			partial: fauxAssistantMessage("partial", { stopReason: "pending" }),
		};
		await new Promise((resolve) => setTimeout(resolve, 300));
	};
	const final = { ...fauxAssistantMessage("final"), invalid: () => {} };

	return {
		[Symbol.asyncIterator]: events,
		result: async () => final,
	} as unknown as ReturnType<Models["streamSimple"]>;
}
