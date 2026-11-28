// HANDS -----------------------------------------------------------------------

import type {
	AgentMessage,
	AgentTurnContext,
	BeforeToolCallContext,
	BeforeToolCallResult,
	FinishTurn,
} from "@huranth/gama-agent-core";
import type { AssistantMessage, Usage } from "@huranth/gama-ai";
import { Type } from "typebox";
import { errorMessage as toErrorMessage } from "../utils/errors.ts";
import type { ToolDefinition } from "./ext/types.ts";
import { formatHandFailure, handFailureNext } from "./hand-failure.ts";
import { HAND_KIND_HELP, type HandKind } from "./hand-kinds.ts";
import {
	buildHandTranscript,
	digestHand,
	findHandError,
	findLastAssistant,
	formatHand,
	formatHandFinished,
	formatHandsSummary,
	formatStartedHands,
	formatWaitSummary,
	isAbortedHandMessage,
	lastAssistantText,
	mergeHandArtifacts,
	normalizeArtifact,
	overlapHint,
	readWindow,
	sanitizeText,
	stepFingerprint,
	stopRunningTools,
	textFromContent,
} from "./hand-render.ts";

export type { HandKind } from "./hand-kinds.ts";

export { HAND_KINDS, HAND_SYSTEM_PROMPT, handKindLabel } from "./hand-kinds.ts";
export {
	buildHandTranscript,
	formatHandsSummary,
	handAbortNote,
	queueHandAbortNote,
} from "./hand-render.ts";

// CONSTANTS -------------------------------------------------------------------

export const HANDS_TOOL_NAME = "hands";

export const MAX_HANDS = 10;

const MAX_HANDS_CONTEXT_CHARS = 8000;

const HANDS_UPDATE_INTERVAL_MS = 60;

const ABORTED = "Aborted";

const MAX_HAND_STALLS = 3;

const HAND_NUDGE_AFTER_STALLS = 2;

const MAX_HAND_WRAP_TURNS = 2;

const HAND_STALL_NUDGE =
	"That step already gave you the same evidence. Try a different angle, or " +
	"report what you have.";

const HAND_WRAP_PROMPT =
	"This run is repeating itself, so tools are closed. Use what you have. If " +
	"it is not enough, " +
	"say what is missing and stop.";

const HAND_TOOLS_CLOSED =
	"Tools are closed because this run is repeating itself. Report what you " +
	"have, or say what is missing.";

const HAND_CONTINUATION_PROMPT =
	"Your reply was cut off by the output limit. Continue from exactly where " +
	"it stopped. " +
	"Don't repeat text you already wrote. Finish the complete handoff; never " +
	"truncate, tail, " +
	"or omit an entry just to make it shorter.";

const MAX_HAND_CONTINUATIONS = 2;

// input message

function handInputMessage(
	kind: HandKind,
	input: Record<string, unknown>,
	note?: string,
	context?: string,
): string {
	const lines = Object.entries(input)
		.filter(([, value]) => value !== undefined && value !== "")
		.map(
			([key, value]) =>
				`${key}: ` +
				`${Array.isArray(value) ? value.join(", ") : String(value)}`,
		);
	const contextBlock = context?.trim()
		? `\n\nShared context:\n${context.trim()}`
		: "";
	const noteBlock = note?.trim()
		? `\n\nCoordinator note:\n${note.trim()}`
		: "";
	return (
		`Role: ${kind}\n` +
		`${lines.join("\n")}${contextBlock}${noteBlock}\n\n` +
		"Your job is above. Do your bit, then hand back what the next agent " +
		"needs."
	);
}

// STATE -----------------------------------------------------------------------

export type HandStatus = "running" | "done" | "failed" | "cancelled";

// race abort

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(new Error(ABORTED));

	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(new Error(ABORTED));
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener("abort", onAbort);
				reject(error);
			},
		);
	});
}

// TYPES -----------------------------------------------------------------------

export interface HandToolItem {
	role: "tool";
	id: string;
	toolCallId: string;
	timestamp?: number;
	name: string;
	args: unknown;
	status: "running" | "success" | "error";
	result?: {
		content: Array<{ type: string; text?: string }>;
		details?: unknown;
	};
}

// transcript item

export type HandTranscriptItem =
	| { role: "user"; id: string; text: string; timestamp?: number }
	| {
			role: "assistant";
			id: string;
			message: AssistantMessage;
			streaming?: boolean;
			thinking?: { startedAt: number; endedAt?: number }[];
	  }
	| HandToolItem;

// hand snapshot

export interface HandSnapshot {
	id: string;
	index: number;
	title: string;
	kind: HandKind;
	task: string;
	status: HandStatus;
	transcript: HandTranscriptItem[];
	toolCounts?: Record<string, number>;
	result?: string;
	error?: string;
	startedAt: number;
	finishedAt?: number;
}

// hand digest

export interface HandDigest {
	id: string;
	title: string;
	kind: HandKind;
	status: HandStatus;
	chars: number;
}

// hands event

