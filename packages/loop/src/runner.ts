// RUNNER ----------------------------------------------------------------------

import {
	createInitialSystemMessage,
	getCurrentSystemMessage,
	getCurrentSystemPrompt,
	type ImageContent,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type TextContent,
	type ThinkingBudgets,
	type ToolResultMessage,
	type Transport,
	toToolDeclaration,
} from "@huranth/gama-ai";
import {
	agentBusy,
	invalidMessageRole,
	noActiveRun,
	noMessages,
} from "./errors.ts";
import {
	createErrorToolResult,
	createFailureMessage,
	stoppedText,
} from "./messages.ts";
import { runAgentLoop, runAgentLoopContinue } from "./run-loop.ts";
import { getDefaultStreamFn } from "./stream-fn.ts";
import type {
	AfterToolCallContext,
	AfterToolCallResult,
	AgentContext,
	AgentEvent,
	AgentLoopConfig,
	AgentLoopTurnUpdate,
	AgentMessage,
	AgentState,
	AgentTool,
	BeforeToolCallContext,
	BeforeToolCallResult,
	FinishTurn,
	PrepareNextTurnContext,
	PrepareRequest,
	QueueMode,
	StreamFn,
	ToolExecutionMode,
} from "./types.ts";

export type { QueueMode } from "./types.ts";

// SHAPES ----------------------------------------------------------------------

type MutableAgentState = Omit<
	AgentState,
	"isStreaming" | "streamingMessage" | "pendingToolCalls" | "errorMessage"
> & {
	isStreaming: boolean;
	streamingMessage?: AgentMessage;
	pendingToolCalls: Set<string>;
	errorMessage?: string;
};

// initial state

export type AgentInitialState = Partial<
	Omit<
		AgentState,
		"pendingToolCalls" | "isStreaming" | "streamingMessage" | "errorMessage"
	>
>;

// runner options

export interface RunnerOptions {
	initialState?: AgentInitialState;
	convertToLlm?: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
	transformContext?: (
		messages: AgentMessage[],
		signal?: AbortSignal,
	) => Promise<AgentMessage[]>;
	streamFn: StreamFn;
	getApiKey?: (
		provider: string,
	) => Promise<string | undefined> | string | undefined;
	onPayload?: SimpleStreamOptions["onPayload"];
	onResponse?: SimpleStreamOptions["onResponse"];
	onProviderStreamEvent?: SimpleStreamOptions["onProviderStreamEvent"];
	beforeToolCall?: (
		context: BeforeToolCallContext,
		signal?: AbortSignal,
	) => Promise<BeforeToolCallResult | undefined>;
	afterToolCall?: (
		context: AfterToolCallContext,
		signal?: AbortSignal,
	) => Promise<AfterToolCallResult | undefined>;
	finishTurn?: FinishTurn;
	prepareRequest?: PrepareRequest;
	prepareNextTurn?: (
		signal?: AbortSignal,
	) =>
		| Promise<AgentLoopTurnUpdate | undefined>
		| AgentLoopTurnUpdate
		| undefined;
	prepareNextTurnWithContext?: (
		context: PrepareNextTurnContext,
		signal?: AbortSignal,
	) =>
		| Promise<AgentLoopTurnUpdate | undefined>
		| AgentLoopTurnUpdate
		| undefined;
	steeringMode?: QueueMode;
	followUpMode?: QueueMode;
	coalesceQueuedMessages?: boolean;
	sessionId?: string;
	thinkingBudgets?: ThinkingBudgets;
	transport?: Transport;
	maxRetryDelayMs?: number;
	toolExecution?: ToolExecutionMode;
}

// active run

type ActiveRun = {
	promise: Promise<void>;
	resolve: () => void;
	abortController: AbortController;
};

// CONSTANTS -------------------------------------------------------------------

