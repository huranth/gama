// ENGINE TYPES ----------------------------------------------------------------

import type {
	AssistantMessage,
	CacheRetention,
	Message,
	Models,
	ModelThinkingLevel,
	Static,
	Tool,
	ToolCall,
	ToolResultMessage,
	Transport,
	TSchema,
	Usage,
	UserMessage,
} from "@huranth/gama-ai";
import type {
	AttachedReplicatedState,
	Context,
	JsonValue,
} from "@huranth/gama-bus";
import type { ExecutionEnv } from "../system/index.ts";
import type {
	ConversationId,
	ConversationOwnership,
	ConversationRecord,
	Cursor,
	DocumentObserver,
	DocumentReader,
	EntryDraft,
	EntryId,
	EntryQuery,
	EntryRecord,
	JsonObject,
	Page,
	Session,
	SubmissionId,
	SubmissionRecord,
	Task,
	TaskId,
	TaskOptions,
	TaskRecord,
	TaskState,
	Tx,
	WatchHandle,
} from "../types.ts";
import type { TaskGraph, TaskGraphWatch } from "./task-graph.ts";
import type { UsageState } from "./usage.ts";
import type { ConversationView } from "./view.ts";

// model ref

export type ModelRef = {
	readonly provider: string;
	readonly modelId: string;
};

// user input

export type UserInput = UserMessage["content"];

// submission draft

export type SubmissionDraft = {
	readonly requestId?: string;
} & (
	| {
			readonly type: "input";
			readonly content: UserInput;
			readonly whenBusy?: "steer" | "followUp" | "reject";
			readonly entry?: never;
	  }
	| {
			readonly type: "write";
			readonly entry: EntryDraft;
			readonly content?: never;
			readonly whenBusy?: never;
	  }
);

// submission draft

export type InputSubmissionDraft = Extract<
	SubmissionDraft,
	{ readonly type: "input" }
>;

// submission record

export type SettledSubmissionRecord = SubmissionRecord & {
	readonly status: "done" | "unanswered";
};

// INPUT AND TASKS -------------------------------------------------------------

export interface Submission {
	readonly id: SubmissionId;
	status(context: Context): Promise<SubmissionRecord>;
	wait(context: Context): Promise<SettledSubmissionRecord>;
	abort(context: Context): Promise<"aborted" | "already_placed" | "settled">;
}

// settled task

export type SettledTask<R> = TaskRecord<JsonValue, JsonValue, R> & {
	readonly state: Extract<
		TaskState<JsonValue, R>,
		{ readonly status: "terminal" }
	>;
};

// any task

export type AnyTask = {
	readonly definition: {
		readonly name: string;
		readonly version: number;
		readonly initial: unknown;
		readonly phases: Readonly<Record<string, unknown>>;
		readonly abort: unknown;
		readonly migrate?: unknown;
		readonly hooks?: object;
	};
};

// abort options

export type ConversationAbortOptions = {
	readonly background?: boolean;
};

// hooks of

export type HooksOf<K> = K extends Task<infer _I, infer _S, infer _R, infer H>
	? H
	: never;

// conversation handle

export interface ConversationHandle {
	readonly id: ConversationId;
	submit(
		submission: InputSubmissionDraft,
		context: Context,
	): Promise<Submission>;
	abort(context: Context, options?: ConversationAbortOptions): Promise<void>;
	waitForIdle(context: Context): Promise<void>;
}

// tool control

export type ToolControl = {
	readonly addTools?: readonly string[];
	readonly terminate?: true;
	readonly handoff?: string;
};

// tool diagnostic

export type ToolDiagnostic = {
	readonly severity: "info" | "warn" | "error";
	readonly message: string;
	readonly code?: string;
};

// execution result

export type ToolExecutionResult<TDetails extends JsonValue = JsonValue> = {
	readonly content?: ToolResultMessage["content"];
	readonly isError?: boolean;
	readonly details?: TDetails;
	readonly diagnostics?: readonly ToolDiagnostic[];
	readonly usage?: Usage;
	readonly control?: ToolControl;
};

// execution mode

export type ToolExecutionMode = "parallel" | "sequential";

// queue mode

export type QueueMode = "all" | "one-at-a-time";

// execution api

