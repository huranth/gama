// RUN LOOP --------------------------------------------------------------------

import {
	type AssistantMessage,
	EventStream,
	getCurrentTools,
	getToolStateChanges,
	normalizeContext,
	type ReplyStream,
	type SystemMessage,
	type ToolResultMessage,
	type ToolStateChanges,
	toToolDeclaration,
	validateToolArguments,
} from "@huranth/gama-ai";
import { invalidMessageRole, noMessages } from "./errors.ts";
import {
	ABORTED_TEXT,
	createErrorToolResult,
	createFailureMessage,
	stoppedText,
} from "./messages.ts";
import { getDefaultStreamFn } from "./stream-fn.ts";
import type {
	AgentContext,
	AgentEvent,
	AgentLoopConfig,
	AgentMessage,
	AgentTool,
	AgentToolCall,
	AgentToolCallOutcome,
	AgentToolResult,
	AgentTurnContext,
	AgentTurnDecision,
	PrepareNextTurnContext,
	StreamFn,
	ThinkingLevel,
} from "./types.ts";

// TYPES -----------------------------------------------------------------------

type AgentEventSink = (event: AgentEvent) => Promise<void> | void;

// call batch

type ExecutedToolCallBatch = {
	messages: ToolResultMessage[];
	terminate: boolean;
};

// tool call

type PreparedToolCall = {
	kind: "prepared";
	toolCall: AgentToolCall;
	tool: AgentTool<any>;
	args: unknown;
};

// call outcome

type ImmediateToolCallOutcome = {
	kind: "immediate";
	result: AgentToolResult<any>;
	isError: boolean;
};

// call outcome

type ExecutedToolCallOutcome = {
	result: AgentToolResult<any>;
	isError: boolean;
};

// call outcome

type FinalizedToolCallOutcome = AgentToolCallOutcome;

// call hooks

type ToolCallHooks = Pick<AgentLoopConfig, "beforeToolCall" | "afterToolCall">;

// update sink

type ToolUpdateSink = (
	partialResult: AgentToolResult<any>,
) => Promise<void> | void;

// call entry

type FinalizedToolCallEntry =
	| FinalizedToolCallOutcome
	| (() => Promise<FinalizedToolCallOutcome>);

// call options

export interface RunToolCallOptions extends ToolCallHooks {
	tools: readonly AgentTool<any>[];
	assistantMessage: AssistantMessage;
	context: AgentContext;
	signal?: AbortSignal;
	onUpdate?: ToolUpdateSink;
}

// CONSTANTS -------------------------------------------------------------------

const NO_CHANGES: ToolStateChanges = { toolsAdded: [], toolsRemoved: [] };

// ENTRY POINTS ----------------------------------------------------------------

export function agentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	return openStream(
		(emit) => runAgentLoop(prompts, context, config, emit, signal, streamFn),
		config,
		signal,
	);
}

// STREAMS ---------------------------------------------------------------------

function openStream(
	start: (emit: AgentEventSink) => Promise<AgentMessage[]>,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
): EventStream<AgentEvent, AgentMessage[]> {
	const stream = createAgentStream();
	const emitted: AgentMessage[] = [];

	void start(async (event) => {
		if (event.type === "message_end") emitted.push(event.message);
		stream.push(event);
	}).then(
		(messages) => {
			stream.end(messages);
		},
		(error) => {
			const reason = error instanceof Error ? error.message : String(error);
			const failure = createFailureMessage(
				config.model,
				null,
				reason,
				signal?.aborted === true,
			);

			pushFailureEvents(stream, failure, emitted);
			stream.end([...emitted, failure]);
		},
	);

	return stream;
}

// agent stream

function createAgentStream(): EventStream<AgentEvent, AgentMessage[]> {
	return new EventStream<AgentEvent, AgentMessage[]>(
		(event: AgentEvent) => event.type === "agent_end",
		(event: AgentEvent) => (event.type === "agent_end" ? event.messages : []),
	);
}

// HELPERS ---------------------------------------------------------------------

function withToolChanges(
	message: SystemMessage,
	{ toolsAdded, toolsRemoved }: ToolStateChanges,
): SystemMessage {
	const { toolsAdded: _added, toolsRemoved: _removed, ...rest } = message;
	return {
		...rest,
		...(toolsAdded.length > 0 ? { toolsAdded } : {}),
		...(toolsRemoved.length > 0 ? { toolsRemoved } : {}),
	};
}