const DEFAULT_MODEL = {
	id: "unknown",
	name: "unknown",
	api: "unknown",
	provider: "unknown",
	baseUrl: "",
	reasoning: false,
	input: [],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 0,
	maxTokens: 0,
} satisfies Model<any>;

// QUEUES ----------------------------------------------------------------------

function queuedText(message: AgentMessage): string | undefined {
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content) || content.length !== 1) return undefined;
	const part = content[0] as { type?: unknown; text?: unknown };
	return part.type === "text" && typeof part.text === "string"
		? part.text
		: undefined;
}

// coalesce queued

function coalesceQueued(messages: AgentMessage[]): AgentMessage[] {
	const coalesced: AgentMessage[] = [];
	let run: { message: AgentMessage; text: string }[] = [];

	const flush = () => {
		if (run.length === 0) return;
		if (run.length === 1) {
			coalesced.push(run[0].message);
		} else {
			const text = run.map((entry) => entry.text.trim()).join("\n\n");
			const first = run[0].message as {
				timestamp: number;
				steering?: boolean;
			};
			coalesced.push({
				role: "user",
				content: [{ type: "text", text }],
				timestamp: first.timestamp,
				...(first.steering === undefined
					? {}
					: { steering: first.steering }),
			});
		}
		run = [];
	};

	for (const message of messages) {
		const text = message.role === "user" ? queuedText(message) : undefined;
		if (text === undefined) {
			flush();
			coalesced.push(message);
			continue;
		}
		run.push({ message, text });
	}

	flush();
	return coalesced;
}

// MESSAGES --------------------------------------------------------------------

function orphanedToolCalls(
	messages: AgentMessage[],
): { id: string; name: string }[] {
	const answered = new Set<string>();
	for (const message of messages) {
		if (message.role === "toolResult") answered.add(message.toolCallId);
	}

	const orphans: { id: string; name: string }[] = [];
	for (const message of messages) {
		if (message.role !== "assistant") continue;

		for (const content of message.content) {
			if (content.type !== "toolCall") continue;
			if (answered.has(content.id)) continue;

			answered.add(content.id);
			orphans.push({ id: content.id, name: content.name });
		}
	}

	return orphans;
}

// convert llm

function defaultConvertToLlm(messages: AgentMessage[]): Message[] {
	return messages.filter(
		(message) =>
			message.role === "system" ||
			message.role === "user" ||
			message.role === "assistant" ||
			message.role === "toolResult",
	);
}

// STATE -----------------------------------------------------------------------

function createMutableAgentState(
	initialState?: AgentInitialState,
): MutableAgentState {
	let tools = initialState?.tools?.slice() ?? [];
	let messages = initialState?.messages?.slice() ?? [];

	const initialMessage = createInitialSystemMessage(
		initialState?.systemPrompt,
		tools.map(toToolDeclaration),
	);
	if (messages[0]?.role !== "system" && initialMessage)
		messages.unshift(initialMessage);

	return {
		get systemPrompt() {
			return getCurrentSystemPrompt(messages);
		},
		model: initialState?.model ?? DEFAULT_MODEL,
		thinkingLevel: initialState?.thinkingLevel ?? "off",
		get tools() {
			return tools;
		},
		set tools(nextTools: AgentTool<any>[]) {
			tools = nextTools.slice();
		},
		get messages() {
			return messages;
		},
		set messages(nextMessages: AgentMessage[]) {
			messages = nextMessages.slice();
		},
		isStreaming: false,
		streamingMessage: undefined,
		pendingToolCalls: new Set<string>(),
		errorMessage: undefined,
	};
}

// QUEUE -----------------------------------------------------------------------

class PendingMessageQueue {
	private messages: AgentMessage[] = [];
	public mode: QueueMode;

	constructor(mode: QueueMode) {
		this.mode = mode;
	}

	enqueue(message: AgentMessage): void {
		this.messages.push(message);
	}

	hasItems(): boolean {
		return this.messages.length > 0;
	}