export interface ToolExecutionApi<TDetails extends JsonValue = JsonValue>
	extends DocumentObserver,
		DocumentReader {
	readonly taskId: TaskId;
	readonly conversationId: ConversationId;
	readonly callId: string;
	readonly registry: RegistrySnapshot;
	agent(context: Context): Promise<Agent>;
	readonly env: ExecutionEnv | undefined;
	output(chunk: string | Uint8Array): void;
	diagnostic(diagnostic: ToolDiagnostic): void;
	details(value: TDetails, context: Context): Promise<void>;
	commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T>;
	memo<T extends JsonValue>(
		name: string,
		context: Context,
	): Promise<T | undefined>;
	memo<T extends JsonValue>(
		name: string,
		candidate: T,
		context: Context,
	): Promise<T>;
	createTask<I, S extends { phase: string }, R, H extends object>(
		task: Task<I, S, R, H>,
		input: I,
		options: Omit<TaskOptions, "conversationId">,
		context: Context,
	): Promise<TaskId<R>>;
	getTask<R>(
		id: TaskId<R>,
		context: Context,
	): Promise<TaskRecord<JsonValue, JsonValue, R> | undefined>;
	waitForTask<R>(id: TaskId<R>, context: Context): Promise<SettledTask<R>>;
	conversation(
		id: ConversationId,
		context: Context,
	): Promise<ConversationHandle | undefined>;
}

// tool registration

export type ToolRegistration<
	TParameters extends TSchema = TSchema,
	TDetails extends JsonValue = JsonValue,
> = Tool<TParameters> & {
	readonly replay?: "safe" | "unsafe";
	readonly executionMode?: ToolExecutionMode;
	prepareArguments?(args: unknown): Static<TParameters>;
	readonly outputLimits?: {
		readonly maxBytes?: number;
		readonly maxLines?: number;
		readonly retain?: "head" | "tail";
	};
	execute(
		args: Static<TParameters>,
		api: ToolExecutionApi<TDetails>,
		context: Context,
	): Promise<ToolExecutionResult<TDetails>>;
};

// prompt input

export type PromptInput<Tool extends ToolRegistration = ToolRegistration> = {
	readonly conversationId: ConversationId;
	readonly agent: Agent<Tool>;
	readonly env: ExecutionEnv | undefined;
	readonly shown: Readonly<Record<string, string>>;
	readonly read: DocumentReader;
};

// TYPES -----------------------------------------------------------------------

export type PromptSection<Tool extends ToolRegistration = ToolRegistration> = {
	readonly key: string;
	render(
		input: PromptInput<Tool>,
		context: Context,
	): string | undefined | Promise<string | undefined>;
	readonly tag?: boolean;
};

// hook registration

export type HookRegistration = {
	readonly task: string;
	readonly handlers: object;
};

// wrap

export type Wrap<Tool extends ToolRegistration = ToolRegistration> =
	| { readonly tool: string; wrap(tool: Tool): Tool }
	| {
			readonly section: string;
			wrap(section: PromptSection<Tool>): PromptSection<Tool>;
	  };

// EXTENSIONS ------------------------------------------------------------------

export interface Extension<Tool extends ToolRegistration = ToolRegistration> {
	readonly name: string;
	readonly tools?: readonly Tool[];
	readonly sections?: readonly PromptSection<Tool>[];
	readonly hooks?: readonly HookRegistration[];
	readonly wraps?: readonly Wrap<Tool>[];
	readonly tasks?: readonly AnyTask[];
}

// registry snapshot

export interface RegistrySnapshot<
	Tool extends ToolRegistration = ToolRegistration,
> {
	installed(): readonly Extension<Tool>[];
	extension(name: string): Extension<Tool> | undefined;
	tools(): readonly {
		readonly extension: Extension<Tool>;
		readonly tool: Tool;
	}[];
	sections(): readonly {
		readonly extension: Extension<Tool>;
		readonly section: PromptSection<Tool>;
	}[];
	tasks(): readonly AnyTask[];
	task(name: string): AnyTask | undefined;
}

// registry reader

export interface RegistryReader<
	Tool extends ToolRegistration = ToolRegistration,
> {
	snapshot(): RegistrySnapshot<Tool>;
	subscribe(listener: () => void): () => void;
}

// registry

export interface Registry<Tool extends ToolRegistration = ToolRegistration>
	extends RegistryReader<Tool> {
	install(extension: Extension<Tool>): void;
	uninstall(extension: Extension): void;
}

// agent state

export type AgentState = {
	model?: ModelRef;
	thinkingLevel?: ModelThinkingLevel;
	extensions?: string[] | { add?: string[]; remove?: string[] };
	tools?: string[] | { remove: string[] };
	instructions?: string;
	cwd?: string;
};

// agent change