// execution update

function emitToolExecutionUpdate(
	toolCall: AgentToolCall,
	emit: AgentEventSink,
): ToolUpdateSink {
	return (partialResult) =>
		emit({
			type: "tool_execution_update",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			args: toolCall.arguments,
			partialResult,
		});
}

// abort outcome

function abortOutcome(): ImmediateToolCallOutcome {
	return {
		kind: "immediate",
		result: createErrorToolResult(ABORTED_TEXT),
		isError: true,
	};
}

// aborted finalized

function abortedFinalized(toolCall: AgentToolCall): FinalizedToolCallOutcome {
	return {
		toolCall,
		result: createErrorToolResult(ABORTED_TEXT),
		isError: true,
	};
}

// resolve reasoning

function resolveReasoning(
	level: ThinkingLevel | undefined,
	fallback: Exclude<ThinkingLevel, "off"> | undefined,
): Exclude<ThinkingLevel, "off"> | undefined {
	if (level === undefined) {
		return fallback;
	}

	if (level === "off") {
		return undefined;
	}

	return level;
}

// execution end

async function emitToolExecutionEnd(
	finalized: FinalizedToolCallOutcome,
	emit: AgentEventSink,
): Promise<void> {
	await emit({
		type: "tool_execution_end",
		toolCallId: finalized.toolCall.id,
		toolName: finalized.toolCall.name,
		result: finalized.result,
		isError: finalized.isError,
	});
}

// result message

async function emitToolResultMessage(
	toolResultMessage: ToolResultMessage,
	emit: AgentEventSink,
): Promise<void> {
	await emit({ type: "message_start", message: toolResultMessage });
	await emit({ type: "message_end", message: toolResultMessage });
}

// failure events

function pushFailureEvents(
	stream: EventStream<AgentEvent, AgentMessage[]>,
	failure: AssistantMessage,
	messages: AgentMessage[],
): void {
	stream.push({ type: "message_start", message: failure });
	stream.push({ type: "message_end", message: failure });
	stream.push({ type: "turn_end", message: failure, toolResults: [] });
	stream.push({ type: "agent_end", messages: [...messages, failure] });
}

// tool batch

function shouldTerminateToolBatch(
	finalizedCalls: FinalizedToolCallOutcome[],
): boolean {
	return (
		finalizedCalls.length > 0 &&
		finalizedCalls.every((finalized) => finalized.result.terminate === true)
	);
}

// result message

function createToolResultMessage(
	finalized: FinalizedToolCallOutcome,
): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: finalized.toolCall.id,
		toolName: finalized.toolCall.name,
		content: finalized.result.content ?? [],
		details: finalized.result.details,
		usage: finalized.result.usage,
		isError: finalized.isError,
		timestamp: Date.now(),
	};
}

// FAILURES --------------------------------------------------------------------

async function failToolCalls(
	toolCalls: AgentToolCall[],
	reason: (toolCall: AgentToolCall) => string,
	emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
	const messages: ToolResultMessage[] = [];
	for (const toolCall of toolCalls) {
		await emit({
			type: "tool_execution_start",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			args: toolCall.arguments,
		});
		const finalized: FinalizedToolCallOutcome = {
			toolCall,
			result: createErrorToolResult(reason(toolCall)),
			isError: true,
		};
		await emitToolExecutionEnd(finalized, emit);
		const toolResultMessage = createToolResultMessage(finalized);
		await emitToolResultMessage(toolResultMessage, emit);
		messages.push(toolResultMessage);
	}

	return { messages, terminate: false };
}

// truncated message

function failToolCallsFromTruncatedMessage(
	toolCalls: AgentToolCall[],
	emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
	return failToolCalls(
		toolCalls,
		(toolCall) =>
			`The tool call ${toolCall.name} did not run because the response hit ` +
			`the output ` +
			"token limit, so its arguments may be truncated, re-issue it with " +
			"complete arguments",
		emit,
	);
}

// stopped message

function failToolCallsFromStoppedMessage(
	message: AssistantMessage,
	emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
	const stopped = stoppedText(message.stopReason === "aborted");
	return failToolCalls(
		message.content.filter((content) => content.type === "toolCall"),
		(toolCall) =>
			`The tool call ${toolCall.name} did not run because the run ` +
			`${stopped} first`,
		emit,
	);
}