export type HandsEvent =
	| { type: "hands_started"; hands: HandSnapshot[] }
	| { type: "hands_updated"; hand: HandSnapshot }
	| { type: "hands_finished"; hands: HandSnapshot[] };

// hands details

export interface HandsDetails {
	hands: HandDigest[];
	delivered?: string[];
	collected?: string[];
	total?: number;
	collectedCount?: number;
	collectedHands?: HandDigest[];
	aborted?: boolean;
}

// hand session

export interface HandSession {
	readonly agent: {
		readonly state: {
			readonly messages: AgentMessage[];
			readonly streamingMessage?: AgentMessage;
		};
		finishTurn?: FinishTurn;
		beforeToolCall?: (
			context: BeforeToolCallContext,
			signal?: AbortSignal,
		) => Promise<BeforeToolCallResult | undefined>;
	};
	subscribe(listener: (event: unknown) => void): () => void;
	prompt(text: string): Promise<void>;
	steer?(text: string): unknown;
	abort(): void;
	dispose(): void;
}

// hand session

export type CreateHandSession = (
	index: number,
	kind: HandKind,
) => Promise<HandSession>;

// hands host

export interface HandsHost {
	createSession: CreateHandSession;
	emit(event: HandsEvent): void;
	wake?(text: string, handId: string, quiet?: boolean): void;
	cancelWake?(handId: string): boolean;
	recordUsage?(
		provider: string,
		model: string,
		usage: Usage,
		meta: { handId: string; handKind: HandKind },
	): void;
}

const ScoutInput = Type.Object({
	root: Type.String({ description: "Directory or file to map" }),
	question: Type.Optional(Type.String({ description: "What to map for" })),
});

const DiggerInput = Type.Object({
	target: Type.String({ description: "Path or symbol to trace" }),
	question: Type.String({ description: "Question to answer" }),
});

const RunnerInput = Type.Object({
	command: Type.String({ description: "Command to run" }),
	timeout: Type.Optional(
		Type.Number({ description: "Seconds before it aborts" }),
	),
});

const CriticInput = Type.Object({
	targets: Type.Optional(
		Type.Array(Type.String(), { description: "Files to review" }),
	),
	diff: Type.Optional(
		Type.Boolean({ description: "Review the current diff" }),
	),
	criteria: Type.Optional(Type.String({ description: "What to check for" })),
});

const BuilderInput = Type.Object({
	goal: Type.String({ description: "Change to make" }),
	acceptance: Type.Optional(Type.String({ description: "How to verify it" })),
	scope: Type.Optional(
		Type.Array(Type.String(), { description: "Paths it may touch" }),
	),
});

const HandStartParam = Type.Union(
	[
		Type.Object({
			kind: Type.Literal("scout"),
			input: ScoutInput,
			note: Type.Optional(
				Type.String({ description: "Extra context for the scout" }),
			),
		}),
		Type.Object({
			kind: Type.Literal("digger"),
			input: DiggerInput,
			note: Type.Optional(
				Type.String({ description: "What the digger should focus on" }),
			),
		}),
		Type.Object({
			kind: Type.Literal("runner"),
			input: RunnerInput,
			note: Type.Optional(
				Type.String({
					description: "Anything the runner should know first",
				}),
			),
		}),
		Type.Object({
			kind: Type.Literal("critic"),
			input: CriticInput,
			note: Type.Optional(
				Type.String({ description: "Context or focus for the critic" }),
			),
		}),
		Type.Object({
			kind: Type.Literal("builder"),
			input: BuilderInput,
			note: Type.Optional(
				Type.String({ description: "Constraints to pass to the builder" }),
			),
		}),
	],
	{
		description:
			"A role and its input; put role fields inside input, for example " +
			'{"kind":"digger","input":{"target":"src","question":"..."}}',
	},
);

const HandActionParam = Type.Union(
	[
		Type.Literal("start"),
		Type.Literal("read"),
		Type.Literal("wait"),
		Type.Literal("note"),
		Type.Literal("talk"),
		Type.Literal("merge"),
	],
	{
		description:
			"start creates hands; read returns a slice of one hand's artifact or " +
			"its " +
			"current progress while it runs; wait collects artifacts; note " +
			"queues a coordinator note without " +
			"waiting; talk sends one message and waits for the reply; merge " +
			"combines finished artifacts, and collected hands close automatically",
	},
);

const HandsParams = Type.Object({
	action: HandActionParam,
	hands: Type.Optional(
		Type.Array(HandStartParam, {
			minItems: 1,
			maxItems: MAX_HANDS,
			description:
				"For action start: one role and its input per hand; put role " +
				"fields inside input",
		}),
	),
	hand: Type.Optional(
		Type.String({
			description:
				'For wait, note, or talk: hand title like "Hand 1"; omit to use ' +
				"all hands",
		}),
	),
	message: Type.Optional(
		Type.String({
			description:
				"For action talk: the next message to send, one focused message " +
				"at a time",
		}),
	),
	context: Type.Optional(
		Type.String({
			description:
				"For action start: shared decisions or constraints given to every " +
				"hand",
			maxLength: MAX_HANDS_CONTEXT_CHARS,
		}),
	),
	offset: Type.Optional(
		Type.Number({
			description:
				"For action read: offset to start from, use the one from the clip " +
				"marker",
		}),
	),
	limit: Type.Optional(
		Type.Number({
			description:
				"For action read: max length to return; omit it for the complete " +
				"artifact",
		}),
	),
});