export type AgentChange = {
	readonly model?: ModelRef | null;
	readonly thinkingLevel?: ModelThinkingLevel | null;
	readonly extensions?:
		| readonly Extension[]
		| {
				readonly add?: readonly Extension[];
				readonly remove?: readonly Extension[];
		  }
		| null;
	readonly tools?:
		| readonly ToolRegistration[]
		| { readonly remove: readonly ToolRegistration[] }
		| null;
	readonly instructions?: string | null;
	readonly cwd?: string | null;
};

// agent

export type Agent<Tool extends ToolRegistration = ToolRegistration> = {
	readonly model?: ModelRef;
	readonly thinkingLevel: ModelThinkingLevel;
	readonly extensions: readonly Extension<Tool>[];
	readonly tools: readonly Tool[];
	readonly sections: readonly PromptSection<Tool>[];
	readonly instructions?: string;
	readonly cwd?: string;
};

// conversation init

export type ConversationInit = (
	tx: Tx,
	conversationId: ConversationId,
) => void | Promise<void>;

// conversation options

export type ConversationCreateOptions = {
	readonly ownership: ConversationOwnership;
	readonly agent?: AgentChange;
	readonly init?: ConversationInit;
};

// INTERNALS -------------------------------------------------------------------

export type ConversationStreamOptions = {
	transport?: Transport;
	timeoutMs?: number;
	maxRetries?: number;
	maxRetryDelayMs?: number;
	headers?: Record<string, string>;
	metadata?: JsonObject;
	cacheRetention?: CacheRetention;
	deferred?: boolean | { window?: "15m" | "1h" | "24h" };
};

// retry policy

export type ConversationRetryPolicy = {
	enabled: boolean;
	maxRetries: number;
	baseDelayMs: number;
	maxAgentDelayMs?: number;
};

// compaction policy

export type CompactionPolicy = {
	enabled: boolean;
	reserveTokens: number;
	keepRecentTokens: number;
	backgroundTokens: number;
};

// compaction reason

export type CompactionReason = "manual" | "threshold" | "overflow";

// compaction result

export type CompactionResult = {
	entryId?: EntryId;
	submissionId?: SubmissionId;
};

// harness settings

export type HarnessSettings = {
	readonly extensions?: readonly Extension[];
	readonly stream?: ConversationStreamOptions;
	readonly retry?: Partial<ConversationRetryPolicy>;
	readonly compaction?: Partial<CompactionPolicy>;
	readonly toolExecution?: ToolExecutionMode;
	readonly steeringMode?: QueueMode;
	readonly followUpMode?: QueueMode;
};

// settings

export type Settings = {
	readonly extensions?: readonly Extension[];
	readonly stream: ConversationStreamOptions;
	readonly retry: ConversationRetryPolicy;
	readonly compaction: CompactionPolicy;
	readonly toolExecution: ToolExecutionMode;
	readonly steeringMode: QueueMode;
	readonly followUpMode: QueueMode;
};

// env target

export type EnvTarget = {
	readonly conversationId: ConversationId;
	readonly cwd?: string;
	readonly read: DocumentReader;
};

// harness options

export type HarnessOptions<Tool extends ToolRegistration = ToolRegistration> = {
	readonly models: Models;
	readonly registry: RegistryReader<Tool>;
	readonly settings?: HarnessSettings;
	readonly env?: (
		target: EnvTarget,
		context: Context,
	) => ExecutionEnv | undefined | Promise<ExecutionEnv | undefined>;
	readonly conversationCreated?: (
		tx: Tx,
		conversation: ConversationRecord,
	) => void | Promise<void>;
	readonly now?: () => number;
	readonly onReport?: (error: unknown) => void;
};

// task inspection

export type TaskInspection = {
	readonly record: TaskRecord<JsonValue, JsonValue, JsonValue>;
	readonly state:
		| { readonly kind: "running" }
		| { readonly kind: "ready"; readonly migrates: boolean }
		| { readonly kind: "waiting"; readonly on: readonly TaskId[] }
		| { readonly kind: "completing" }
		| {
				readonly kind: "blocked";
				readonly reason:
					| "missing_task"
					| "task_too_old"
					| "migration_failed";
				readonly error?: unknown;
		  };
};

// harness inspection

export type HarnessInspection = {
	readonly scheduling: "paused" | "running" | "closing";
	readonly tasks: readonly TaskInspection[];
	readonly submissions: readonly SubmissionRecord[];
};

// context view

export type ContextView = {
	readonly head: EntryRecord | undefined;
	readonly entries: readonly EntryRecord[];
	readonly contributions: readonly (readonly Message[])[];
	readonly messages: readonly Message[];
};