// CONTINUATION ----------------------------------------------------------------

function assertContinuable(context: AgentContext): void {
	if (context.messages.length === 0) {
		throw noMessages();
	}

	if (context.messages[context.messages.length - 1].role === "assistant") {
		throw invalidMessageRole();
	}
}

// GUARDS ----------------------------------------------------------------------

async function finishTurnSafely(
	config: AgentLoopConfig,
	turn: AgentTurnContext,
	signal: AbortSignal | undefined,
	// biome-ignore lint/suspicious/noConfusingVoidType: FinishTurn can return void
): Promise<AgentTurnDecision | void> {
	try {
		return await config.finishTurn?.(turn, signal);
	} catch (error) {
		console.warn("finishTurn hook failed:", error);
	}
}

// TOOL CALLS ------------------------------------------------------------------

async function executeToolCalls(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
	const toolCalls = assistantMessage.content.filter(
		(c) => c.type === "toolCall",
	);

	const hasSequentialToolCall = toolCalls.some((tc) => {
		const tool = currentContext.tools?.find(
			(candidate) => candidate.name === tc.name,
		);

		return tool?.executionMode === "sequential";
	});

	if (config.toolExecution === "sequential" || hasSequentialToolCall) {
		return executeToolCallsSequential(
			currentContext,
			assistantMessage,
			toolCalls,
			config,
			signal,
			emit,
		);
	}

	return executeToolCallsParallel(
		currentContext,
		assistantMessage,
		toolCalls,
		config,
		signal,
		emit,
	);
}

// API -------------------------------------------------------------------------

export async function runToolCall(
	toolCall: AgentToolCall,
	options: RunToolCallOptions,
): Promise<AgentToolCallOutcome> {
	const { assistantMessage, context, signal } = options;

	const preparation = await prepareToolCall(
		context,
		assistantMessage,
		toolCall,
		options,
		signal,
		options.tools,
	);

	if (preparation.kind === "immediate") {
		return {
			toolCall,
			result: preparation.result,
			isError: preparation.isError,
		};
	}

	if (signal?.aborted) {
		return abortedFinalized(toolCall);
	}

	const executed = await executePreparedToolCall(
		preparation,
		signal,
		options.onUpdate ?? (() => {}),
	);

	return finalizeExecutedToolCall(
		context,
		assistantMessage,
		preparation,
		executed,
		options,
		signal,
	);
}

// loop continue

export function agentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	assertContinuable(context);

	return openStream(
		(emit) => runAgentLoopContinue(context, config, emit, signal, streamFn),
		config,
		signal,
	);
}

// DISPATCH --------------------------------------------------------------------

async function executeToolCallsSequential(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	toolCalls: AgentToolCall[],
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
	const finalizedCalls: FinalizedToolCallOutcome[] = [];
	const messages: ToolResultMessage[] = [];

	for (const toolCall of toolCalls) {
		await emit({
			type: "tool_execution_start",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			args: toolCall.arguments,
		});

		const preparation = await prepareToolCall(
			currentContext,
			assistantMessage,
			toolCall,
			config,
			signal,
		);
		let finalized: FinalizedToolCallOutcome;
		if (preparation.kind === "immediate") {
			finalized = {
				toolCall,
				result: preparation.result,
				isError: preparation.isError,
			};
		} else if (signal?.aborted) {
			finalized = abortedFinalized(toolCall);
		} else {
			const executed = await executePreparedToolCall(
				preparation,
				signal,
				emitToolExecutionUpdate(toolCall, emit),
			);
			finalized = await finalizeExecutedToolCall(
				currentContext,
				assistantMessage,
				preparation,
				executed,
				config,
				signal,
			);
		}

		await emitToolExecutionEnd(finalized, emit);
		const toolResultMessage = createToolResultMessage(finalized);
		await emitToolResultMessage(toolResultMessage, emit);
		finalizedCalls.push(finalized);
		messages.push(toolResultMessage);
	}

	return {
		messages,
		terminate: shouldTerminateToolBatch(finalizedCalls),
	};
}

// call arguments

function prepareToolCallArguments(
	tool: AgentTool<any>,
	toolCall: AgentToolCall,
): AgentToolCall {
	if (!tool.prepareArguments) {
		return toolCall;
	}

	const preparedArguments = tool.prepareArguments(toolCall.arguments);
	if (preparedArguments === toolCall.arguments) {
		return toolCall;
	}

	return {
		...toolCall,
		arguments: preparedArguments as Record<string, any>,
	};
}