	peek(): AgentMessage[] {
		if (this.mode === "all") return this.messages.slice();

		const first = this.messages[0];
		return first ? [first] : [];
	}

	drain(): AgentMessage[] {
		const drained = this.peek();
		this.messages = this.messages.slice(drained.length);
		return drained;
	}

	clear(): void {
		this.messages = [];
	}

	remove(predicate: (message: AgentMessage) => boolean): number {
		const before = this.messages.length;
		this.messages = this.messages.filter((message) => !predicate(message));
		return before - this.messages.length;
	}
}

// PUBLIC SURFACE --------------------------------------------------------------

export class Runner {
	private _state: MutableAgentState;
	private readonly listeners = new Set<
		(event: AgentEvent, signal: AbortSignal) => Promise<void> | void
	>();
	private readonly steeringQueue: PendingMessageQueue;
	private readonly followUpQueue: PendingMessageQueue;
	private readonly coalesceQueuedMessages: boolean;

	public convertToLlm: (
		messages: AgentMessage[],
	) => Message[] | Promise<Message[]>;
	public transformContext?: (
		messages: AgentMessage[],
		signal?: AbortSignal,
	) => Promise<AgentMessage[]>;
	public streamFunction: StreamFn;
	public getApiKey?: (
		provider: string,
	) => Promise<string | undefined> | string | undefined;
	public onPayload?: SimpleStreamOptions["onPayload"];
	public onResponse?: SimpleStreamOptions["onResponse"];
	public onProviderStreamEvent?: SimpleStreamOptions["onProviderStreamEvent"];
	public beforeToolCall?: (
		context: BeforeToolCallContext,
		signal?: AbortSignal,
	) => Promise<BeforeToolCallResult | undefined>;
	public afterToolCall?: (
		context: AfterToolCallContext,
		signal?: AbortSignal,
	) => Promise<AfterToolCallResult | undefined>;
	public finishTurn?: FinishTurn;
	public prepareRequest?: PrepareRequest;
	public prepareNextTurn?: (
		signal?: AbortSignal,
	) =>
		| Promise<AgentLoopTurnUpdate | undefined>
		| AgentLoopTurnUpdate
		| undefined;
	public prepareNextTurnWithContext?: (
		context: PrepareNextTurnContext,
		signal?: AbortSignal,
	) =>
		| Promise<AgentLoopTurnUpdate | undefined>
		| AgentLoopTurnUpdate
		| undefined;
	private activeRun?: ActiveRun;
	public sessionId?: string;
	public thinkingBudgets?: ThinkingBudgets;
	public transport: Transport;
	public maxRetryDelayMs?: number;
	public toolExecution: ToolExecutionMode;

	constructor(options: RunnerOptions) {
		this._state = createMutableAgentState(options.initialState);

		this.convertToLlm = options.convertToLlm ?? defaultConvertToLlm;
		this.transformContext = options.transformContext;
		this.streamFunction = options.streamFn ?? getDefaultStreamFn();
		this.getApiKey = options.getApiKey;
		this.onPayload = options.onPayload;
		this.onResponse = options.onResponse;
		this.onProviderStreamEvent = options.onProviderStreamEvent;
		this.beforeToolCall = options.beforeToolCall;
		this.afterToolCall = options.afterToolCall;
		this.finishTurn = options.finishTurn;
		this.prepareRequest = options.prepareRequest;
		this.prepareNextTurn = options.prepareNextTurn;
		this.prepareNextTurnWithContext = options.prepareNextTurnWithContext;

		this.steeringQueue = new PendingMessageQueue(
			options.steeringMode ?? "one-at-a-time",
		);
		this.followUpQueue = new PendingMessageQueue(
			options.followUpMode ?? "one-at-a-time",
		);
		this.coalesceQueuedMessages = options.coalesceQueuedMessages === true;

		this.sessionId = options.sessionId;
		this.thinkingBudgets = options.thinkingBudgets;
		this.transport = options.transport ?? "auto";
		this.maxRetryDelayMs = options.maxRetryDelayMs;
		this.toolExecution = options.toolExecution ?? "parallel";
	}