// CONVERSATION ----------------------------------------------------------------

export interface Conversation {
	readonly id: ConversationId;

	agent(context: Context): Promise<Agent>;
	configure(change: AgentChange, context: Context): Promise<void>;

	submit(submission: SubmissionDraft, context: Context): Promise<Submission>;
	reset(handoff: string | undefined, context: Context): Promise<void>;
	compact(
		instructions: string | undefined,
		context: Context,
	): Promise<TaskId<CompactionResult>>;

	commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T>;
	context(context: Context): Promise<ContextView>;
	entries(
		query: Omit<EntryQuery, "conversationId">,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): Promise<Page<EntryRecord, Cursor>>;
	fork(
		at: EntryId,
		options: ConversationCreateOptions,
		context: Context,
	): Promise<Conversation>;
	abort(context: Context, options?: ConversationAbortOptions): Promise<void>;
	waitForIdle(context: Context): Promise<void>;
	viewState(
		context: Context,
	): Promise<AttachedReplicatedState<ConversationView>>;
	watch(context: Context): Promise<ConversationWatch>;
}

// conversation watch

export type ConversationWatch = WatchHandle<ConversationView>;

// harness

export interface Harness extends Session {
	resume(): void;

	root(
		context: Context,
		options?: {
			readonly agent?: AgentChange;
			readonly init?: ConversationInit;
		},
	): Promise<Conversation>;
	conversation(
		id: ConversationId,
		context: Context,
	): Promise<Conversation | undefined>;
	createConversation(
		options: ConversationCreateOptions,
		context: Context,
	): Promise<Conversation>;

	getTask<R>(
		id: TaskId<R>,
		context: Context,
	): Promise<TaskRecord<JsonValue, JsonValue, R> | undefined>;
	inspect(context: Context): Promise<HarnessInspection>;
	submission(
		id: SubmissionId,
		context: Context,
	): Promise<Submission | undefined>;
	abortSubmission(
		id: SubmissionId,
		context: Context,
		conversationId?: ConversationId,
	): Promise<"aborted" | "already_placed" | "settled" | "not_found">;
	abortTask(id: TaskId, context: Context): Promise<"marked" | "terminal">;
	waitForTask<R>(id: TaskId<R>, context: Context): Promise<SettledTask<R>>;
	waitForIdle(context: Context): Promise<void>;
	usage(context: Context): Promise<UsageState>;
	taskGraph(context: Context): Promise<AttachedReplicatedState<TaskGraph>>;
	watchTaskGraph(context: Context): Promise<TaskGraphWatch>;
}

// hook api

export interface HookApi extends DocumentReader {
	readonly taskId: TaskId;
	readonly conversationId: ConversationId;
	memo<T extends JsonValue>(
		name: string,
		context: Context,
	): Promise<T | undefined>;
	memo<T extends JsonValue>(
		name: string,
		candidate: T,
		context: Context,
	): Promise<T>;
}

// hook result

export type HookResult<T> = T | undefined | Promise<T | undefined>;

// generation hooks

export interface GenerationHooks {
	beforeRequest(
		request: { readonly messages: readonly Message[] },
		api: HookApi,
		context: Context,
	): HookResult<{ readonly messages: readonly Message[] }>;
	afterResponse(
		message: AssistantMessage,
		api: HookApi,
		context: Context,
	): void | Promise<void>;
	onYield(
		answer: AssistantMessage,
		api: HookApi,
		context: Context,
	): HookResult<{ readonly continue: UserInput }>;
	afterTools(
		assistant: EntryId,
		results: readonly EntryId[],
		api: HookApi,
		context: Context,
	): void | Promise<void>;
}

// tool hooks

export interface ToolHooks {
	beforeTool(
		call: ToolCall,
		api: HookApi,
		context: Context,
	): HookResult<{ readonly arguments?: JsonObject; readonly block?: string }>;
	afterTool(
		call: ToolCall,
		result: ToolExecutionResult,
		api: HookApi,
		context: Context,
	): HookResult<ToolExecutionResult>;
}

// compaction hooks

export interface CompactionHooks {
	beforeCompact(
		compaction: {
			readonly reason: CompactionReason;
			readonly entries: readonly EntryRecord[];
			readonly messages: readonly Message[];
			readonly firstKept: EntryId;
			readonly instructions?: string;
		},
		api: HookApi,
		context: Context,
	): HookResult<{ readonly decline: true } | { readonly summary: string }>;
}