// tool call

async function executePreparedToolCall(
	prepared: PreparedToolCall,
	signal: AbortSignal | undefined,
	onUpdate: ToolUpdateSink,
): Promise<ExecutedToolCallOutcome> {
	const updateEvents: Promise<void>[] = [];
	let acceptingUpdates = true;

	try {
		const result = await prepared.tool.execute(
			prepared.toolCall.id,
			prepared.args as never,
			signal,
			(partialResult) => {
				if (!acceptingUpdates || signal?.aborted) {
					return;
				}

				try {
					updateEvents.push(Promise.resolve(onUpdate(partialResult)));
				} catch {
					// best effort
				}
			},
		);
		acceptingUpdates = false;
		await Promise.allSettled(updateEvents);
		return { result, isError: result.isError === true };
	} catch (error) {
		acceptingUpdates = false;
		await Promise.allSettled(updateEvents);
		return {
			result: createErrorToolResult(
				error instanceof Error ? error.message : String(error),
			),
			isError: true,
		};
	} finally {
		acceptingUpdates = false;
	}
}

// CONTINUATION ----------------------------------------------------------------

export async function runAgentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	assertContinuable(context);

	const newMessages: AgentMessage[] = [];
	const currentContext: AgentContext = {
		...context,
		messages: [...context.messages],
	};

	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });

	await runLoop(
		currentContext,
		newMessages,
		config,
		signal,
		emit,
		streamFn ?? getDefaultStreamFn(),
	);
	return newMessages;
}

// calls parallel

async function executeToolCallsParallel(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	toolCalls: AgentToolCall[],
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
	const finalizedCalls: FinalizedToolCallEntry[] = [];

	for (const toolCall of toolCalls) {
		await emit({
			type: "tool_execution_start",
			toolCallId: toolCall.id,
			toolName: toolCall.name,
			args: toolCall.arguments,
		});

		const preparation = await prepareToolCall(
			currentContext,
			assistantMessage,
			toolCall,
			config,
			signal,
		);
		if (preparation.kind === "immediate") {
			const finalized = {
				toolCall,
				result: preparation.result,
				isError: preparation.isError,
			} satisfies FinalizedToolCallOutcome;
			await emitToolExecutionEnd(finalized, emit);
			finalizedCalls.push(finalized);
			continue;
		}

		finalizedCalls.push(async () => {
			if (signal?.aborted) {
				const finalized = abortedFinalized(toolCall);
				await emitToolExecutionEnd(finalized, emit);

				return finalized;
			}

			const executed = await executePreparedToolCall(
				preparation,
				signal,
				emitToolExecutionUpdate(toolCall, emit),
			);
			const finalized = await finalizeExecutedToolCall(
				currentContext,
				assistantMessage,
				preparation,
				executed,
				config,
				signal,
			);
			await emitToolExecutionEnd(finalized, emit);
			return finalized;
		});
	}

	const orderedFinalizedCalls = await Promise.all(
		finalizedCalls.map((entry) =>
			typeof entry === "function" ? entry() : Promise.resolve(entry),
		),
	);
	const messages: ToolResultMessage[] = [];
	for (const finalized of orderedFinalizedCalls) {
		const toolResultMessage = createToolResultMessage(finalized);
		await emitToolResultMessage(toolResultMessage, emit);
		messages.push(toolResultMessage);
	}

	return {
		messages,
		terminate: shouldTerminateToolBatch(orderedFinalizedCalls),
	};
}

// STREAMING -------------------------------------------------------------------

function observeStreamResult(response: ReplyStream): void {
	void response.result().catch(() => undefined);
}

// assistant response

