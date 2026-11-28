// LOOP TYPES ------------------------------------------------------------------

import type {
	Api,
	AssistantMessage,
	AssistantMessageEvent,
	ImageContent,
	JsonValue,
	Message,
	Model,
	ReplyStream,
	SimpleStreamOptions,
	TextContent,
	Tool,
	ToolResultMessage,
	TranscriptContext,
	Usage,
} from "@huranth/gama-ai";
import type { Static, TSchema } from "typebox";

// STREAM AND TOOLS ------------------------------------------------------------

export type StreamFn = (
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
) => ReplyStream | Promise<ReplyStream>;

// execution mode

export type ToolExecutionMode = "sequential" | "parallel";

// queue mode

export type QueueMode = "all" | "one-at-a-time";

// tool call

export type AgentToolCall = Extract<
	AssistantMessage["content"][number],
	{ type: "toolCall" }
>;

// HOOKS -----------------------------------------------------------------------

export interface BeforeToolCallResult {
	block?: boolean;
	reason?: string;
	terminate?: boolean;
}

// call result

export interface AfterToolCallResult {
	content?: (TextContent | ImageContent)[];
	details?: unknown;
	structuredContent?: JsonValue;
	isError?: boolean;
	usage?: Usage;
	terminate?: boolean;
}

// call context

export interface BeforeToolCallContext {
	assistantMessage: AssistantMessage;
	toolCall: AgentToolCall;
	args: unknown;
	context: AgentContext;
}

// call context

export interface AfterToolCallContext {
	assistantMessage: AssistantMessage;
	toolCall: AgentToolCall;
	args: unknown;
	result: AgentToolResult<any>;
	isError: boolean;
	context: AgentContext;
}

// turn context

export interface AgentTurnContext {
	message: AssistantMessage;
	toolResults: ToolResultMessage[];
	context: AgentContext;
	newMessages: AgentMessage[];
}

// turn decision

export type AgentTurnDecision = { action: "continue" } | { action: "end" };

// finish turn

export type FinishTurn = (
	turn: AgentTurnContext,
	signal?: AbortSignal,
) =>
	| AgentTurnDecision
	| void
	| Promise<AgentTurnDecision | undefined>
	| Promise<void>;

// turn update

export interface AgentLoopTurnUpdate {
	context?: AgentContext;
	messages?: AgentMessage[];
	model?: Model<any>;
	thinkingLevel?: ThinkingLevel;
}

// request context

export interface PrepareRequestContext {
	context: AgentContext;
	model: Model<any>;
	thinkingLevel: ThinkingLevel;
}

// request update

export type AgentRequestUpdate = Omit<AgentLoopTurnUpdate, "messages">;

// prepare request

export type PrepareRequest = (
	request: PrepareRequestContext,
	signal?: AbortSignal,
) =>
	| AgentRequestUpdate
	| void
	| Promise<AgentRequestUpdate | undefined>
	| Promise<void>;

// turn context

export type PrepareNextTurnContext = AgentTurnContext;

// FLOW AND EVENTS -------------------------------------------------------------

export interface AgentLoopConfig extends SimpleStreamOptions {
	model: Model<any>;

	convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;

	transformContext?: (
		messages: AgentMessage[],
		signal?: AbortSignal,
	) => Promise<AgentMessage[]>;

	getApiKey?: (
		provider: string,
	) => Promise<string | undefined> | string | undefined;

	finishTurn?: FinishTurn;

	prepareRequest?: PrepareRequest;

	prepareNextTurn?: (
		context: PrepareNextTurnContext,
	) =>
		| AgentLoopTurnUpdate
		| undefined
		| Promise<AgentLoopTurnUpdate | undefined>;

	getSteeringMessages?: () => Promise<AgentMessage[]>;

	getFollowUpMessages?: () => Promise<AgentMessage[]>;

	toolExecution?: ToolExecutionMode;

	beforeToolCall?: (
		context: BeforeToolCallContext,
		signal?: AbortSignal,
	) => Promise<BeforeToolCallResult | undefined>;

	afterToolCall?: (
		context: AfterToolCallContext,
		signal?: AbortSignal,
	) => Promise<AfterToolCallResult | undefined>;
}

// MESSAGES --------------------------------------------------------------------

export type ThinkingLevel =
	| "off"
	| "minimal"
	| "low"
	| "medium"
	| "high"
	| "xhigh"
	| "max";

// agent messages

export interface CustomAgentMessages {}

// agent message

export type AgentMessage =
	| Message
	| CustomAgentMessages[keyof CustomAgentMessages];

// agent state

export interface AgentState {
	readonly systemPrompt: string;
	model: Model<any>;
	thinkingLevel: ThinkingLevel;
	set tools(tools: AgentTool<any>[]);
	get tools(): AgentTool<any>[];
	set messages(messages: AgentMessage[]);
	get messages(): AgentMessage[];
	readonly isStreaming: boolean;
	readonly streamingMessage?: AgentMessage;
	readonly pendingToolCalls: ReadonlySet<string>;
	readonly errorMessage?: string;
}

// TOOLS -----------------------------------------------------------------------

export interface AgentToolResult<T = JsonValue | undefined> {
	content: (TextContent | ImageContent)[];
	details: T;
	structuredContent?: JsonValue;
	usage?: Usage;
	isError?: boolean;
	terminate?: boolean;
}

// call outcome

export interface AgentToolCallOutcome {
	toolCall: AgentToolCall;
	result: AgentToolResult<any>;
	isError: boolean;
}

// update callback

export type AgentToolUpdateCallback<T = any> = (
	partialResult: AgentToolResult<T>,
) => void;

// agent tool

export interface AgentTool<
	TParameters extends TSchema = TSchema,
	TDetails = any,
> extends Tool<TParameters> {
	label: string;
	prepareArguments?: (args: unknown) => Static<TParameters>;
	outputSchema?: TSchema;
	execute: (
		toolCallId: string,
		params: Static<TParameters>,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<TDetails>,
	) => Promise<AgentToolResult<TDetails>>;
	replay?: "never" | "safe";
	executionMode?: ToolExecutionMode;
}

// agent context

export interface AgentContext {
	messages: AgentMessage[];
	tools?: AgentTool<any>[];
}

// EVENTS ----------------------------------------------------------------------

export type AgentEvent =
	| { type: "agent_start" }
	| { type: "agent_end"; messages: AgentMessage[] }
	| { type: "turn_start" }
	| {
			type: "turn_end";
			message: AgentMessage;
			toolResults: ToolResultMessage[];
	  }
	| { type: "message_start"; message: AgentMessage }
	| {
			type: "message_update";
			message: AgentMessage;
			assistantMessageEvent: AssistantMessageEvent;
	  }
	| { type: "message_end"; message: AgentMessage }
	| {
			type: "tool_execution_start";
			toolCallId: string;
			toolName: string;
			args: any;
	  }
	| {
			type: "tool_execution_update";
			toolCallId: string;
			toolName: string;
			args: any;
			partialResult: any;
	  }
	| {
			type: "tool_execution_end";
			toolCallId: string;
			toolName: string;
			result: any;
			isError: boolean;
	  };
