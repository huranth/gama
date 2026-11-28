// TOOL ------------------------------------------------------------------------

import type {
	ImageContent,
	TextContent,
	ToolCall,
	ToolResultMessage,
} from "@huranth/gama-ai";
import { validateToolArguments } from "@huranth/gama-ai/utils/validation";
import { type Context, copyJson, type JsonValue } from "@huranth/gama-bus";
import { awaitWithContext } from "@huranth/gama-bus/context";
import { overlap } from "@huranth/gama-bus/delta";
import { errorMessage } from "../errors.ts";
import { AssistantEntry, ToolResultEntry } from "../messages.ts";
import { defineTask } from "../tasks.ts";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	utf8ByteLength,
} from "../truncate.ts";
import type {
	ConversationId,
	EntryId,
	JsonObject,
	Task,
	TaskId,
	TaskOptions,
	TaskRuntime,
	Tx,
	TypedEntry,
} from "../types.ts";
import { assignJson } from "./json.ts";
import {
	clearProgress,
	finishSlot,
	LiveDoc,
	type ToolSlot,
	toolSlot,
} from "./live.ts";
import {
	boundOutput,
	OutputBuffer,
	type OutputLimits,
	Progress,
} from "./output.ts";
import type {
	ToolControl,
	ToolDiagnostic,
	ToolExecutionApi,
	ToolExecutionResult,
	ToolHooks,
	ToolRegistration,
} from "./types.ts";
import { recordUsage } from "./usage.ts";

// task input

export type ToolTaskInput = { assistant: EntryId; callId: string };

// task checkpoint

export type ToolTaskCheckpoint =
	| { phase: "call" }
	| { phase: "execute"; arguments: JsonObject; replay: "safe" | "unsafe" };

// task result

export type ToolTaskResult = { entryId: EntryId; control?: ToolControl };

// TYPES -----------------------------------------------------------------------

type Runtime = TaskRuntime<
	ToolTaskInput,
	ToolTaskCheckpoint,
	ToolTaskResult,
	ToolHooks
>;

// content

type Content = (TextContent | ImageContent)[];

// checked

type Checked = { readonly args: JsonObject } | { readonly error: string };

// reported

type Reported = {
	readonly output: OutputBuffer;
	readonly limits: OutputLimits;
	readonly diagnostics: ToolDiagnostic[];
	details: JsonValue | undefined;
};

// ending

type Ending =
	| { readonly status: "completed" | "aborted" }
	| { readonly status: "failed"; readonly message: string };

// CONSTANTS -------------------------------------------------------------------

const COMPLETED: Ending = { status: "completed" };

// invalid

function invalid(message: string): ToolExecutionResult {
	return harnessError("invalid_arguments", message);
}

// HELPERS ---------------------------------------------------------------------

export function harnessError(
	code: string,
	message: string,
): ToolExecutionResult {
	return {
		content: [],
		isError: true,
		diagnostics: [toolDiagnostic(code, message)],
	};
}

// tool diagnostic

function toolDiagnostic(code: string, message: string): ToolDiagnostic {
	return { severity: "error", code, message };
}

// truncated

function truncated(
	dropped: { readonly droppedLines: number; readonly droppedBytes: number },
	retain?: "head" | "tail",
): ToolDiagnostic {
	const kept =
		retain === undefined
			? ""
			: ` to its ${retain === "head" ? "beginning" : "end"}`;
	return {
		severity: "warn",
		code: "truncated",
		message:
			`Output truncated${kept}: ${dropped.droppedLines} lines, ` +
			`${dropped.droppedBytes} bytes dropped`,
	};
}

// diagnostics

function renderDiagnostics(diagnostics: readonly ToolDiagnostic[]): string {
	const lines = diagnostics.map((diagnostic) => {
		return `[${diagnostic.severity}] ${diagnostic.message}`;
	});
	return `<harness>\n${lines.join("\n")}\n</harness>`;
}

// validate