async function streamAssistantResponse(
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	streamFunction: StreamFn,
	deliverQueuedInput = false,
): Promise<AssistantMessage> {
	let messages = context.messages;
	if (config.transformContext) {
		messages = await config.transformContext(messages, signal);
	}

	const llmMessages = await config.convertToLlm(messages);

	const llmContext = normalizeContext({ messages: llmMessages });

	const resolvedApiKey =
		(config.getApiKey
			? await config.getApiKey(config.model.provider)
			: undefined) || config.apiKey;

	let partialMessage: AssistantMessage | null = null;
	let addedPartial = false;
	const commitMessage = async (
		finalMessage: AssistantMessage,
	): Promise<AssistantMessage> => {
		if (addedPartial) {
			context.messages[context.messages.length - 1] = finalMessage;
		} else {
			context.messages.push(finalMessage);
			await emit({ type: "message_start", message: { ...finalMessage } });
		}
		await emit({ type: "message_end", message: finalMessage });
		return finalMessage;
	};

	if (signal?.aborted && !deliverQueuedInput) {
		return commitMessage(
			createFailureMessage(config.model, null, ABORTED_TEXT, true),
		);
	}

	const response = await streamFunction(config.model, llmContext, {
		...config,
		apiKey: resolvedApiKey,
		signal,
	});
	const result = async () =>
		Object.assign(await response.result(), {
			thinkingLevel: config.reasoning ?? "off",
		});

	try {
		for await (const event of response) {
			switch (event.type) {
				case "start":
					partialMessage = event.partial;
					context.messages.push(partialMessage);
					addedPartial = true;
					await emit({
						type: "message_start",
						message: { ...partialMessage },
					});
					break;

				case "text_start":
				case "text_delta":
				case "text_end":
				case "thinking_start":
				case "thinking_delta":
				case "thinking_end":
				case "toolcall_start":
				case "toolcall_delta":
				case "toolcall_end":
					if (partialMessage) {
						partialMessage = event.partial;
						context.messages[context.messages.length - 1] =
							partialMessage;
						await emit({
							type: "message_update",
							assistantMessageEvent: event,
							message: { ...partialMessage },
						});
					}
					break;

				case "done":
				case "error": {
					const finalMessage = await result();
					return commitMessage(finalMessage);
				}
			}
		}
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		observeStreamResult(response);
		return commitMessage(
			createFailureMessage(
				config.model,
				partialMessage,
				reason,
				signal?.aborted === true,
			),
		);
	}

	observeStreamResult(response);
	return commitMessage(
		createFailureMessage(
			config.model,
			partialMessage,
			"The model stream ended before the final message",
			signal?.aborted === true,
		),
	);
}

// FINALIZE --------------------------------------------------------------------

function declareToolChanges(
	context: AgentContext,
	pendingMessages: AgentMessage[],
): AgentMessage[] {
	let systemIndex = -1;
	for (let i = pendingMessages.length - 1; i >= 0; i--) {
		if (pendingMessages[i].role === "system") {
			systemIndex = i;
			break;
		}
	}

	const pending = pendingMessages[systemIndex] as SystemMessage | undefined;
	const baseline = pending
		? pendingMessages.map((message, index) =>
				index === systemIndex
					? withToolChanges(pending, NO_CHANGES)
					: message,
			)
		: pendingMessages;
	const changes = getToolStateChanges(
		getCurrentTools([...context.messages, ...baseline]),
		(context.tools ?? []).map(toToolDeclaration),
	);
	const unchanged =
		changes.toolsAdded.length === 0 && changes.toolsRemoved.length === 0;

	if (pending) {
		if (
			unchanged &&
			!pending.toolsAdded?.length &&
			!pending.toolsRemoved?.length
		)
			return pendingMessages;
		return baseline.map((message, index) =>
			index === systemIndex ? withToolChanges(pending, changes) : message,
		);
	}

	if (unchanged) return pendingMessages;
	const update = withToolChanges(
		{ role: "system", content: "", timestamp: Date.now() },
		changes,
	);
	const insertIndex = pendingMessages.findIndex(
		(message) => message.role !== "system",
	);
	const index = insertIndex === -1 ? pendingMessages.length : insertIndex;
	return [
		...pendingMessages.slice(0, index),
		update,
		...pendingMessages.slice(index),
	];
}

// tool call