// refresh transcript

function refreshTranscript(
	hand: HandSnapshot,
	session: HandSession,
	thinkingTimes?: ReadonlyMap<
		number,
		{ startedAt: number; endedAt?: number }[]
	>,
	toolCounts?: ReadonlyMap<string, number>,
): void {
	const state = session.agent.state;
	hand.transcript = buildHandTranscript(
		state.messages,
		state.streamingMessage,
		thinkingTimes,
	);
	if (toolCounts) hand.toolCounts = Object.fromEntries(toolCounts);
}

// thinking runs

function thinkingRuns(message: AssistantMessage): { settled: boolean }[] {
	const runs: { settled: boolean }[] = [];
	let hasContentAfter = false;
	let index = message.content.length;

	while (index > 0) {
		const block = message.content[index - 1]!;
		if (block.type !== "thinking") {
			if (
				(block.type === "text" && block.text.trim().length > 0) ||
				block.type === "toolCall"
			) {
				hasContentAfter = true;
			}
			index--;
			continue;
		}

		let text = "";
		while (index > 0) {
			const next = message.content[index - 1]!;
			if (next.type !== "thinking") break;
			text += next.thinking;
			index--;
		}
		if (text.trim()) runs.push({ settled: hasContentAfter });
	}

	runs.reverse();
	return runs;
}

// wait result

interface WaitResult {
	hands: HandSnapshot[];
	delivered: Set<string>;
	collected: Set<string>;
	total: number;
	collectedCount: number;
	collectedHands: HandDigest[];
}

// live hand

interface LiveHand {
	snapshot: HandSnapshot;
	session: HandSession;
	batch: number;
	queue: Promise<void>;
	unsubscribe: () => void;
	disposed: boolean;
	stopRequested: boolean;
	reported: boolean;
	collected: boolean;
	lastUpdate: number;
	counted: number;
	countedMessages: WeakSet<object>;
	toolCounts: Map<string, number>;
	countedToolCalls: Set<string>;
	thinkingTimes: Map<number, { startedAt: number; endedAt?: number }[]>;
	seenSteps: Set<string>;
	stalls: number;
	nudged: boolean;
	wrapRequested: boolean;
	wrapTurns: number;
	toolsClosed: boolean;
}

// RUNTIME ---------------------------------------------------------------------

class HandsRuntime {
	private readonly live = new Map<string, LiveHand>();
	private readonly collectedHistory = new Map<string, HandDigest>();
	private nextNumber = 0;
	private currentBatch = 0;
	private startGeneration = 0;
	private startedCount = 0;
	private collectedCount = 0;
	private closed = false;

	private readonly host: HandsHost;

	constructor(host: HandsHost) {
		this.host = host;
	}

	private emit(event: HandsEvent): void {
		try {
			this.host.emit(event);
		} catch {
			// best effort
		}
	}