	subscribe(
		listener: (
			event: AgentEvent,
			signal: AbortSignal,
		) => Promise<void> | void,
	): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	get state(): AgentState {
		return this._state;
	}

	set steeringMode(mode: QueueMode) {
		this.steeringQueue.mode = mode;
	}

	get steeringMode(): QueueMode {
		return this.steeringQueue.mode;
	}

	set followUpMode(mode: QueueMode) {
		this.followUpQueue.mode = mode;
	}

	get followUpMode(): QueueMode {
		return this.followUpQueue.mode;
	}

	steer(message: AgentMessage): void {
		this.steeringQueue.enqueue(message);
	}

	followUp(message: AgentMessage): void {
		this.followUpQueue.enqueue(message);
	}

	clearSteeringQueue(): void {
		this.steeringQueue.clear();
	}

	clearFollowUpQueue(): void {
		this.followUpQueue.clear();
	}

	clearAllQueues(): void {
		this.clearSteeringQueue();
		this.clearFollowUpQueue();
	}

	removeQueuedMessages(predicate: (message: AgentMessage) => boolean): number {
		return (
			this.steeringQueue.remove(predicate) +
			this.followUpQueue.remove(predicate)
		);
	}

	hasQueuedMessages(): boolean {
		return this.steeringQueue.hasItems() || this.followUpQueue.hasItems();
	}

	peekQueuedMessages(): AgentMessage[] {
		const steering = this.steeringQueue.peek();
		return steering.length > 0 ? steering : this.followUpQueue.peek();
	}

	get signal(): AbortSignal | undefined {
		return this.activeRun?.abortController.signal;
	}

	abort(): void {
		this.activeRun?.abortController.abort();
	}

	waitForIdle(): Promise<void> {
		return this.activeRun?.promise ?? Promise.resolve();
	}

	reset(): void {
		if (this.activeRun) {
			throw agentBusy();
		}

		const baseline = getCurrentSystemMessage(this._state.messages);
		this._state.messages = baseline ? [baseline] : [];
		this._state.isStreaming = false;
		this._state.streamingMessage = undefined;
		this._state.pendingToolCalls = new Set<string>();
		this._state.errorMessage = undefined;
		this.clearFollowUpQueue();
		this.clearSteeringQueue();
	}

	async prompt(message: AgentMessage | AgentMessage[]): Promise<void>;
	async prompt(input: string, images?: ImageContent[]): Promise<void>;
	async prompt(
		input: string | AgentMessage | AgentMessage[],
		images?: ImageContent[],
	): Promise<void> {
		if (this.activeRun) {
			throw agentBusy();
		}

		const messages = this.normalizePromptInput(input, images);
		await this.runPromptMessages(messages);
	}

	async continue(): Promise<void> {
		if (this.activeRun) {
			throw agentBusy();
		}

		const lastMessage = this._state.messages[this._state.messages.length - 1];
		if (
			!lastMessage ||
			this._state.messages.every((message) => message.role === "system")
		) {
			throw noMessages();
		}

		if (lastMessage.role === "assistant") {
			const queuedSteering = this.steeringQueue.drain();
			if (queuedSteering.length > 0) {
				await this.runPromptMessages(
					this.coalesceQueuedMessages
						? coalesceQueued(queuedSteering)
						: queuedSteering,
					{ skipInitialSteeringPoll: true },
				);
				return;
			}

			const queuedFollowUps = this.followUpQueue.drain();
			if (queuedFollowUps.length > 0) {
				await this.runPromptMessages(
					this.coalesceQueuedMessages
						? coalesceQueued(queuedFollowUps)
						: queuedFollowUps,
				);
				return;
			}

			throw invalidMessageRole();
		}

		await this.runContinuation();
	}