async function finalizeExecutedToolCall(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	prepared: PreparedToolCall,
	executed: ExecutedToolCallOutcome,
	config: ToolCallHooks,
	signal: AbortSignal | undefined,
): Promise<FinalizedToolCallOutcome> {
	let result = executed.result;
	let isError = executed.isError;

	if (config.afterToolCall) {
		try {
			const afterResult = await config.afterToolCall(
				{
					assistantMessage,
					toolCall: prepared.toolCall,
					args: prepared.args,
					result,
					isError,
					context: currentContext,
				},
				signal,
			);
			if (afterResult) {
				const structuredContent =
					afterResult.structuredContent ??
					(afterResult.content ? undefined : result.structuredContent);
				result = {
					...result,
					content: afterResult.content ?? result.content,
					details: afterResult.details ?? result.details,
					usage: afterResult.usage ?? result.usage,
					terminate: afterResult.terminate ?? result.terminate,
				};
				if (structuredContent === undefined)
					delete result.structuredContent;
				else result.structuredContent = structuredContent;
				isError = afterResult.isError ?? isError;
			}
		} catch (error) {
			result = createErrorToolResult(
				error instanceof Error ? error.message : String(error),
			);
			isError = true;
		}
	}

	return {
		toolCall: prepared.toolCall,
		result,
		isError,
	};
}

// tool call

async function prepareToolCall(
	currentContext: AgentContext,
	assistantMessage: AssistantMessage,
	toolCall: AgentToolCall,
	config: ToolCallHooks,
	signal: AbortSignal | undefined,
	tools: readonly AgentTool<any>[] = currentContext.tools ?? [],
): Promise<PreparedToolCall | ImmediateToolCallOutcome> {
	if (signal?.aborted) {
		return abortOutcome();
	}

	const tool = tools.find((t) => t.name === toolCall.name);
	if (!tool) {
		return {
			kind: "immediate",
			result: createErrorToolResult(
				`Could not find the tool ${toolCall.name}, it is not available`,
			),
			isError: true,
		};
	}

	try {
		const preparedToolCall = prepareToolCallArguments(tool, toolCall);
		const validatedArgs = validateToolArguments(tool, preparedToolCall);
		if (config.beforeToolCall) {
			const beforeResult = await config.beforeToolCall(
				{
					assistantMessage,
					toolCall,
					args: validatedArgs,
					context: currentContext,
				},
				signal,
			);
			if (signal?.aborted) {
				return abortOutcome();
			}

			if (beforeResult?.block) {
				const result = createErrorToolResult(
					beforeResult.reason || "The tool call was blocked",
				);
				if (beforeResult.terminate === true) {
					result.terminate = true;
				}
				return {
					kind: "immediate",
					result,
					isError: true,
				};
			}
		}
		if (signal?.aborted) {
			return abortOutcome();
		}

		return {
			kind: "prepared",
			toolCall,
			tool,
			args: validatedArgs,
		};
	} catch (error) {
		return {
			kind: "immediate",
			result: createErrorToolResult(
				error instanceof Error ? error.message : String(error),
			),
			isError: true,
		};
	}
}

// INTERNALS -------------------------------------------------------------------