	async start(
		tasks: ReadonlyArray<{
			kind: HandKind;
			input: Record<string, unknown>;
			note?: string;
		}>,
		context?: string,
	): Promise<HandSnapshot[]> {
		if (this.closed) throw new Error("Hands closed");
		const running = [...this.live.values()].filter(
			(live) => live.snapshot.status === "running",
		).length;
		if (running + tasks.length > MAX_HANDS) {
			throw new Error(
				`Too many running hands: ${running} running + ` +
					`${tasks.length} requested exceeds ${MAX_HANDS}. ` +
					"Wait for a running hand to finish or close one, then retry",
			);
		}
		const shared = context?.trim().slice(0, MAX_HANDS_CONTEXT_CHARS);
		const startedAt = Date.now();
		let generation = this.startGeneration;
		if (running === 0) {
			generation = ++this.startGeneration;
			this.closeAll();
			this.currentBatch++;
			this.nextNumber = 0;
		}
		const batch = this.currentBatch;
		const hands: HandSnapshot[] = tasks.map(({ kind, input, note }) => {
			const index = this.nextNumber++;
			const task = handInputMessage(kind, input, note, shared);
			const text = sanitizeText(task);
			return {
				id: `hand-${batch}-${startedAt}-${index}`,
				index,
				title: `Hand ${index + 1}`,
				kind,
				task,
				status: "running",
				transcript: [{ role: "user", id: "task", text }],
				toolCounts: {},
				startedAt,
			};
		});
		this.startedCount += hands.length;
		this.emit({ type: "hands_started", hands });

		await Promise.all(
			hands.map(async (hand) => {
				try {
					const session = await this.host.createSession(
						hand.index,
						hand.kind,
					);
					if (this.closed || generation !== this.startGeneration) {
						try {
							session.dispose();
						} catch {
							// cleanup
						}
						if (!this.closed) {
							hand.status = "cancelled";
							hand.finishedAt = Date.now();
							this.emit({ type: "hands_updated", hand });
						}
						return;
					}
					const live: LiveHand = {
						snapshot: hand,
						session,
						batch,
						queue: Promise.resolve(),
						unsubscribe: () => {},
						disposed: false,
						stopRequested: false,
						reported: false,
						collected: false,
						lastUpdate: 0,
						counted: 0,
						countedMessages: new WeakSet(),
						toolCounts: new Map(),
						countedToolCalls: new Set(),
						thinkingTimes: new Map(),
						seenSteps: new Set(),
						stalls: 0,
						nudged: false,
						wrapRequested: false,
						wrapTurns: 0,
						toolsClosed: false,
					};
					live.unsubscribe = session.subscribe((event) =>
						this.handleSessionEvent(live, event),
					);
					this.installLoopWatch(live);
					this.live.set(hand.id, live);
					live.queue = this.runTurn(live, hand.task, true);
				} catch (error) {
					if (this.closed) return;
					if (generation !== this.startGeneration) {
						hand.status = "cancelled";
						hand.finishedAt = Date.now();
						this.emit({ type: "hands_updated", hand });
						return;
					}
					hand.status = "failed";
					hand.error = sanitizeText(toErrorMessage(error));
					hand.finishedAt = Date.now();
					this.emit({ type: "hands_updated", hand });
					try {
						this.host.wake?.(formatHandFinished(hand), hand.id, true);
					} catch {
						// best effort
					}
				}
			}),
		);

		const initialTurns = hands
			.map((hand) => this.live.get(hand.id)?.queue)
			.filter((queue): queue is Promise<void> => queue !== undefined);
		void Promise.all(initialTurns)
			.catch(() => undefined)
			.then(() => {
				if (this.closed) return;
				this.emit({ type: "hands_finished", hands });
			});

		return hands;
	}

	snapshots(): HandSnapshot[] {
		return [...this.live.values()].map((live) => live.snapshot);
	}

	read(handRef: string): HandSnapshot {
		if (!handRef.trim()) throw new Error("Missing hand title");
		const live = this.find(handRef)[0];
		if (!live) throw new Error(`No live hand: ${handRef}`);
		if (live.snapshot.status !== "running") {
			live.reported = true;
			this.markCollected(live);
			this.host.cancelWake?.(live.snapshot.id);
		}
		return live.snapshot;
	}