function validate(
	tool: ToolRegistration,
	call: ToolCall,
	args: JsonObject,
): Checked {
	try {
		return {
			args: validateToolArguments(tool, {
				...call,
				arguments: args,
			}) as JsonObject,
		};
	} catch (error) {
		return { error: errorMessage(error) };
	}
}

// INTERNALS -------------------------------------------------------------------

async function readCall(
	runtime: Runtime,
	input: ToolTaskInput,
	context: Context,
): Promise<ToolCall> {
	const entry = await runtime.entry(AssistantEntry, input.assistant, context);
	const message = entry?.model?.[0];
	const call =
		message?.role === "assistant"
			? message.content.find(
					(content): content is ToolCall =>
						content.type === "toolCall" && content.id === input.callId,
				)
			: undefined;
	if (call === undefined) throw new Error(`Missing call: ${input.callId}`);
	return call;
}

// prepare

function prepare(tool: ToolRegistration, args: JsonObject): Checked {
	if (tool.prepareArguments === undefined) return { args };
	try {
		return { args: tool.prepareArguments(args) as JsonObject };
	} catch (error) {
		return { error: errorMessage(error) };
	}
}

// settle

async function settle(
	runtime: Runtime,
	call: ToolCall,
	ending: Ending,
	build: (slot: Readonly<ToolSlot> | undefined) => ToolExecutionResult,
	context: Context,
): Promise<void> {
	await runtime.commit(async (tx) => {
		const slot = toolSlot(
			await tx.doc(LiveDoc, runtime.conversationId),
			runtime.taskId,
		);
		const result = build(slot);
		const entry = await appendToolResult(
			tx,
			runtime.conversationId,
			call,
			result,
			runtime.now(),
		);
		if (slot !== undefined) finishSlot(slot, entry.id);
		const entryId = entry.id;
		if (ending.status === "aborted")
			return {
				status: "terminal",
				outcome: { status: "aborted", result: { entryId } },
			};
		if (ending.status === "failed") {
			const error = { message: ending.message };
			return {
				status: "terminal",
				outcome: { status: "failed", error, result: { entryId } },
			};
		}
		const control =
			result.control === undefined
				? {}
				: {
						control: copyJson(result.control as JsonValue, {
							omitUndefinedProperties: true,
						}) as ToolControl,
					};
		return {
			status: "terminal",
			outcome: { status: "completed", result: { entryId, ...control } },
		};
	}, context);
}

// from slot

function fromSlot(
	slot: Readonly<ToolSlot> | undefined,
	code: string,
	message: string,
): ToolExecutionResult {
	const diagnostics = [...(slot?.diagnostics ?? [])];
	const droppedBytes = slot?.droppedBytes ?? 0;
	if (droppedBytes > 0)
		diagnostics.push(
			truncated({ droppedBytes, droppedLines: slot?.droppedLines ?? 0 }),
		);
	diagnostics.push(toolDiagnostic(code, message));
	return {
		content:
			slot?.output === undefined || slot.output === ""
				? []
				: [{ type: "text", text: slot.output }],
		isError: true,
		...(slot?.details === undefined ? {} : { details: slot.details }),
		diagnostics,
	};
}

// API -------------------------------------------------------------------------

export async function appendToolResult(
	tx: Tx,
	conversationId: ConversationId,
	call: ToolCall,
	result: ToolExecutionResult,
	timestamp: number,
): Promise<TypedEntry<{ diagnostics: ToolDiagnostic[] }>> {
	const diagnostics = [...(result.diagnostics ?? [])];
	const content: Content = [...(result.content ?? [])];
	if (diagnostics.length > 0)
		content.push({ type: "text", text: renderDiagnostics(diagnostics) });
	const message = {
		role: "toolResult",
		toolCallId: call.id,
		toolName: call.name,
		content,
		...(result.details === undefined ? {} : { details: result.details }),
		...(result.usage === undefined ? {} : { usage: result.usage }),
		isError: result.isError ?? false,
		timestamp,
	} as ToolResultMessage;
	if (result.usage !== undefined)
		await recordUsage(tx, conversationId, "tools", call.name, result.usage);
	return tx.appendEntry(ToolResultEntry, conversationId, {
		model: [message],
		data: { diagnostics },
	});
}