	private normalizePromptInput(
		input: string | AgentMessage | AgentMessage[],
		images?: ImageContent[],
	): AgentMessage[] {
		if (Array.isArray(input)) {
			return input;
		}

		if (typeof input !== "string") {
			return [input];
		}

		const content: Array<TextContent | ImageContent> = [
			{ type: "text", text: input },
		];
		if (images && images.length > 0) {
			content.push(...images);
		}
		return [{ role: "user", content, timestamp: Date.now() }];
	}

	private async runPromptMessages(
		messages: AgentMessage[],
		options: { skipInitialSteeringPoll?: boolean } = {},
	): Promise<void> {
		await this.runWithLifecycle(async (signal) => {
			await runAgentLoop(
				messages,
				this.createContextSnapshot(),
				this.createLoopConfig(options),
				(event) => this.processEvents(event),
				signal,
				this.streamFunction,
			);
		});
	}

	private async runContinuation(): Promise<void> {
		await this.runWithLifecycle(async (signal) => {
			await runAgentLoopContinue(
				this.createContextSnapshot(),
				this.createLoopConfig(),
				(event) => this.processEvents(event),
				signal,
				this.streamFunction,
			);
		});
	}

	private createContextSnapshot(): AgentContext {
		return {
			messages: this._state.messages.slice(),
			tools: this._state.tools.slice(),
		};
	}

	private createLoopConfig(
		options: { skipInitialSteeringPoll?: boolean } = {},
	): AgentLoopConfig {
		let skipInitialSteeringPoll = options.skipInitialSteeringPoll === true;
		return {
			model: this._state.model,
			reasoning:
				this._state.thinkingLevel === "off"
					? undefined
					: this._state.thinkingLevel,
			sessionId: this.sessionId,
			onPayload: this.onPayload,
			onResponse: this.onResponse,
			onProviderStreamEvent: this.onProviderStreamEvent,
			transport: this.transport,
			thinkingBudgets: this.thinkingBudgets,
			maxRetryDelayMs: this.maxRetryDelayMs,
			toolExecution: this.toolExecution,
			beforeToolCall: this.beforeToolCall,
			afterToolCall: this.afterToolCall,
			finishTurn: this.finishTurn,
			prepareRequest: this.prepareRequest,
			prepareNextTurn:
				this.prepareNextTurnWithContext || this.prepareNextTurn
					? async (context) => {
							if (this.prepareNextTurnWithContext) {
								return await this.prepareNextTurnWithContext(
									context,
									this.signal,
								);
							}
							return await this.prepareNextTurn?.(this.signal);
						}
					: undefined,
			convertToLlm: this.convertToLlm,
			transformContext: this.transformContext,
			getApiKey: this.getApiKey,
			getSteeringMessages: async () => {
				if (skipInitialSteeringPoll) {
					skipInitialSteeringPoll = false;
					return [];
				}
				const steering = this.steeringQueue.drain();
				return this.coalesceQueuedMessages
					? coalesceQueued(steering)
					: steering;
			},
			getFollowUpMessages: async () => {
				const followUp = this.followUpQueue.drain();
				return this.coalesceQueuedMessages
					? coalesceQueued(followUp)
					: followUp;
			},
		};
	}

	private async runWithLifecycle(
		executor: (signal: AbortSignal) => Promise<void>,
	): Promise<void> {
		if (this.activeRun) {
			throw agentBusy();
		}

		const abortController = new AbortController();
		let resolvePromise = () => {};
		const promise = new Promise<void>((resolve) => {
			resolvePromise = resolve;
		});
		this.activeRun = { promise, resolve: resolvePromise, abortController };

		this._state.isStreaming = true;
		this._state.streamingMessage = undefined;
		this._state.errorMessage = undefined;
		const startIndex = this._state.messages.length;

		try {
			await executor(abortController.signal);
		} catch (error) {
			await this.handleRunFailure(
				error,
				abortController.signal.aborted,
				startIndex,
			);
		} finally {
			this.finishRun();
		}
	}