	async wait(handRef?: string, signal?: AbortSignal): Promise<WaitResult> {
		const ref = handRef?.trim();
		if (ref) {
			const [live] = this.find(ref);
			const onAbort = () => {
				live.stopRequested = true;
				this.host.cancelWake?.(live.snapshot.id);
				live.session.abort();
			};
			signal?.addEventListener("abort", onAbort, { once: true });
			try {
				await raceAbort(live.queue, signal);
			} finally {
				signal?.removeEventListener("abort", onAbort);
			}
			live.reported = true;
			this.markCollected(live);
			this.host.cancelWake?.(live.snapshot.id);
			return {
				hands: [live.snapshot],
				delivered: new Set([live.snapshot.id]),
				collected: new Set([live.snapshot.id]),
				total: this.startedCount,
				collectedCount: this.collectedCount,
				collectedHands: [...this.collectedHistory.values()],
			};
		}

		const targets = this.find();
		const onAbort = () => {
			for (const live of targets) {
				live.stopRequested = true;
				this.host.cancelWake?.(live.snapshot.id);
				live.session.abort();
			}
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		const canceledWakes = new Map<string, boolean>();
		const cancelWake = (live: LiveHand): boolean => {
			const cached = canceledWakes.get(live.snapshot.id);
			if (cached !== undefined) return cached;
			const canceled = this.host.cancelWake?.(live.snapshot.id) === true;
			canceledWakes.set(live.snapshot.id, canceled);
			return canceled;
		};
		const deliverable = (live: LiveHand): boolean =>
			live.snapshot.status !== "running" &&
			(!live.reported || cancelWake(live));

		try {
			if (!targets.some((live) => deliverable(live))) {
				const pending = targets.filter((live) => !live.reported);
				if (pending.length > 0) {
					await raceAbort(
						Promise.race(
							pending.map((live) =>
								live.queue.then(
									() => undefined,
									() => undefined,
								),
							),
						),
						signal,
					);
				}
			}
		} finally {
			signal?.removeEventListener("abort", onAbort);
		}

		const delivered = new Set<string>();
		for (const live of targets) {
			if (!deliverable(live)) continue;
			live.reported = true;
			this.markCollected(live);
			delivered.add(live.snapshot.id);
		}
		const collected = new Set(
			targets
				.filter((live) => live.collected)
				.map((live) => live.snapshot.id),
		);
		return {
			hands: targets.map((live) => live.snapshot),
			delivered,
			collected,
			total: this.startedCount,
			collectedCount: this.collectedCount,
			collectedHands: [...this.collectedHistory.values()],
		};
	}

	async note(handRef: string, message: string): Promise<HandSnapshot> {
		if (!handRef.trim()) throw new Error("Missing hand title");
		const [live] = this.find(handRef);
		const next = live.queue.then(() =>
			this.runTurn(live, `Coordinator note:\n${message.trim()}`),
		);
		live.queue = next.catch(() => undefined);
		return live.snapshot;
	}

	async talk(
		handRef: string,
		message: string,
		signal?: AbortSignal,
	): Promise<HandSnapshot> {
		if (!handRef.trim()) throw new Error("Missing hand title");
		const [live] = this.find(handRef);
		const next = live.queue.then(() => this.runTurn(live, message));
		live.queue = next.catch(() => undefined);
		const onAbort = () => {
			live.stopRequested = true;
			live.session.abort();
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		try {
			await raceAbort(next, signal);
		} finally {
			signal?.removeEventListener("abort", onAbort);
		}
		live.reported = true;
		this.markCollected(live);
		this.host.cancelWake?.(live.snapshot.id);
		return live.snapshot;
	}

	closeCollected(): void {
		for (const live of [...this.live.values()]) {
			if (live.snapshot.status === "running" || !live.collected) continue;
			this.close(live);
		}
	}

	private markCollected(live: LiveHand): void {
		if (live.collected) return;
		live.collected = true;
		if (live.batch !== this.currentBatch) return;
		this.collectedCount++;
		this.collectedHistory.set(live.snapshot.id, digestHand(live.snapshot));
	}

	private resetProgress(): void {
		this.startedCount = 0;
		this.collectedCount = 0;
		this.collectedHistory.clear();
	}

	cancelAll(): number {
		this.startGeneration++;
		return this.closeAll();
	}

	private closeAll(): number {
		const count = this.live.size;
		for (const live of [...this.live.values()]) this.close(live);
		this.resetProgress();
		return count;
	}

	private close(live: LiveHand): void {
		this.host.cancelWake?.(live.snapshot.id);
		try {
			this.recordUsage(live);
			refreshTranscript(
				live.snapshot,
				live.session,
				live.thinkingTimes,
				live.toolCounts,
			);
		} catch {
			// cleanup
		}
		live.disposed = true;
		try {
			live.unsubscribe();
		} catch {
			// cleanup
		}
		if (live.snapshot.status === "running") {
			live.snapshot.status = "cancelled";
		}
		stopRunningTools(live.snapshot);
		live.snapshot.finishedAt ??= Date.now();
		try {
			live.session.abort();
		} catch {
			// cleanup
		}
		try {
			live.session.dispose();
		} catch {
			// cleanup
		}
		this.live.delete(live.snapshot.id);
		if (this.live.size === 0) this.resetProgress();
		this.emit({ type: "hands_updated", hand: live.snapshot });
	}

	dispose(): void {
		this.closed = true;
		for (const live of this.live.values()) {
			live.disposed = true;
			this.host.cancelWake?.(live.snapshot.id);
			try {
				live.unsubscribe();
			} catch {
				// cleanup
			}
			try {
				live.session.abort();
			} catch {
				// cleanup
			}
			try {
				live.session.dispose();
			} catch {
				// cleanup
			}
		}
		this.live.clear();
		this.resetProgress();
	}

	private find(handRef?: string): LiveHand[] {
		const ref = handRef?.trim();
		if (!ref) {
			if (this.live.size === 0) throw new Error("No live hands");
			return [...this.live.values()];
		}
		const hand = [...this.live.values()].find(
			(live) =>
				live.snapshot.id === ref ||
				live.snapshot.title.toLowerCase() === ref.toLowerCase(),
		);
		if (!hand) {
			const names = [...this.live.values()]
				.map((live) => live.snapshot.title)
				.join(", ");
			throw new Error(`No live hand: ${ref}${names ? ` (${names})` : ""}`);
		}
		return [hand];
	}

	private handleSessionEvent(live: LiveHand, event: unknown): void {
		if (live.disposed) return;
		const type = (event as { type?: unknown }).type;
		if (
			type !== "message_start" &&
			type !== "message_update" &&
			type !== "message_end" &&
			type !== "tool_execution_start" &&
			type !== "tool_execution_end" &&
			type !== "agent_end"
		) {
			return;
		}

		if (type === "tool_execution_start") this.countToolStart(live, event);

		const now = Date.now();
		if (
			type === "message_start" ||
			type === "message_update" ||
			type === "message_end"
		) {
			const message = (event as { message?: AgentMessage }).message;
			if (message?.role === "assistant") {
				this.trackThinking(
					live,
					message as AssistantMessage,
					type !== "message_end",
					now,
				);
			}
		}
		if (
			type === "message_update" &&
			now - live.lastUpdate < HANDS_UPDATE_INTERVAL_MS
		)
			return;
		live.lastUpdate = now;
		try {
			if (type === "message_end") this.recordUsage(live);
			refreshTranscript(
				live.snapshot,
				live.session,
				live.thinkingTimes,
				live.toolCounts,
			);
		} catch {
			// bad state
			return;
		}
		this.emit({ type: "hands_updated", hand: live.snapshot });
	}

	private countToolStart(live: LiveHand, event: unknown): void {
		const { toolCallId, toolName, parentToolCallId } = event as {
			toolCallId?: unknown;
			toolName?: unknown;
			parentToolCallId?: unknown;
		};
		if (parentToolCallId) return;
		if (typeof toolCallId !== "string" || !toolCallId) return;
		if (typeof toolName !== "string" || !toolName) return;
		if (live.countedToolCalls.has(toolCallId)) return;
		live.countedToolCalls.add(toolCallId);
		live.toolCounts.set(toolName, (live.toolCounts.get(toolName) ?? 0) + 1);
	}

	private trackThinking(
		live: LiveHand,
		message: AssistantMessage,
		streaming: boolean,
		now: number,
	): void {
		const runs = thinkingRuns(message);
		if (runs.length === 0) return;

		const timings = live.thinkingTimes.get(message.timestamp) ?? [];
		runs.forEach((run, index) => {
			const startedAt = index === 0 ? message.timestamp : now;
			const timing = timings[index] ?? { startedAt };
			timings[index] = timing;
			if (!streaming || run.settled) timing.endedAt ??= now;
		});
		live.thinkingTimes.set(message.timestamp, timings);
	}

	private installLoopWatch(live: LiveHand): void {
		const agent = live.session.agent;
		const previousFinishTurn = agent.finishTurn;
		agent.finishTurn = async (turn, signal) => {
			const previous = await previousFinishTurn?.(turn, signal);
			if (previous && previous.action === "end") return previous;
			const decision = await this.inspectTurn(live, turn);
			return (
				decision ?? (previous as { action: "continue" | "end" } | undefined)
			);
		};

		const previousBeforeToolCall = agent.beforeToolCall;
		agent.beforeToolCall = async (context, signal) => {
			if (live.toolsClosed)
				return { block: true, reason: HAND_TOOLS_CLOSED };
			return previousBeforeToolCall?.(context, signal);
		};
	}

	private async inspectTurn(
		live: LiveHand,
		turn: AgentTurnContext,
	): Promise<{ action: "end" } | undefined> {
		if (live.disposed || live.stopRequested) return undefined;
		if (
			turn.message.stopReason === "aborted" ||
			turn.message.stopReason === "error"
		)
			return undefined;

		if (live.wrapRequested) {
			if (textFromContent(turn.message.content).trim())
				return { action: "end" };
			live.wrapTurns += 1;
			return live.wrapTurns >= MAX_HAND_WRAP_TURNS
				? { action: "end" }
				: undefined;
		}

		const step = stepFingerprint(turn);
		if (!step) return undefined;

		if (live.seenSteps.has(step)) {
			live.stalls += 1;
		} else {
			live.seenSteps.add(step);
			live.stalls = 0;
			live.nudged = false;
		}

		if (live.stalls >= MAX_HAND_STALLS) {
			await this.closeToolsForRun(live);
			return undefined;
		}
		if (live.stalls >= HAND_NUDGE_AFTER_STALLS && !live.nudged) {
			live.nudged = true;
			await this.steer(live, HAND_STALL_NUDGE);
		}
		return undefined;
	}

	private async closeToolsForRun(live: LiveHand): Promise<void> {
		if (live.wrapRequested) return;
		live.wrapRequested = true;
		live.toolsClosed = true;
		await this.steer(live, HAND_WRAP_PROMPT);
	}

	private async steer(live: LiveHand, text: string): Promise<void> {
		try {
			await live.session.steer?.(text);
		} catch {
			// best effort
		}
	}

	private async runTurn(
		live: LiveHand,
		message: string,
		wake = false,
	): Promise<void> {
		if (live.disposed) return;
		live.stopRequested = false;
		live.seenSteps.clear();
		live.stalls = 0;
		live.nudged = false;
		live.wrapRequested = false;
		live.wrapTurns = 0;
		live.toolsClosed = false;
		if (!wake) this.host.cancelWake?.(live.snapshot.id);
		live.reported = false;
		const hand = live.snapshot;
		hand.status = "running";
		hand.error = undefined;
		hand.result = undefined;
		hand.finishedAt = undefined;
		this.emit({ type: "hands_updated", hand });

		const turnStart = live.session.agent.state.messages.length;
		const resultParts: string[] = [];

		try {
			let errorMessage: string | undefined;
			let cancelled = false;
			let previousText = "";
			let repeatedText = 0;
			for (let attempt = 0; ; attempt++) {
				await live.session.prompt(
					attempt === 0 ? message : HAND_CONTINUATION_PROMPT,
				);
				if (live.disposed) return;
				if (live.stopRequested) {
					cancelled = true;
					break;
				}
				const turnMessages =
					live.session.agent.state.messages.slice(turnStart);
				if (turnMessages.some(isAbortedHandMessage)) {
					cancelled = true;
					break;
				}
				const error = findHandError(turnMessages);
				if (error) {
					errorMessage = error;
					break;
				}
				const lastAssistant = findLastAssistant(turnMessages);
				const text = lastAssistantText(turnMessages);
				if (text) resultParts.push(text);
				if (lastAssistant?.stopReason !== "length") break;

				if (text === previousText) repeatedText++;
				else {
					previousText = text;
					repeatedText = 0;
				}
				if (repeatedText >= 2) {
					throw new Error(
						"Hand kept hitting the output limit without adding new text.",
					);
				}
				if (attempt >= MAX_HAND_CONTINUATIONS) {
					throw new Error("Hand kept hitting the output limit.");
				}
			}
			if (cancelled) {
				hand.status = "cancelled";
			} else if (errorMessage) {
				hand.status = "failed";
				hand.error = sanitizeText(errorMessage);
			} else if (live.wrapRequested && resultParts.length === 0) {
				hand.status = "failed";
				hand.error =
					"The hand stopped after repeated steps produced no new " +
					"evidence and returned no artifact.";
			} else {
				hand.status = "done";
				hand.result =
					resultParts.length > 0
						? normalizeArtifact(resultParts.join(""))
						: "Finished";
			}
		} catch (error) {
			if (live.disposed) return;
			if (live.stopRequested) {
				hand.status = "cancelled";
			} else {
				hand.status = "failed";
				hand.error = sanitizeText(toErrorMessage(error));
			}
		} finally {
			live.toolsClosed = false;
			if (!live.disposed) {
				this.recordUsage(live);
				stopRunningTools(hand);
				hand.finishedAt = Date.now();
				try {
					refreshTranscript(
						hand,
						live.session,
						live.thinkingTimes,
						live.toolCounts,
					);
				} catch {
					// cleanup
				}
				this.emit({ type: "hands_updated", hand });
				if (wake && this.host.wake && hand.status !== "cancelled") {
					try {
						this.host.wake(
							formatHandFinished(hand),
							hand.id,
							hand.status === "failed",
						);
						live.reported = true;
					} catch {
						// cleanup
					}
				}
			}
		}
	}

	private recordUsage(live: LiveHand): void {
		const messages = live.session.agent.state.messages;
		if (messages.length < live.counted) live.counted = 0;

		for (let index = live.counted; index < messages.length; index++) {
			const message = messages[index];
			if (
				!message ||
				message.role !== "assistant" ||
				live.countedMessages.has(message)
			)
				continue;

			const usage = (message as AssistantMessage).usage;
			if (!usage) continue;
			if (usage.totalTokens === 0 && usage.cost.total === 0) continue;

			const assistant = message as AssistantMessage;
			live.countedMessages.add(message);
			this.host.recordUsage?.(
				assistant.provider,
				assistant.responseModel ?? assistant.model,
				usage,
				{ handId: live.snapshot.id, handKind: live.snapshot.kind },
			);
		}

		live.counted = messages.length;
	}
}

// TOOL ------------------------------------------------------------------------

export type HandsTool = ToolDefinition<typeof HandsParams, HandsDetails> & {
	closeCollected(): void;
	cancelAll(): number;
	dispose(): void;
};

// hands tool

export function createHandsTool(host: HandsHost): HandsTool {
	const runtime = new HandsRuntime(host);

	return {
		name: HANDS_TOOL_NAME,
		executionMode: "sequential",
		label: "Hands",
		description: [
			"Hands are parallel workers for independent parts of a task, prefer " +
				"them " +
				"when scouting, digging, running, reviewing, or building can " +
				"happen " +
				"independently, then work from their artifacts, work directly " +
				"when the " +
				"task is simple, tightly coupled, or the user explicitly asks you " +
				"not " +
				"to use hands",
			"Hands are role-bound workers, not general chats. Each takes a typed " +
				"" +
				"input and returns an artifact.",
			`Roles: ${HAND_KIND_HELP}`,
			"Action start: create hands from hands[] with a role and its input; " +
				"it returns while they work.",
			"Action read: return one hand's complete artifact, or its current " +
				"progress " +
				"while it runs; optionally pass offset or limit to read a window.",
			"Action wait: omit hand to wait for the next finished hand, or pass " +
				"hand " +
				"to wait for one. Results are complete by default.",
			"Action talk: send one missing fact or continuation. Do not assign a " +
				"new task.",
			"Action merge: combine completed scout, digger, and critic artifacts " +
				"into " +
				"one deduped JSON object before reading them one by one. Every " +
				"artifact " +
				"reports confidence from 0 to 1; low or missing confidence is a " +
				"claim to " +
				"verify, not a conclusion.",
			`You can run up to ${MAX_HANDS} hands at once. ` +
				"Finished hands stay readable for the rest of the turn; collected " +
				"hands close automatically",
		].join(" "),
		promptSnippet:
			"hands: parallel role workers (scout, digger, runner, critic, " +
			"builder), " +
			"prefer them when work splits into independent parts",
		promptGuidelines: [
			"When a request has independent parts, prefer hands for those parts " +
				"then " +
				"work from their artifacts, keep simple or tightly coupled work " +
				"direct, " +
				"and respect a request not to use hands",
			"Route by role when useful: scout maps, digger traces, runner " +
				"executes, " +
				"critic verifies, builder edits",
			"Fill the typed input slots, hands start fresh and see only their " +
				"input, " +
				"use parallel hands only for independent work",
			"Use note for a running hand that should keep working; use talk when " +
				"you need a reply",
			"Artifacts are complete by default, use read for progress or a " +
				"specific window " +
				"and merge for several artifacts, collected hands close " +
				"automatically",
			"Give scouts and diggers read-only work, runners commands, critics " +
				"verification, " +
				"and builders edits; a digger has no shell",
			"Give a builder the project's own test command and a balanced file " +
				"set, and use " +
				"a critic to verify a diff or claim before trusting builder output",
			"Check each artifact's confidence and open questions, and verify " +
				"low-confidence " +
				"or missing-confidence claims before relying on them",
			"If the tree is already dirty, capture a baseline diff before " +
				"builders start and " +
				"compare against it before reporting",
		],
		parameters: HandsParams,
		async execute(_toolCallId, params, signal) {
			const abortedResult = () => ({
				content: [{ type: "text" as const, text: "Aborted" }],
				details: { hands: [], aborted: true },
				isError: true,
			});
			const result = (
				text: string,
				hands: readonly HandSnapshot[] = [],
				isError = false,
				delivered?: Iterable<string>,
				collected?: Iterable<string>,
				total?: number,
				collectedCount?: number,
				collectedHands?: readonly HandDigest[],
			) => ({
				content: [{ type: "text" as const, text }],
				details: {
					hands: hands.map(digestHand),
					...(delivered ? { delivered: [...delivered] } : {}),
					...(collected ? { collected: [...collected] } : {}),
					...(total === undefined ? {} : { total }),
					...(collectedCount === undefined ? {} : { collectedCount }),
					...(collectedHands
						? { collectedHands: [...collectedHands] }
						: {}),
				},
				isError,
			});

			if (signal?.aborted) return abortedResult();
			try {
				switch (params.action) {
					case "start": {
						const tasks = (params.hands ?? [])
							.map((hand) => ({
								kind: hand.kind,
								input: hand.input as Record<string, unknown>,
								note: hand.note,
							}))
							.slice(0, MAX_HANDS);
						if (tasks.length === 0) {
							return result("No hand tasks were provided");
						}
						const hands = await runtime.start(tasks, params.context);
						if (signal?.aborted) return abortedResult();
						const overlap = overlapHint(tasks);
						return result(
							`${formatStartedHands(hands)}${overlap ? `\n\n${overlap}` : ""}`,
							hands,
						);
					}

					case "read": {
						const handRef = params.hand?.trim();
						if (!handRef)
							return result(
								'Read needs a hand title, such as "Hand 1".',
							);
						const window = readWindow(params.offset, params.limit);
						const hand = runtime.read(handRef);
						return result(formatHand(hand, window.offset, window.limit), [
							hand,
						]);
					}

					case "wait": {
						const handRef = params.hand?.trim();
						const waited = await runtime.wait(handRef, signal);
						return result(
							handRef
								? formatHandsSummary(waited.hands)
								: formatWaitSummary(waited.hands, waited.delivered),
							waited.hands,
							false,
							waited.delivered,
							waited.collected,
							waited.total,
							waited.collectedCount,
							waited.collectedHands,
						);
					}

					case "note": {
						const handRef = params.hand?.trim();
						const message = params.message?.trim();
						if (!handRef)
							return result(
								'Note needs a hand title, such as "Hand 1".',
							);
						if (!message) return result("Note needs a message");
						const hand = await runtime.note(handRef, message);
						return result(`Note queued for ${hand.title}.`, [hand]);
					}

					case "merge": {
						const hands = runtime.snapshots();
						return result(mergeHandArtifacts(hands), hands);
					}

					case "talk": {
						const handRef = params.hand?.trim();
						const message = params.message?.trim();
						if (!handRef)
							return result(
								'Talk needs a hand title, such as "Hand 1".',
							);
						if (!message) return result("Talk needs a message.");
						const hand = await runtime.talk(handRef, message, signal);
						return result(formatHandsSummary([hand]), [hand]);
					}
				}
			} catch (error) {
				if (signal?.aborted) return abortedResult();
				const reason = toErrorMessage(error);
				return result(
					formatHandFailure(reason, handFailureNext(params.action)),
					[],
					true,
				);
			}
		},

		closeCollected(): void {
			runtime.closeCollected();
		},

		cancelAll(): number {
			return runtime.cancelAll();
		},

		dispose(): void {
			runtime.dispose();
		},
	};
}