// bound content

function boundContent(
	content: Content,
	limits: OutputLimits,
): { content: Content; droppedBytes: number; droppedLines: number } {
	const texts = content.filter(
		(item): item is TextContent => item.type === "text",
	);
	const bounded = boundOutput(texts.map((item) => item.text).join(""), limits);
	if (bounded.droppedBytes === 0)
		return { content, droppedBytes: 0, droppedLines: 0 };
	const keep = limits.retain === "head" ? texts[0] : texts.at(-1);
	const result: Content = [];
	for (const item of content) {
		if (item.type !== "text") result.push(item);
		else if (item === keep) result.push({ ...item, text: bounded.text });
	}
	return {
		content: result,
		droppedBytes: bounded.droppedBytes,
		droppedLines: bounded.droppedLines,
	};
}

// final result

async function finalResult(
	runtime: Runtime,
	call: ToolCall,
	result: ToolExecutionResult,
	reported: Reported,
	context: Context,
): Promise<ToolExecutionResult> {
	const harness: ToolDiagnostic[] = [];
	const retained =
		result.content === undefined ? reported.output.snapshot() : undefined;
	const content: Content =
		retained === undefined
			? result.content!
			: retained.text === ""
				? []
				: [{ type: "text", text: retained.text }];
	let final: ToolExecutionResult = {
		...result,
		content,
		details: result.details === undefined ? reported.details : result.details,
		diagnostics: [...reported.diagnostics, ...(result.diagnostics ?? [])],
	};
	await runtime.hooks.each("afterTool", async (hook) => {
		final = (await hook(call, final, runtime, context)) ?? final;
	});
	if (
		retained !== undefined &&
		retained.droppedBytes > 0 &&
		final.content === content
	) {
		harness.push(truncated(retained, reported.limits.retain));
	}
	const bounded = boundContent(final.content ?? [], reported.limits);
	if (bounded.droppedBytes > 0)
		harness.push(truncated(bounded, reported.limits.retain));
	return {
		...final,
		content: bounded.content,
		diagnostics: [...(final.diagnostics ?? []), ...harness],
	};
}

// run