	private async handleRunFailure(
		error: unknown,
		aborted: boolean,
		startIndex: number,
	): Promise<void> {
		const errorText = error instanceof Error ? error.message : String(error);

		const toolResults = await this.failOrphanedToolCalls(startIndex, aborted);

		const failureMessage = createFailureMessage(
			this._state.model,
			null,
			errorText,
			aborted,
		);

		await this.processEvents({
			type: "message_start",
			message: failureMessage,
		});
		await this.processEvents({
			type: "message_end",
			message: failureMessage,
		});
		const newMessages = this._state.messages.slice(startIndex);
		try {
			await this.finishTurn?.(
				{
					message: failureMessage,
					toolResults,
					context: this.createContextSnapshot(),
					newMessages,
				},
				this.activeRun?.abortController.signal,
			);
		} catch (hookError) {
			console.warn("finishTurn hook failed:", hookError);
		}
		await this.processEvents({
			type: "turn_end",
			message: failureMessage,
			toolResults,
		});
		await this.processEvents({ type: "agent_end", messages: newMessages });
	}

	private async failOrphanedToolCalls(
		startIndex: number,
		aborted: boolean,
	): Promise<ToolResultMessage[]> {
		const results: ToolResultMessage[] = [];

		for (const toolCall of orphanedToolCalls(
			this._state.messages.slice(startIndex),
		)) {
			const reason =
				`The run ${stoppedText(aborted)} before ` +
				`${toolCall.name} finished`;
			const result = createErrorToolResult(reason);

			await this.processEvents({
				type: "tool_execution_end",
				toolCallId: toolCall.id,
				toolName: toolCall.name,
				result,
				isError: true,
			});

			const message: ToolResultMessage = {
				role: "toolResult",
				toolCallId: toolCall.id,
				toolName: toolCall.name,
				content: result.content,
				details: result.details,
				isError: true,
				timestamp: Date.now(),
			};

			await this.processEvents({ type: "message_start", message });
			await this.processEvents({ type: "message_end", message });
			results.push(message);
		}

		return results;
	}

	private finishRun(): void {
		this._state.isStreaming = false;
		this._state.streamingMessage = undefined;
		this._state.pendingToolCalls = new Set<string>();
		this.activeRun?.resolve();
		this.activeRun = undefined;
	}

	private async processEvents(event: AgentEvent): Promise<void> {
		switch (event.type) {
			case "message_start":
				this._state.streamingMessage = event.message;
				break;

			case "message_update":
				this._state.streamingMessage = event.message;
				break;

			case "message_end":
				this._state.streamingMessage = undefined;
				this._state.messages.push(event.message);
				break;

			case "tool_execution_start": {
				const pendingToolCalls = new Set(this._state.pendingToolCalls);
				pendingToolCalls.add(event.toolCallId);
				this._state.pendingToolCalls = pendingToolCalls;
				break;
			}

			case "tool_execution_end": {
				const pendingToolCalls = new Set(this._state.pendingToolCalls);
				pendingToolCalls.delete(event.toolCallId);
				this._state.pendingToolCalls = pendingToolCalls;
				break;
			}

			case "turn_end":
				if (
					event.message.role === "assistant" &&
					event.message.errorMessage
				) {
					this._state.errorMessage = event.message.errorMessage;
				}
				break;

			case "agent_end":
				this._state.streamingMessage = undefined;
				break;
		}

		const signal = this.activeRun?.abortController.signal;
		if (!signal) {
			throw noActiveRun();
		}
		for (const listener of this.listeners) {
			try {
				await listener(event, signal);
			} catch (error) {
				console.warn("Agent listener failed:", error);
			}
		}
	}
}