async function runLoop(
	initialContext: AgentContext,
	newMessages: AgentMessage[],
	initialConfig: AgentLoopConfig,
	signal: AbortSignal | undefined,
	emit: AgentEventSink,
	streamFunction: StreamFn,
): Promise<void> {
	let currentContext = initialContext;
	let config = initialConfig;
	let lastCompletedTurn: PrepareNextTurnContext | undefined;
	let explicitContinuation = false;
	let pendingMessages: AgentMessage[] =
		(await config.getSteeringMessages?.()) || [];

	while (true) {
		let hasMoreToolCalls = true;

		while (hasMoreToolCalls || pendingMessages.length > 0) {
			let preparedMessages: AgentMessage[] = [];
			if (lastCompletedTurn) {
				const nextTurnSnapshot =
					await config.prepareNextTurn?.(lastCompletedTurn);
				if (nextTurnSnapshot) {
					currentContext = nextTurnSnapshot.context ?? currentContext;
					preparedMessages = nextTurnSnapshot.messages ?? [];
					config = {
						...config,
						model: nextTurnSnapshot.model ?? config.model,
						reasoning: resolveReasoning(
							nextTurnSnapshot.thinkingLevel,
							config.reasoning,
						),
					};
				}
				if (pendingMessages.length === 0) {
					pendingMessages = (await config.getSteeringMessages?.()) || [];
				}
				await emit({ type: "turn_start" });
			}

			const hasQueuedInput =
				preparedMessages.length > 0 || pendingMessages.length > 0;

			for (const message of declareToolChanges(currentContext, [
				...preparedMessages,
				...pendingMessages,
			])) {
				await emit({ type: "message_start", message });
				await emit({ type: "message_end", message });
				currentContext.messages.push(message);
				newMessages.push(message);
			}
			pendingMessages = [];

			const requestUpdate = await config.prepareRequest?.(
				{
					context: currentContext,
					model: config.model,
					thinkingLevel: config.reasoning ?? "off",
				},
				signal,
			);
			if (requestUpdate) {
				currentContext = requestUpdate.context ?? currentContext;
				config = {
					...config,
					model: requestUpdate.model ?? config.model,
					reasoning: resolveReasoning(
						requestUpdate.thinkingLevel,
						config.reasoning,
					),
				};
			}

			if (signal?.aborted && !hasQueuedInput) {
				const message = createFailureMessage(
					config.model,
					null,
					ABORTED_TEXT,
					true,
				);
				await emit({ type: "message_start", message });
				await emit({ type: "message_end", message });
				currentContext.messages.push(message);
				newMessages.push(message);
				lastCompletedTurn = {
					message,
					toolResults: [],
					context: currentContext,
					newMessages,
				};
				await finishTurnSafely(config, lastCompletedTurn, signal);
				await emit({ type: "turn_end", message, toolResults: [] });
				await emit({ type: "agent_end", messages: newMessages });
				return;
			}

			const message = await streamAssistantResponse(
				currentContext,
				config,
				signal,
				emit,
				streamFunction,
				hasQueuedInput,
			);
			newMessages.push(message);

			if (
				message.stopReason === "error" ||
				message.stopReason === "aborted"
			) {
				const stoppedToolBatch = await failToolCallsFromStoppedMessage(
					message,
					emit,
				);
				for (const result of stoppedToolBatch.messages) {
					currentContext.messages.push(result);
					newMessages.push(result);
				}
				lastCompletedTurn = {
					message,
					toolResults: stoppedToolBatch.messages,
					context: currentContext,
					newMessages,
				};
				await finishTurnSafely(config, lastCompletedTurn, signal);
				await emit({
					type: "turn_end",
					message,
					toolResults: stoppedToolBatch.messages,
				});
				await emit({ type: "agent_end", messages: newMessages });
				return;
			}

			const toolCalls = message.content.filter((c) => c.type === "toolCall");

			const toolResults: ToolResultMessage[] = [];
			hasMoreToolCalls = false;
			if (toolCalls.length > 0) {
				const executedToolBatch =
					message.stopReason === "length"
						? await failToolCallsFromTruncatedMessage(toolCalls, emit)
						: await executeToolCalls(
								currentContext,
								message,
								config,
								signal,
								emit,
							);
				toolResults.push(...executedToolBatch.messages);
				hasMoreToolCalls = !executedToolBatch.terminate;

				for (const result of toolResults) {
					currentContext.messages.push(result);
					newMessages.push(result);
				}
			}

			lastCompletedTurn = {
				message,
				toolResults,
				context: currentContext,
				newMessages,
			};
			const decision = await finishTurnSafely(
				config,
				lastCompletedTurn,
				signal,
			);
			await emit({ type: "turn_end", message, toolResults });

			if (decision?.action === "end") {
				await emit({ type: "agent_end", messages: newMessages });
				return;
			}

			explicitContinuation = decision?.action === "continue";
			pendingMessages = (await config.getSteeringMessages?.()) || [];
			if (hasMoreToolCalls || pendingMessages.length > 0) {
				explicitContinuation = false;
			}
		}

		const followUpMessages = (await config.getFollowUpMessages?.()) || [];
		if (followUpMessages.length > 0) {
			explicitContinuation = false;
			pendingMessages = followUpMessages;
			continue;
		}

		if (explicitContinuation) {
			explicitContinuation = false;
			continue;
		}

		break;
	}

	await emit({ type: "agent_end", messages: newMessages });
}

// ENTRY -----------------------------------------------------------------------

export async function runAgentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	const initialMessages = declareToolChanges(context, prompts);
	const newMessages: AgentMessage[] = [...initialMessages];
	const currentContext: AgentContext = {
		...context,
		messages: [...context.messages, ...initialMessages],
	};

	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });
	for (const message of initialMessages) {
		await emit({ type: "message_start", message });
		await emit({ type: "message_end", message });
	}

	await runLoop(
		currentContext,
		newMessages,
		config,
		signal,
		emit,
		streamFn ?? getDefaultStreamFn(),
	);
	return newMessages;
}