async function run(
	runtime: Runtime,
	call: ToolCall,
	tool: ToolRegistration,
	args: JsonObject,
	context: Context,
): Promise<void> {
	const limits: OutputLimits = {
		maxBytes: tool.outputLimits?.maxBytes ?? DEFAULT_MAX_BYTES,
		maxLines: tool.outputLimits?.maxLines ?? DEFAULT_MAX_LINES,
		retain: tool.outputLimits?.retain ?? "head",
	};
	const reported: Reported = {
		output: new OutputBuffer(limits),
		limits,
		diagnostics: [],
		details: undefined,
	};
	const progress = publishProgress(runtime, reported, context);
	let ended = false;
	const assertLive = (): void => {
		if (ended) throw new Error(`Tool settled: ${call.id}`);
	};
	const api: Omit<ToolExecutionApi, "env"> = {
		taskId: runtime.taskId,
		conversationId: runtime.conversationId,
		callId: call.id,
		registry: runtime.registry,
		agent: runtime.agent,
		output: (chunk) => {
			assertLive();
			if (reported.output.push(chunk)) progress.mark();
		},
		diagnostic: (diagnostic) => {
			assertLive();
			reported.diagnostics.push(
				copyJson(diagnostic, {
					omitUndefinedProperties: true,
				}) as ToolDiagnostic,
			);
			progress.mark();
		},
		details: async (value, detailsContext) => {
			assertLive();
			detailsContext.abortSignal?.throwIfAborted();
			reported.details = copyJson(value, { omitUndefinedProperties: true });
			const committed = progress.markAndWait();
			// awaited below
			committed.catch(() => undefined);
			return awaitWithContext(committed, detailsContext);
		},
		commit: async (change, commitContext) => {
			let result: Awaited<ReturnType<typeof change>> | undefined;
			await runtime.commit(async (tx) => {
				result = await change(tx);
				return undefined;
			}, commitContext);
			return result as Awaited<ReturnType<typeof change>>;
		},
		memo: runtime.memo,
		createTask: async <I, S extends { phase: string }, R, H extends object>(
			task: Task<I, S, R, H>,
			input: I,
			options: Omit<TaskOptions, "conversationId">,
			taskContext: Context,
		): Promise<TaskId<R>> => {
			let id: TaskId<R> | undefined;
			await runtime.commit(async (tx) => {
				id = await tx.createTask(task, input, options);
				return undefined;
			}, taskContext);
			return id!;
		},
		getTask: runtime.getTask,
		waitForTask: runtime.waitForTask,
		conversation: runtime.conversation,
		snapshot: runtime.snapshot,
		snapshotAsOf: runtime.snapshotAsOf,
		watchDoc: runtime.watchDoc,
	};

	let result: ToolExecutionResult;
	let ending = COMPLETED;
	try {
		const env = await runtime.env(context);
		result = await tool.execute(args, { ...api, env }, context);
	} catch (error) {
		if (runtime.signal.aborted) {
			ended = true;
			for (const waiter of await progress.stop()) {
				waiter.reject(error);
			}
			throw error;
		}
		result = {
			isError: true,
			diagnostics: [toolDiagnostic("tool_error", errorMessage(error))],
		};
		ending = { status: "failed", message: `Tool ${call.name} threw` };
	}
	ended = true;
	reported.output.end();
	const pending = await progress.stop();
	try {
		const settled = await finalResult(
			runtime,
			call,
			result,
			reported,
			context,
		);
		await settle(runtime, call, ending, () => settled, context);
	} catch (error) {
		for (const waiter of pending) {
			waiter.reject(error);
		}
		throw error;
	}
	for (const waiter of pending) {
		waiter.resolve();
	}
}

// publish progress

function publishProgress(
	runtime: Runtime,
	reported: Reported,
	context: Context,
): Progress {
	let written = {
		text: "",
		details: undefined as JsonValue | undefined,
		diagnostics: 0,
	};
	return new Progress(
		async () => {
			const snapshot = reported.output.snapshot();
			const current = {
				text: snapshot.text,
				details: reported.details,
				diagnostics: reported.diagnostics.length,
			};
			const added = reported.diagnostics.slice(
				written.diagnostics,
				current.diagnostics,
			);
			const detailsChanged = current.details !== written.details;
			let bytes = 0;
			if (snapshot.text !== written.text) {
				const shared = snapshot.text.startsWith(written.text)
					? written.text.length
					: overlap(written.text, snapshot.text, 65_536);
				bytes += utf8ByteLength(snapshot.text.slice(shared));
			}
			if (detailsChanged)
				bytes += utf8ByteLength(JSON.stringify(current.details ?? null));
			if (added.length > 0) bytes += utf8ByteLength(JSON.stringify(added));
			await runtime.commit(async (tx) => {
				const slot = toolSlot(
					await tx.doc(LiveDoc, runtime.conversationId),
					runtime.taskId,
				);
				if (slot === undefined) return undefined;
				if ((slot.output ?? "") !== snapshot.text)
					slot.output = snapshot.text;
				if (snapshot.droppedBytes > 0)
					slot.droppedBytes = snapshot.droppedBytes;
				if (snapshot.droppedLines > 0)
					slot.droppedLines = snapshot.droppedLines;
				if (detailsChanged && current.details !== undefined) {
					assignJson(
						slot as unknown as Record<string, JsonValue>,
						"details",
						current.details,
					);
				}
				if (added.length > 0) {
					if (slot.diagnostics === undefined) slot.diagnostics = [];
					for (const diagnostic of added) {
						slot.diagnostics.push(diagnostic);
					}
				}
				return undefined;
			}, context);
			written = current;
			return bytes;
		},
		(error) => {
			if (!runtime.signal.aborted) runtime.report(error);
		},
	);
}

// TASK ------------------------------------------------------------------------

export const ToolTask = defineTask<
	ToolTaskInput,
	ToolTaskCheckpoint,
	ToolTaskResult,
	ToolHooks
>({
	name: "gama.tool",
	version: 1,
	initial: () => ({ phase: "call" }),
	phases: {
		call: async (task, runtime, context) => {
			const call = await readCall(runtime, task.input, context);
			const tool = (await runtime.agent(context)).tools.find(
				(each) => each.name === call.name,
			);
			if (tool === undefined) {
				const error = harnessError(
					"tool_unavailable",
					`Tool ${call.name} is not available`,
				);
				return settle(runtime, call, COMPLETED, () => error, context);
			}
			const prepared = prepare(tool, call.arguments as JsonObject);
			const checked =
				"error" in prepared
					? prepared
					: validate(tool, call, prepared.args);
			if ("error" in checked)
				return settle(
					runtime,
					call,
					COMPLETED,
					() => invalid(checked.error),
					context,
				);
			let args = checked.args;
			let block: string | undefined;
			await runtime.hooks.each("beforeTool", async (hook) => {
				if (block !== undefined) return;
				try {
					const decision = await hook(
						{ ...call, arguments: args },
						runtime,
						context,
					);
					if (decision?.block !== undefined) block = decision.block;
					else if (decision?.arguments !== undefined)
						args = decision.arguments;
				} catch (error) {
					if (runtime.signal.aborted) throw error;
					block = errorMessage(error);
				}
			});
			if (block !== undefined) {
				const blocked = harnessError(
					"blocked",
					`Tool call blocked: ${block}`,
				);
				return settle(runtime, call, COMPLETED, () => blocked, context);
			}
			const validated = validate(tool, call, args);
			if ("error" in validated)
				return settle(
					runtime,
					call,
					COMPLETED,
					() => invalid(validated.error),
					context,
				);
			const final = validated.args;
			await runtime.commit(async (tx) => {
				const slot = toolSlot(
					await tx.doc(LiveDoc, runtime.conversationId),
					runtime.taskId,
				);
				if (slot !== undefined) slot.status = "running";
				const intent = {
					phase: "execute",
					arguments: final,
					replay: tool.replay ?? "unsafe",
				} as const;
				return { status: "running", checkpoint: intent };
			}, context);
			await run(runtime, call, tool, final, context);
		},
		execute: async (task, runtime, context) => {
			const { arguments: args, replay } = task.state.checkpoint;
			const call = await readCall(runtime, task.input, context);
			const tool = (await runtime.agent(context)).tools.find(
				(each) => each.name === call.name,
			);
			if (replay === "safe" && tool?.replay === "safe") {
				await runtime.commit(async (tx) => {
					const slot = toolSlot(
						await tx.doc(LiveDoc, runtime.conversationId),
						runtime.taskId,
					);
					if (slot !== undefined) clearProgress(slot);
					return undefined;
				}, context);
				return run(runtime, call, tool, args, context);
			}
			const message = `Tool ${call.name} was interrupted and may have partially run`;
			const ending = { status: "failed", message } as const;
			await settle(
				runtime,
				call,
				ending,
				(slot) => fromSlot(slot, "interrupted", message),
				context,
			);
		},
	},
	abort: async (task, runtime, context) => {
		const call = await readCall(runtime, task.input, context);
		const message = `Tool ${call.name} was aborted`;
		await settle(
			runtime,
			call,
			{ status: "aborted" },
			(slot) => fromSlot(slot, "aborted", message),
			context,
		);
	},
});
