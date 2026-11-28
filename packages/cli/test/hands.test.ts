// HANDS -----------------------------------------------------------------------

import type {
	AgentMessage,
	AgentTurnContext,
	BeforeToolCallContext,
	BeforeToolCallResult,
	FinishTurn,
} from "@huranth/gama-agent-core";
import { describe, expect, test, vi } from "vitest";
import {
	buildHandTranscript,
	createHandsTool,
	formatHandsSummary,
	HAND_KINDS,
	type HandKind,
	type HandSession,
	type HandSnapshot,
	type HandsEvent,
	type HandsTool,
	MAX_HANDS,
	queueHandAbortNote,
} from "../src/core/hands.ts";

// TYPES -----------------------------------------------------------------------

interface FakeSessionOptions {
	runaway?: { requests: number; repeat?: boolean; progress?: boolean };
	failOn?: number;
	failMessage?: string;
	gateFirstPrompt?: Promise<void>;
	gateAfterAssistant?: Promise<void>;
	usage?: Record<string, unknown>;
	thinking?: boolean;
	stream?: {
		timestamp: number;
		run: (
			assistant: { content: unknown[]; timestamp: number },
			emit: (event: unknown) => void,
		) => Promise<void>;
	};
	reply?: string;
	continuationReply?: string;
	lengthEveryReply?: boolean;
	uniqueReplies?: boolean;
	prelude?: string;
	wrapReply?: string;
	stopReason?: string;
	onSteer?: (text: string) => void;
	onReady?: (control: {
		messages: AgentMessage[];
		emit: (event: unknown) => void;
	}) => void;
}

// fake session

function createFakeSession(options: FakeSessionOptions = {}): HandSession {
	const messages: AgentMessage[] = [];
	let promptCount = 0;
	let aborted = false;
	const listeners = new Set<(event: unknown) => void>();
	const emit = (event: unknown) => {
		for (const listener of listeners) listener(event);
	};
	let finishTurn: FinishTurn | undefined;
	let beforeToolCall:
		| ((
				context: BeforeToolCallContext,
				signal?: AbortSignal,
		  ) => Promise<BeforeToolCallResult | undefined>)
		| undefined;
	const finish = (turn: AgentTurnContext) => finishTurn?.(turn, undefined);
	const toolResult = (
		toolCallId: string,
		toolName: string,
		text: string,
		isError = false,
	): AgentMessage =>
		({
			role: "toolResult",
			toolCallId,
			toolName,
			content: [{ type: "text", text }],
			isError,
			timestamp: Date.now(),
		}) as AgentMessage;
	const pushAssistant = (content: unknown[], stopReason = "end") => {
		const assistant = {
			role: "assistant",
			content,
			provider: "test",
			model: "test/model",
			usage: options.usage,
			timestamp: Date.now(),
			stopReason,
		} as unknown as AgentMessage;
		messages.push(assistant);
		emit({ type: "message_start", message: assistant });
		emit({ type: "message_end", message: assistant });
		return assistant;
	};

	const session = {
		agent: {
			get state() {
				return { messages, streamingMessage: undefined };
			},
			get finishTurn() {
				return finishTurn;
			},
			set finishTurn(value: FinishTurn | undefined) {
				finishTurn = value;
			},
			get beforeToolCall() {
				return beforeToolCall;
			},
			set beforeToolCall(value:
				| ((
						context: BeforeToolCallContext,
						signal?: AbortSignal,
				  ) => Promise<BeforeToolCallResult | undefined>)
				| undefined,) {
				beforeToolCall = value;
			},
		},
		subscribe(listener: (event: unknown) => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		steer(text: string) {
			options.onSteer?.(text);
		},
		async prompt(task: string) {
			promptCount++;
			const user = {
				role: "user",
				content: [{ type: "text", text: task }],
				timestamp: Date.now(),
			} as AgentMessage;
			messages.push(user);
			emit({ type: "message_start", message: user });
			emit({ type: "message_end", message: user });

			if (options.gateFirstPrompt && promptCount === 1) {
				await options.gateFirstPrompt;
			}
			if (options.failOn === promptCount) {
				throw new Error(options.failMessage ?? "hand broke");
			}

			if (options.stream && promptCount === 1) {
				const assistant = {
					role: "assistant",
					content: [] as unknown[],
					provider: "test",
					model: "test/model",
					timestamp: options.stream.timestamp,
					stopReason: "end",
				};
				messages.push(assistant as unknown as AgentMessage);
				await options.stream.run(assistant, emit);
				emit({ type: "agent_end" });
				return;
			}

			if (!options.runaway) {
				const text =
					promptCount === 1
						? (options.reply ?? `finished ${task}`)
						: options.uniqueReplies
							? `continued ${promptCount}`
							: (options.continuationReply ?? `finished ${task}`);
				const content = options.thinking
					? [
							{ type: "thinking", thinking: "first" },
							{ type: "text", text },
							{ type: "thinking", thinking: "second" },
						]
					: [{ type: "text", text }];
				pushAssistant(
					content,
					options.lengthEveryReply
						? "length"
						: promptCount === 1
							? (options.stopReason ?? "end")
							: "end",
				);
				if (options.gateAfterAssistant) await options.gateAfterAssistant;
				emit({ type: "agent_end" });
				return;
			}

			let emittedText = false;
			if (options.prelude)
				pushAssistant([{ type: "text", text: options.prelude }]);
			for (let index = 0; index < options.runaway.requests; index++) {
				if (aborted) break;
				const progressed =
					options.runaway.progress === true && index % 2 === 1;
				const name = progressed ? "edit" : "read";
				const args =
					options.runaway.repeat && !progressed
						? { path: "src/a.ts" }
						: { path: `src/a-${index}.ts` };
				const toolCallId = `tool-${promptCount}-${index}`;
				const toolCall = {
					role: "assistant",
					content: [
						{ type: "toolCall", id: toolCallId, name, arguments: args },
					],
					provider: "test",
					model: "test/model",
					timestamp: Date.now(),
					stopReason: "toolUse",
				} as unknown as AgentMessage;
				messages.push(toolCall);
				emit({ type: "message_start", message: toolCall });
				emit({ type: "message_end", message: toolCall });

				const blocked = await beforeToolCall?.(
					{
						assistantMessage: toolCall as never,
						toolCall: {
							type: "toolCall",
							id: toolCallId,
							name,
							arguments: args,
						},
						args,
						context: { messages, tools: [] },
					},
					undefined,
				);
				emit({
					type: "tool_execution_start",
					toolCallId,
					toolName: name,
					args,
				});

				if (blocked?.block) {
					const result = toolResult(
						toolCallId,
						name,
						blocked.reason ?? "blocked",
						true,
					);
					messages.push(result);
					emit({
						type: "tool_execution_end",
						toolCallId,
						toolName: name,
						result: {
							content: [
								{ type: "text", text: blocked.reason ?? "blocked" },
							],
						},
						isError: true,
					});
					emit({ type: "message_start", message: result });
					emit({ type: "message_end", message: result });
					const reply =
						options.wrapReply ?? options.reply ?? `finished ${task}`;
					const wrapAssistant = pushAssistant([
						{ type: "text", text: reply },
					]);
					emittedText = true;
					await finish({
						message: wrapAssistant as never,
						toolResults: [],
						context: { messages },
						newMessages: messages,
					});
					break;
				}

				const result = toolResult(
					toolCallId,
					name,
					progressed ? `edited ${index}` : "ok",
				);
				messages.push(result);
				emit({
					type: "tool_execution_end",
					toolCallId,
					toolName: name,
					result: {
						content: [
							{
								type: "text",
								text: progressed ? `edited ${index}` : "ok",
							},
						],
					},
					isError: false,
				});
				emit({ type: "message_start", message: result });
				emit({ type: "message_end", message: result });
				const decision = await finish({
					message: toolCall as never,
					toolResults: [result as never],
					context: { messages },
					newMessages: messages,
				});
				if (decision?.action === "end") break;
			}
			if (!emittedText && !aborted) {
				pushAssistant([
					{ type: "text", text: options.reply ?? `finished ${task}` },
				]);
			}
			if (options.gateAfterAssistant) await options.gateAfterAssistant;
			emit({ type: "agent_end" });
		},
		abort() {
			aborted = true;
		},
		dispose() {
			listeners.clear();
		},
	};

	options.onReady?.({ messages, emit });

	return session as unknown as HandSession;
}

// execute

function execute(
	tool: HandsTool,
	params: Parameters<HandsTool["execute"]>[1],
	signal?: AbortSignal,
) {
	return tool.execute("call", params, signal, undefined, {} as never);
}

// updated hand

function lastUpdatedHand(events: HandsEvent[]): HandSnapshot | undefined {
	return events
		.filter(
			(event): event is Extract<HandsEvent, { type: "hands_updated" }> =>
				event.type === "hands_updated",
		)
		.at(-1)?.hand;
}

describe("hands", () => {
	test("carries thinking timings into the transcript", () => {
		const message = {
			role: "assistant",
			content: [{ type: "thinking", thinking: "look around" }],
			timestamp: 7,
			stopReason: "stop",
		} as unknown as AgentMessage;
		const thinking = new Map([[7, [{ startedAt: 10, endedAt: 20 }]]]);

		const transcript = buildHandTranscript([message], undefined, thinking);
		const assistant = transcript.find((item) => item.role === "assistant");

		expect(
			assistant?.role === "assistant" ? assistant.thinking : undefined,
		).toEqual([{ startedAt: 10, endedAt: 20 }]);
	});

	test("marks the in-flight assistant message as streaming", () => {
		const streaming = {
			role: "assistant",
			content: [{ type: "text", text: "partial answer" }],
			timestamp: 9,
			stopReason: "pending",
		} as unknown as AgentMessage;

		const transcript = buildHandTranscript([], streaming);
		const assistant = transcript.find((item) => item.role === "assistant");

		expect(
			assistant?.role === "assistant" ? assistant.streaming : undefined,
		).toBe(true);
		expect(
			assistant?.role === "assistant" ? assistant.message : undefined,
		).toBe(streaming);
	});

	test("tracks each thinking run separately", async () => {
		const events: HandsEvent[] = [];
		const tool = createHandsTool({
			emit: (event) => events.push(event),
			createSession: async () => createFakeSession({ thinking: true }),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "think" } }],
		});
		await execute(tool, { action: "wait" });

		const updated = events
			.filter(
				(event): event is Extract<HandsEvent, { type: "hands_updated" }> =>
					event.type === "hands_updated",
			)
			.at(-1);
		const assistant = updated?.hand.transcript.find(
			(item) => item.role === "assistant",
		);
		expect(
			assistant?.role === "assistant" ? assistant.thinking?.length : 0,
		).toBe(2);
		tool.dispose();
	});

	test("times a late reasoning summary from the message start", async () => {
		const T = 1_000_000;
		const events: HandsEvent[] = [];
		const tool = createHandsTool({
			emit: (event) => events.push(event),
			createSession: async () =>
				createFakeSession({
					stream: {
						timestamp: T,
						run: async (assistant, emit) => {
							assistant.content = [{ type: "text", text: "working..." }];
							vi.setSystemTime(T + 2000);
							emit({ type: "message_update", message: assistant });
							assistant.content = [
								{ type: "text", text: "working..." },
								{ type: "thinking", thinking: "summary lines" },
							];
							vi.setSystemTime(T + 3000);
							emit({ type: "message_update", message: assistant });
							vi.setSystemTime(T + 4000);
							emit({ type: "message_end", message: assistant });
						},
					},
				}),
		});

		vi.useFakeTimers();
		try {
			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "summarize" } },
				],
			});
			await execute(tool, { action: "wait" });
		} finally {
			vi.useRealTimers();
		}

		const updated = events
			.filter(
				(event): event is Extract<HandsEvent, { type: "hands_updated" }> =>
					event.type === "hands_updated",
			)
			.at(-1);
		const assistant = updated?.hand.transcript.find(
			(item) => item.role === "assistant",
		);
		expect(
			assistant?.role === "assistant" ? assistant.thinking : undefined,
		).toEqual([{ startedAt: T, endedAt: T + 4000 }]);
		tool.dispose();
	});

	test("starts live hands, waits, then talks follow-ups", async () => {
		const events: HandsEvent[] = [];
		const created: Array<{ index: number; kind: HandKind }> = [];
		let releaseFirst: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		const tool = createHandsTool({
			emit: (event) => events.push(event),
			createSession: async (index, kind) => {
				created.push({ index, kind });
				return createFakeSession({
					gateFirstPrompt: index === 0 ? gate : undefined,
				});
			},
		});

		const started = await execute(tool, {
			action: "start",
			hands: [
				{
					kind: "scout",
					input: { root: "src", question: "check the login flow" },
				},
				{ kind: "builder", input: { goal: "check the logout flow" } },
			],
		});

		expect(created).toEqual([
			{ index: 0, kind: "scout" },
			{ index: 1, kind: "builder" },
		]);
		expect(events[0]?.type).toBe("hands_started");
		const startedEvent = events[0];
		if (startedEvent?.type !== "hands_started")
			throw new Error("missing start event");
		expect(startedEvent.hands.map((hand) => hand.title)).toEqual([
			"Hand 1",
			"Hand 2",
		]);
		expect(startedEvent.hands.map((hand) => hand.kind)).toEqual([
			"scout",
			"builder",
		]);
		expect(started.details.hands[0]?.status).toBe("running");
		if (started.content[0]?.type === "text") {
			expect(started.content[0].text).toContain(
				"Hand 1 · scout hand started",
			);
			expect(started.content[0].text).toContain('action "wait"');
		}

		releaseFirst();
		const waited = await execute(tool, { action: "wait" });
		expect(waited.details.hands.some((hand) => hand.status === "done")).toBe(
			true,
		);

		const first = await execute(tool, { action: "wait", hand: "Hand 1" });
		const second = await execute(tool, { action: "wait", hand: "Hand 2" });
		const firstHand = first.details.hands[0]!;
		const secondHand = second.details.hands[0]!;
		expect([firstHand.status, secondHand.status]).toEqual(["done", "done"]);
		const firstText =
			first.content[0]?.type === "text" ? first.content[0].text : "";
		expect(firstText).toContain("finished Role: scout");
		if (first.content[0]?.type === "text") {
			expect(first.content[0].text).toContain("Hand 1 · scout hand (done)");
		}
		if (second.content[0]?.type === "text") {
			expect(second.content[0].text).toContain(
				"Hand 2 · builder hand (done)",
			);
		}

		const talked = await execute(tool, {
			action: "talk",
			hand: "Hand 1",
			message: "go deeper",
		});
		const talkedText =
			talked.content[0]?.type === "text" ? talked.content[0].text : "";
		expect(talkedText).toContain("finished go deeper");
		expect(talkedText).toContain("Hand 1 · scout hand (done)");

		tool.dispose();
	});

	test(
		"nudges, then closes tools, when a hand repeats a step without new " +
			"evidence",
		async () => {
			const steered: string[] = [];
			const tool = createHandsTool({
				emit: () => {},
				createSession: async () =>
					createFakeSession({
						runaway: { requests: 20, repeat: true },
						wrapReply: "partial artifact",
						onSteer: (text) => steered.push(text),
					}),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "loop" } },
				],
			});
			const waited = await execute(tool, { action: "wait", hand: "Hand 1" });
			const text =
				waited.content[0]?.type === "text" ? waited.content[0].text : "";

			expect(waited.details.hands[0]?.status).toBe("done");
			expect(text).toContain("partial artifact");
			expect(steered).toHaveLength(2);
			expect(steered[0]).toContain("same evidence");
			expect(steered[1]).toContain("tools are closed");
			tool.dispose();
		},
	);

	test("fails a hand that returns no report after tools close", async () => {
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () =>
				createFakeSession({
					runaway: { requests: 20, repeat: true },
					prelude: "I'll inspect the files first.",
					wrapReply: "",
				}),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "loop" } }],
		});
		const waited = await execute(tool, { action: "wait", hand: "Hand 1" });
		const text =
			waited.content[0]?.type === "text" ? waited.content[0].text : "";

		expect(waited.details.hands[0]?.status).toBe("failed");
		expect(text).toContain("The hand stopped after repeated steps");
		tool.dispose();
	});

	test(
		"lets a hand take many distinct " + "steps without a request cap",
		async () => {
			const steered: string[] = [];
			const tool = createHandsTool({
				emit: () => {},
				createSession: async () =>
					createFakeSession({
						runaway: { requests: 130 },
						onSteer: (text) => steered.push(text),
					}),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "wide" } },
				],
			});
			const waited = await execute(tool, { action: "wait", hand: "Hand 1" });

			expect(waited.details.hands[0]?.status).toBe("done");
			expect(steered).toEqual([]);
			tool.dispose();
		},
	);

	test(
		"counts an edit as progress " + "when a builder reruns a check",
		async () => {
			const steered: string[] = [];
			const tool = createHandsTool({
				emit: () => {},
				createSession: async () =>
					createFakeSession({
						runaway: { requests: 12, repeat: true, progress: true },
						onSteer: (text) => steered.push(text),
					}),
			});

			await execute(tool, {
				action: "start",
				hands: [{ kind: "builder", input: { goal: "iterate" } }],
			});
			const waited = await execute(tool, { action: "wait", hand: "Hand 1" });

			expect(waited.details.hands[0]?.status).toBe("done");
			expect(steered).toEqual([]);
			tool.dispose();
		},
	);

	test("reports every live hand when the user aborts", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () =>
				createFakeSession({ gateFirstPrompt: gate }),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "one" } },
				{ kind: "scout", input: { root: "src", question: "two" } },
			],
		});

		expect(tool.cancelAll()).toBe(2);
		expect(tool.cancelAll()).toBe(0);
		release();
		tool.dispose();
	});

	test("queues one abort note for the next prompt", () => {
		const sendCustomMessage = vi.fn(async () => {});
		queueHandAbortNote({ sendCustomMessage }, 6);

		expect(sendCustomMessage).toHaveBeenCalledWith(
			{
				customType: "hands",
				content: [
					{
						type: "text",
						text:
							"All 6 hands were aborted because the user " +
							"interrupted the turn",
					},
				],
				display: false,
			},
			{ deliverAs: "nextTurn" },
		);

		queueHandAbortNote({ sendCustomMessage }, 1);
		expect(sendCustomMessage).toHaveBeenLastCalledWith(
			expect.objectContaining({
				content: [
					{
						type: "text",
						text:
							"The hand was aborted because the user interrupted " +
							"the turn",
					},
				],
			}),
			{ deliverAs: "nextTurn" },
		);
	});

	test("returns a complete artifact for a single hand", async () => {
		const reply = "x".repeat(20_000);
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () => createFakeSession({ reply }),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "map it" } }],
		});
		const waited = await execute(tool, { action: "wait", hand: "Hand 1" });
		const text =
			waited.content[0]?.type === "text" ? waited.content[0].text : "";

		expect(text).toContain(reply);
		expect(text).not.toContain("showing characters");
		expect(JSON.stringify(waited.details).length).toBeLessThan(2_000);
		tool.dispose();
	});

	test("returns complete artifacts for every hand kind", async () => {
		const replies = new Map<HandKind, string>();
		const tool = createHandsTool({
			emit: () => {},
			createSession: async (_index, kind) => {
				const reply = `${kind}:${"x".repeat(14_000)}`;
				replies.set(kind, reply);
				return createFakeSession({ reply });
			},
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "map it" } },
				{ kind: "digger", input: { target: "src", question: "trace it" } },
				{ kind: "runner", input: { command: "npm test" } },
				{ kind: "critic", input: { targets: ["src"] } },
				{ kind: "builder", input: { goal: "fix it" } },
			],
		});

		for (const [index, kind] of (
			Object.keys(HAND_KINDS) as HandKind[]
		).entries()) {
			const waited = await execute(tool, {
				action: "wait",
				hand: `Hand ${index + 1}`,
			});
			const text =
				waited.content[0]?.type === "text" ? waited.content[0].text : "";
			expect(replies.get(kind)).toBeDefined();
			expect(text).toContain(replies.get(kind)!);
			expect(text).not.toContain("showing characters");
		}

		tool.dispose();
	});

	test("continues a hand reply cut off by the output limit", async () => {
		const first = 'Mapped it.\n\n```json\n{"files":[';
		const second =
			'{"path":"src/a.ts","purpose":"entry"}],"symbols":[],"entryPoints":[]}\n```';
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () =>
				createFakeSession({
					reply: first,
					continuationReply: second,
					stopReason: "length",
				}),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "map it" } }],
		});
		const waited = await execute(tool, { action: "wait", hand: "Hand 1" });
		expect(waited.details.hands[0]?.status).toBe("done");

		const text =
			waited.content[0]?.type === "text" ? waited.content[0].text : "";
		expect(text).toContain(
			'{"files":[{"path":"src/a.ts","purpose":"entry"}],"symbols":[],"entryPoints":[]}',
		);
		expect(text).toContain('"src/a.ts"');
		expect(text).not.toContain("showing characters");
		tool.dispose();
	});

	test("caps a hand that keeps hitting the output limit", async () => {
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () =>
				createFakeSession({
					reply: "first part",
					lengthEveryReply: true,
					uniqueReplies: true,
				}),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "keep going" } },
			],
		});
		const waited = await execute(tool, { action: "wait", hand: "Hand 1" });
		expect(waited.details.hands[0]?.status).toBe("failed");

		const text =
			waited.content[0]?.type === "text" ? waited.content[0].text : "";
		expect(text).toContain("Hand kept hitting the output limit");
		tool.dispose();
	});

	test(
		"keeps a readable summary in the transcript and only JSON for the " +
			"coordinator",
		async () => {
			const reply =
				"Mapped the CLI entry. The boot path starts in cli.ts.\n\n" +
				'```json\n{"files":[{"path":"cli.ts","purpose":"entry"}],"symbols":[],"entryPoints":["cli.ts"]' +
				"}\n```";
			const events: HandsEvent[] = [];
			const tool = createHandsTool({
				emit: (event) => events.push(event),
				createSession: async () => createFakeSession({ reply }),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "map it" } },
				],
			});
			const waited = await execute(tool, { action: "wait", hand: "Hand 1" });
			expect(waited.details.hands[0]?.status).toBe("done");
			const content =
				waited.content[0]?.type === "text" ? waited.content[0].text : "";
			expect(content).toContain(
				'{"files":[{"path":"cli.ts","purpose":"entry"}],"symbols":[],"entryPoints":["cli.ts"]}',
			);
			expect(content).not.toContain("Mapped the CLI entry.");

			const lastHand = events
				.filter(
					(
						event,
					): event is Extract<HandsEvent, { type: "hands_updated" }> =>
						event.type === "hands_updated",
				)
				.at(-1)?.hand;
			const last = lastHand?.transcript.at(-1);
			expect(last?.role).toBe("assistant");
			if (last?.role === "assistant") {
				const text = last.message.content.find(
					(block) => block.type === "text",
				);
				expect(text?.type === "text" ? text.text : "").toContain(
					"Mapped the CLI entry.",
				);
			}
			tool.dispose();
		},
	);

	test(
		"returns complete long artifacts " + "and supports offset reads",
		async () => {
			const reply = "a".repeat(45_000);
			const tool = createHandsTool({
				emit: () => {},
				createSession: async () => createFakeSession({ reply }),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "map it" } },
				],
			});
			const waited = await execute(tool, { action: "wait", hand: "Hand 1" });
			const first =
				waited.content[0]?.type === "text" ? waited.content[0].text : "";
			expect(first).toContain(reply);
			expect(first).not.toContain("showing characters");

			const rest = await execute(tool, {
				action: "read",
				hand: "Hand 1",
				offset: 40_000,
			});
			const second =
				rest.content[0]?.type === "text" ? rest.content[0].text : "";
			expect(second).toContain("a".repeat(5_000));
			expect(second).not.toContain("showing characters");

			const beyond = await execute(tool, {
				action: "read",
				hand: "Hand 1",
				offset: 60_000,
			});
			const end =
				beyond.content[0]?.type === "text" ? beyond.content[0].text : "";
			expect(end).toContain("[no more: artifact is 45000 characters.]");

			tool.dispose();
		},
	);

	test("rejects a bad read window and honors a large limit", async () => {
		const reply = "b".repeat(45_000);
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () => createFakeSession({ reply }),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "map it" } }],
		});
		await execute(tool, { action: "wait", hand: "Hand 1" });

		const bad = await execute(tool, {
			action: "read",
			hand: "Hand 1",
			offset: -1,
		});
		expect(bad.isError).toBe(true);
		const badText =
			bad.content[0]?.type === "text" ? bad.content[0].text : "";
		expect(badText).toContain("Offset must be a non-negative integer");

		const clamped = await execute(tool, {
			action: "read",
			hand: "Hand 1",
			limit: 100_000,
		});
		const clampedText =
			clamped.content[0]?.type === "text" ? clamped.content[0].text : "";
		expect(clampedText).toContain("b".repeat(45_000));
		expect(clampedText).not.toContain("offset 40000");

		tool.dispose();
	});

	test("shows progress for a running hand", () => {
		const hand: HandSnapshot = {
			id: "hand-1",
			index: 0,
			title: "Hand 1",
			kind: "runner",
			task: "run tests",
			status: "running",
			transcript: [
				{ role: "user", id: "task", text: "run tests" },
				{
					role: "tool",
					id: "tool-1",
					toolCallId: "call-1",
					name: "bash",
					args: { command: "npm test" },
					status: "running",
				},
			],
			startedAt: 1,
		};

		const text = formatHandsSummary([hand]);
		expect(text).toContain("Still working.");
		expect(text).toContain("Last: bash npm test");
	});

	test("reads a running hand without waiting", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () =>
				createFakeSession({ gateFirstPrompt: gate }),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "slow" } }],
		});
		const read = await execute(tool, { action: "read", hand: "Hand 1" });
		const text = read.content[0]?.type === "text" ? read.content[0].text : "";
		expect(text).toContain("Still working.");

		release();
		await execute(tool, { action: "wait", hand: "Hand 1" });
		tool.dispose();
	});

	test("merges overlapping scout artifacts", async () => {
		const replies = [
			JSON.stringify({
				files: [{ path: "src/a.ts", purpose: "a" }],
				symbols: [{ name: "A", path: "src/a.ts" }],
				entryPoints: ["src/index.ts"],
				confidence: 0.9,
				openQuestions: ["did not inspect src/b.ts"],
			}),
			JSON.stringify({
				files: [
					{ path: "src/a.ts", purpose: "a" },
					{ path: "src/b.ts", purpose: "b" },
				],
				symbols: [
					{ name: "A", path: "src/a.ts" },
					{ name: "B", path: "src/b.ts" },
				],
				entryPoints: ["src/index.ts", "src/cli.ts"],
				confidence: 0.7,
				openQuestions: ["src/cli.ts entry was inferred"],
			}),
		];
		const tool = createHandsTool({
			emit: () => {},
			createSession: async (index) =>
				createFakeSession({ reply: replies[index]! }),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "map" } },
				{
					kind: "scout",
					input: { root: "src/core", question: "map deeper" },
				},
			],
		});
		await execute(tool, { action: "wait", hand: "Hand 1" });
		await execute(tool, { action: "wait", hand: "Hand 2" });

		const merged = await execute(tool, { action: "merge" });
		const text =
			merged.content[0]?.type === "text" ? merged.content[0].text : "";
		const value = JSON.parse(text) as {
			scout: {
				files: unknown[];
				symbols: unknown[];
				entryPoints: unknown[];
				confidence?: number;
				openQuestions: unknown[];
			};
			unparsed?: string[];
		};
		expect(value.scout.files).toHaveLength(2);
		expect(value.scout.symbols).toHaveLength(2);
		expect(value.scout.entryPoints).toHaveLength(2);
		expect(value.scout.confidence).toBe(0.7);
		expect(value.scout.openQuestions).toHaveLength(2);
		expect(value.unparsed).toBeUndefined();

		tool.dispose();
	});

	test(
		"omits merged confidence when " + "a source did not report one",
		async () => {
			const replies = [
				JSON.stringify({
					files: [{ path: "src/a.ts" }],
					symbols: [],
					entryPoints: [],
					confidence: 0.9,
				}),
				JSON.stringify({
					files: [{ path: "src/b.ts" }],
					symbols: [],
					entryPoints: [],
				}),
			];
			const tool = createHandsTool({
				emit: () => {},
				createSession: async (index) =>
					createFakeSession({ reply: replies[index]! }),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src/a", question: "map" } },
					{
						kind: "scout",
						input: { root: "src/b", question: "map deeper" },
					},
				],
			});
			await execute(tool, { action: "wait", hand: "Hand 1" });
			await execute(tool, { action: "wait", hand: "Hand 2" });

			const merged = await execute(tool, { action: "merge" });
			const text =
				merged.content[0]?.type === "text" ? merged.content[0].text : "";
			const value = JSON.parse(text) as { scout: { confidence?: number } };
			expect(value.scout.confidence).toBeUndefined();

			tool.dispose();
		},
	);

	test(
		"uses the weakest confidence when " + "merging diggers and critics",
		async () => {
			const replies = [
				JSON.stringify({
					claims: [{ claim: "A", file: "src/a.ts", evidence: "line 1" }],
					confidence: 0.8,
					openQuestions: [],
				}),
				JSON.stringify({
					claims: [{ claim: "B", file: "src/b.ts", evidence: "line 2" }],
					confidence: 0.4,
					openQuestions: ["B may be unused"],
				}),
				JSON.stringify({
					findings: [
						{
							severity: "medium",
							file: "src/a.ts",
							problem: "A",
							evidence: "line 1",
							status: "confirmed",
						},
					],
					verdict: "A is real",
					confidence: 0.9,
				}),
				JSON.stringify({
					findings: [
						{
							severity: "low",
							file: "src/b.ts",
							problem: "B",
							evidence: "line 2",
							status: "unverified",
						},
					],
					verdict: "B is unverified",
					confidence: 0.6,
				}),
			];
			const tool = createHandsTool({
				emit: () => {},
				createSession: async (index) =>
					createFakeSession({ reply: replies[index]! }),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "digger", input: { target: "src/a.ts", question: "A" } },
					{ kind: "digger", input: { target: "src/b.ts", question: "B" } },
					{
						kind: "critic",
						input: { targets: ["src/a.ts"], criteria: "verify A" },
					},
					{
						kind: "critic",
						input: { targets: ["src/b.ts"], criteria: "verify B" },
					},
				],
			});
			await execute(tool, { action: "wait", hand: "Hand 1" });
			await execute(tool, { action: "wait", hand: "Hand 2" });
			await execute(tool, { action: "wait", hand: "Hand 3" });
			await execute(tool, { action: "wait", hand: "Hand 4" });

			const merged = await execute(tool, { action: "merge" });
			const text =
				merged.content[0]?.type === "text" ? merged.content[0].text : "";
			const value = JSON.parse(text) as {
				digger: { confidence?: number; openQuestions: unknown[] };
				critic: { confidence?: number };
			};
			expect(value.digger.confidence).toBe(0.4);
			expect(value.digger.openQuestions).toHaveLength(1);
			expect(value.critic.confidence).toBe(0.6);

			tool.dispose();
		},
	);

	test("reports unparsed artifacts when merging", async () => {
		const replies = [
			JSON.stringify({
				files: [{ path: "src/a.ts" }],
				symbols: [],
				entryPoints: [],
			}),
			"this is prose, not JSON",
		];
		const tool = createHandsTool({
			emit: () => {},
			createSession: async (index) =>
				createFakeSession({ reply: replies[index]! }),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "map" } },
				{
					kind: "scout",
					input: { root: "src/core", question: "map deeper" },
				},
			],
		});
		await execute(tool, { action: "wait", hand: "Hand 1" });
		await execute(tool, { action: "wait", hand: "Hand 2" });

		const merged = await execute(tool, { action: "merge" });
		const text =
			merged.content[0]?.type === "text" ? merged.content[0].text : "";
		const value = JSON.parse(text) as { unparsed?: string[] };
		expect(value.unparsed).toEqual(["Hand 2"]);

		tool.dispose();
	});

	test("reports when nothing is mergeable", async () => {
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () =>
				createFakeSession({ reply: "this is prose, not JSON" }),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "map" } }],
		});
		await execute(tool, { action: "wait", hand: "Hand 1" });

		const merged = await execute(tool, { action: "merge" });
		const text =
			merged.content[0]?.type === "text" ? merged.content[0].text : "";
		expect(text).toContain("No mergeable artifacts");
		expect(text).toContain("Hand 1");

		tool.dispose();
	});

	test("seeds shared context and warns about overlapping roots", async () => {
		const events: HandsEvent[] = [];
		const tool = createHandsTool({
			emit: (event) => events.push(event),
			createSession: async () => createFakeSession(),
		});

		const started = await execute(tool, {
			action: "start",
			context: "The login flow was already traced; skip it.",
			hands: [
				{ kind: "scout", input: { root: "./src", question: "map" } },
				{
					kind: "scout",
					input: { root: "src/core", question: "map deeper" },
				},
			],
		});

		const startEvent = events.find((event) => event.type === "hands_started");
		const firstTask =
			startEvent?.type === "hands_started"
				? startEvent.hands[0]?.task
				: undefined;
		expect(firstTask).toContain(
			"Shared context:\nThe login flow was already traced; skip it.",
		);
		const text =
			started.content[0]?.type === "text" ? started.content[0].text : "";
		expect(text).toContain("Overlap warning:");
		expect(text).toContain("Hand 1 (src)");
		expect(text).toContain("Hand 2 (src/core)");

		tool.dispose();
	});

	test("wait returns on the first finished hand", async () => {
		let releaseFirst: () => void = () => {};
		let releaseSecond: () => void = () => {};
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		const secondGate = new Promise<void>((resolve) => {
			releaseSecond = resolve;
		});
		const tool = createHandsTool({
			emit: () => {},
			createSession: async (index) =>
				createFakeSession({
					gateFirstPrompt: index === 0 ? firstGate : secondGate,
				}),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "first" } },
				{ kind: "builder", input: { goal: "second" } },
			],
		});

		const next = execute(tool, { action: "wait" });
		let settled = false;
		void next.then(() => {
			settled = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(settled).toBe(false);

		releaseFirst();
		const waited = await next;
		const hands = waited.details.hands;
		const firstId = hands.find((hand) => hand.title === "Hand 1")?.id;
		expect(hands.find((hand) => hand.title === "Hand 1")?.status).toBe(
			"done",
		);
		expect(hands.find((hand) => hand.title === "Hand 2")?.status).toBe(
			"running",
		);
		expect(waited.details.delivered).toEqual([firstId]);
		expect(waited.details.collected).toEqual([firstId]);
		const text =
			waited.content[0]?.type === "text" ? waited.content[0].text : "";
		expect(text).toContain("Hand 1 · scout hand (done)");
		expect(text).not.toContain("Hand 2 · builder hand (running)");
		expect(text).toContain("1 hand is still running");

		const second = execute(tool, { action: "wait" });
		let secondSettled = false;
		void second.then(() => {
			secondSettled = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(secondSettled).toBe(false);

		releaseSecond();
		const rest = await second;
		const secondId = rest.details.hands.find(
			(hand) => hand.title === "Hand 2",
		)?.id;
		expect(
			rest.details.hands.find((hand) => hand.title === "Hand 2")?.status,
		).toBe("done");
		expect(rest.details.delivered).toEqual([secondId]);
		expect(rest.details.collected).toEqual([firstId, secondId]);
		const restText =
			rest.content[0]?.type === "text" ? rest.content[0].text : "";
		expect(restText).toContain("Hand 2 · builder hand (done)");

		const third = await execute(tool, { action: "wait" });
		expect(third.details.delivered).toEqual([]);
		expect(third.details.collected).toEqual([firstId, secondId]);
		const thirdText =
			third.content[0]?.type === "text" ? third.content[0].text : "";
		expect(thirdText).toContain("No new hand results");
		tool.dispose();
	});

	test("single-hand wait keeps the run's collection progress", async () => {
		let releaseSecond: () => void = () => {};
		let releaseThird: () => void = () => {};
		const secondGate = new Promise<void>((resolve) => {
			releaseSecond = resolve;
		});
		const thirdGate = new Promise<void>((resolve) => {
			releaseThird = resolve;
		});
		const tool = createHandsTool({
			emit: () => {},
			createSession: async (index) =>
				createFakeSession({
					gateFirstPrompt:
						index === 1
							? secondGate
							: index === 2
								? thirdGate
								: undefined,
				}),
		});

		const started = await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "first" } },
				{ kind: "scout", input: { root: "src", question: "second" } },
				{ kind: "scout", input: { root: "src", question: "third" } },
			],
		});
		const secondId = started.details.hands[1]!.id;

		const first = await execute(tool, { action: "wait", hand: "Hand 1" });
		expect(first.details.total).toBe(3);
		expect(first.details.collectedCount).toBe(1);
		tool.closeCollected();

		releaseSecond();
		const second = await execute(tool, { action: "wait", hand: "Hand 2" });
		expect(second.details.hands.map((hand) => hand.title)).toEqual([
			"Hand 2",
		]);
		expect(second.details.collected).toEqual([secondId]);
		expect(second.details.total).toBe(3);
		expect(second.details.collectedCount).toBe(2);
		expect(second.details.collectedHands?.map((hand) => hand.title)).toEqual([
			"Hand 1",
			"Hand 2",
		]);

		releaseThird();
		await execute(tool, { action: "wait", hand: "Hand 3" });
		tool.dispose();
	});

	test(
		"starts a new collection count " + "when a new hand batch begins",
		async () => {
			let releaseRest: () => void = () => {};
			const restGate = new Promise<void>((resolve) => {
				releaseRest = resolve;
			});
			const tool = createHandsTool({
				emit: () => {},
				createSession: async (index) =>
					index === 0 || index === 1
						? createFakeSession()
						: createFakeSession({ gateFirstPrompt: restGate }),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{
						kind: "scout",
						input: { root: "src", question: "first batch" },
					},
				],
			});
			const first = await execute(tool, { action: "wait", hand: "Hand 1" });
			expect(first.details.total).toBe(1);
			expect(first.details.collectedCount).toBe(1);
			const firstId = first.details.hands[0]!.id;

			const secondBatch = await execute(tool, {
				action: "start",
				hands: Array.from({ length: 8 }, (_, index) => ({
					kind: "scout" as const,
					input: { root: "src", question: `second batch ${index + 1}` },
				})),
			});
			expect(secondBatch.details.hands.map((hand) => hand.title)).toEqual(
				Array.from({ length: 8 }, (_, index) => `Hand ${index + 1}`),
			);

			const second = await execute(tool, { action: "wait", hand: "Hand 2" });
			expect(second.details.total).toBe(8);
			expect(second.details.collectedCount).toBe(1);
			expect(
				second.details.collectedHands?.map((hand) => hand.title),
			).toEqual(["Hand 2"]);

			const oldHand = await execute(tool, { action: "read", hand: firstId });
			expect(oldHand.isError).toBe(true);

			releaseRest();
			tool.dispose();
		},
	);

	test("serializes hands calls around shared live state", () => {
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () => createFakeSession(),
		});

		expect(tool.executionMode).toBe("sequential");
		tool.dispose();
	});

	test("fails a hand on an abort-like provider error", async () => {
		const events: HandsEvent[] = [];
		const tool = createHandsTool({
			emit: (event) => events.push(event),
			createSession: async () =>
				createFakeSession({
					failOn: 1,
					failMessage: "upstream aborted the request",
				}),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "check" } }],
		});
		const waited = await execute(tool, { action: "wait", hand: "Hand 1" });
		expect(waited.details.hands[0]?.status).toBe("failed");
		const updated = events
			.filter(
				(event): event is Extract<HandsEvent, { type: "hands_updated" }> =>
					event.type === "hands_updated",
			)
			.at(-1)?.hand;
		expect(updated?.error).toBe("upstream aborted the request");
		const failureText =
			waited.content[0]?.type === "text" ? waited.content[0].text : "";
		expect(failureText).toContain("Reason: Upstream aborted the request");
		expect(failureText).not.toContain("{");
		tool.dispose();
	});

	test("keeps provider JSON out of hand failures", async () => {
		const rawError =
			'429: {"message":"Your free allowance for \':free\' models is used ' +
			"up. It comes back on 17 " +
			"Nov 2026 at 00:57 " +
			'UTC.","type":"free_tier_limit_reached","code":"free_tier_limit_reached"}';
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () =>
				createFakeSession({ failOn: 1, failMessage: rawError }),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "check" } }],
		});
		const waited = await execute(tool, { action: "wait", hand: "Hand 1" });
		const failureText =
			waited.content[0]?.type === "text" ? waited.content[0].text : "";

		expect(failureText).toContain(
			"Reason: Your free allowance for ':free' models is used up",
		);
		expect(failureText).toContain('Next: Use action "talk"');
		expect(failureText).not.toContain("{");
		expect(failureText).not.toContain("free_tier_limit_reached");
		tool.dispose();
	});

	test("keeps a failed hand wake quiet", async () => {
		const wakes: Array<{ text: string; quiet?: boolean }> = [];
		const tool = createHandsTool({
			emit: () => {},
			wake: (text, _handId, quiet) => wakes.push({ text, quiet }),
			createSession: async () =>
				createFakeSession({
					failOn: 1,
					failMessage: "429: provider quota is gone",
				}),
		});

		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "check" } }],
		});

		await vi.waitFor(() => expect(wakes).toHaveLength(1));
		expect(wakes[0]?.quiet).toBe(true);
		expect(wakes[0]?.text).toContain("Reason: Provider quota is gone");
		tool.dispose();
	});

	test("cancels an in-flight start when a new batch begins", async () => {
		let releaseFirst: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		let created = 0;
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () => {
				created++;
				if (created === 1) await gate;
				return createFakeSession();
			},
		});

		const firstStart = execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "old" } }],
		});
		await vi.waitFor(() => expect(created).toBe(1));
		await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "new" } }],
		});
		releaseFirst();

		const first = await firstStart;
		const oldId = first.details.hands[0]!.id;
		expect(first.details.hands[0]!.status).toBe("cancelled");
		const oldRead = await execute(tool, { action: "read", hand: oldId });
		expect(oldRead.isError).toBe(true);
		tool.dispose();
	});

	test("restarts hand names at Hand 1 after an aborted batch", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () =>
				createFakeSession({ gateFirstPrompt: gate }),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "first" } },
				{ kind: "digger", input: { target: "src", question: "second" } },
			],
		});
		tool.cancelAll();
		release();

		const restarted = await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "third" } },
				{ kind: "digger", input: { target: "src", question: "fourth" } },
			],
		});
		expect(restarted.details.hands.map((hand) => hand.title)).toEqual([
			"Hand 1",
			"Hand 2",
		]);
		tool.dispose();
	});

	test("wakes the parent as each hand finishes", async () => {
		const wakes: string[] = [];
		let releaseSecond: () => void = () => {};
		const secondGate = new Promise<void>((resolve) => {
			releaseSecond = resolve;
		});
		const tool = createHandsTool({
			emit: () => {},
			wake: (text) => wakes.push(text),
			createSession: async (index) =>
				index === 0
					? createFakeSession()
					: createFakeSession({ gateFirstPrompt: secondGate }),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "first" } },
				{ kind: "builder", input: { goal: "second" } },
			],
		});

		await vi.waitFor(() => expect(wakes).toHaveLength(1));
		expect(wakes[0]).toContain("Hand 1 · scout hand (done)");
		expect(wakes[0]).toContain("finished Role: scout");
		expect(wakes[0]).not.toContain("Hand 2");

		releaseSecond();
		await vi.waitFor(() => expect(wakes).toHaveLength(2));
		expect(wakes[1]).toContain("Hand 2 · builder hand (done)");
		tool.dispose();
	});

	test(
		"batch wait returns a finished " + "hand even after its wake was sent",
		async () => {
			let releaseSecond: () => void = () => {};
			const secondGate = new Promise<void>((resolve) => {
				releaseSecond = resolve;
			});
			const wakes: string[] = [];
			const tool = createHandsTool({
				emit: () => {},
				wake: (text) => wakes.push(text),
				cancelWake: () => true,
				createSession: async (index) =>
					index === 0
						? createFakeSession()
						: createFakeSession({ gateFirstPrompt: secondGate }),
			});

			const started = await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "first" } },
					{ kind: "builder", input: { goal: "second" } },
				],
			});
			const firstId = started.details.hands[0]!.id;
			await vi.waitFor(() => expect(wakes).toHaveLength(1));

			const waited = await execute(tool, { action: "wait" });
			expect(waited.details.delivered).toEqual([firstId]);
			expect(waited.details.collected).toEqual([firstId]);
			const text =
				waited.content[0]?.type === "text" ? waited.content[0].text : "";
			expect(text).toContain("Hand 1 · scout hand (done)");
			expect(text).not.toContain("No new hand results");

			releaseSecond();
			await execute(tool, { action: "wait" });
			tool.dispose();
		},
	);

	test(
		"batch wait does not redeliver a wake the coordinator already " +
			"consumed",
		async () => {
			let releaseSecond: () => void = () => {};
			const secondGate = new Promise<void>((resolve) => {
				releaseSecond = resolve;
			});
			const wakes: string[] = [];
			const tool = createHandsTool({
				emit: () => {},
				wake: (text) => wakes.push(text),
				cancelWake: () => false,
				createSession: async (index) =>
					index === 0
						? createFakeSession()
						: createFakeSession({ gateFirstPrompt: secondGate }),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "first" } },
					{ kind: "builder", input: { goal: "second" } },
				],
			});
			releaseSecond();
			await vi.waitFor(() => expect(wakes).toHaveLength(2));

			const waited = await execute(tool, { action: "wait" });
			expect(waited.details.delivered).toEqual([]);
			const text =
				waited.content[0]?.type === "text" ? waited.content[0].text : "";
			expect(text).toContain("No new hand results");
			tool.dispose();
		},
	);

	test(
		"cancels queued wakes when a " + "result is read or hands close",
		async () => {
			const wakes: string[] = [];
			const cancels: string[] = [];
			const tool = createHandsTool({
				emit: () => {},
				wake: (text) => wakes.push(text),
				cancelWake: (handId) => {
					cancels.push(handId);
					return true;
				},
				createSession: async () => createFakeSession(),
			});

			const started = await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "one" } },
					{ kind: "scout", input: { root: "src", question: "two" } },
				],
			});
			const ids = started.details.hands.map((hand) => hand.id);
			await vi.waitFor(() => expect(wakes).toHaveLength(2));

			await execute(tool, { action: "read", hand: "Hand 1" });
			await execute(tool, { action: "read", hand: "Hand 2" });
			expect(cancels).toContain(ids[0]);

			cancels.length = 0;
			tool.closeCollected();
			expect(cancels).toEqual(expect.arrayContaining(ids));
			tool.dispose();
		},
	);

	test("wakes the parent while a wait is collecting", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const wakes: string[] = [];
		const tool = createHandsTool({
			emit: () => {},
			wake: (text) => wakes.push(text),
			cancelWake: () => true,
			createSession: async () =>
				createFakeSession({ gateFirstPrompt: gate }),
		});

		const started = await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "wait" } }],
		});
		const id = started.details.hands[0]!.id;
		const waited = execute(tool, { action: "wait" });
		release();
		const result = await waited;
		expect(result.details.delivered).toEqual([id]);
		expect(wakes).toHaveLength(1);
		tool.dispose();
	});

	test("keeps hands running when a listener throws", async () => {
		const events: HandsEvent[] = [];
		const tool = createHandsTool({
			emit: (event) => {
				events.push(event);
				throw new Error("listener broke");
			},
			createSession: async () => createFakeSession(),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "keep going" } },
			],
		});

		const waited = await execute(tool, { action: "wait" });
		expect(waited.details.hands[0]?.status).toBe("done");

		await vi.waitFor(() => {
			expect(events.some((event) => event.type === "hands_finished")).toBe(
				true,
			);
		});

		tool.dispose();
	});

	test(
		"marks a throwing hand as failed " + "without failing its sibling",
		async () => {
			const wakes: string[] = [];
			const tool = createHandsTool({
				emit: () => {},
				wake: (text) => wakes.push(text),
				cancelWake: () => true,
				createSession: async (index) =>
					index === 0
						? createFakeSession({ failOn: 1 })
						: createFakeSession(),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "builder", input: { goal: "bad hand" } },
					{ kind: "builder", input: { goal: "good hand" } },
				],
			});
			const waited = await execute(tool, { action: "wait" });

			expect(waited.details.hands[0]?.status).toBe("failed");
			expect(waited.details.hands[1]?.status).toBe("done");
			const failedText =
				waited.content[0]?.type === "text" ? waited.content[0].text : "";
			expect(failedText).toContain("Reason: Hand broke");
			expect(failedText).toContain('Next: Use action "talk"');
			expect(
				wakes.some(
					(text) =>
						text.includes("(failed)") && text.includes("Hand broke"),
				),
			).toBe(true);
			tool.dispose();
		},
	);

	test(
		"aborting a hand cancels it " + "without waking the coordinator",
		async () => {
			const wakes: string[] = [];
			const tool = createHandsTool({
				emit: () => {},
				wake: (text) => wakes.push(text),
				createSession: async () =>
					createFakeSession({ stopReason: "aborted" }),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "stop this" } },
				],
			});
			const waited = await execute(tool, { action: "wait" });

			expect(waited.details.hands[0]?.status).toBe("cancelled");
			const waitedText =
				waited.content[0]?.type === "text" ? waited.content[0].text : "";
			expect(waitedText).not.toContain("Hand stopped");
			expect(wakes).toEqual([]);
			tool.dispose();
		},
	);

	test("reports a hand that fails to start with Reason and Next", async () => {
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () => {
				throw new Error("provider unavailable");
			},
		});

		const started = await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "map it" } }],
		});
		const text =
			started.content[0]?.type === "text" ? started.content[0].text : "";
		expect(started.isError).toBe(false);
		expect(text).toContain("failed to start");
		expect(text).toContain("Reason: Provider unavailable");
		expect(text).toContain('Next: Retry action "start"');
		tool.dispose();
	});

	test("formats a start call error with Reason and Next", async () => {
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () => createFakeSession(),
		});
		tool.dispose();

		const failed = await execute(tool, {
			action: "start",
			hands: [{ kind: "scout", input: { root: "src", question: "map it" } }],
		});
		const text =
			failed.content[0]?.type === "text" ? failed.content[0].text : "";
		expect(failed.isError).toBe(true);
		expect(text).toContain("Reason: Hands closed");
		expect(text).toContain('Next: Retry action "start"');
	});

	test("does not count finished hands against the running limit", async () => {
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () => createFakeSession(),
		});
		const tasks = Array.from({ length: MAX_HANDS }, (_, index) => ({
			kind: "scout" as const,
			input: { root: "src", question: `first batch ${index}` },
		}));

		const first = await execute(tool, { action: "start", hands: tasks });
		expect(first.isError).toBe(false);
		await execute(tool, { action: "wait", hand: `Hand ${MAX_HANDS}` });

		const second = await execute(tool, { action: "start", hands: tasks });
		expect(second.isError).toBe(false);
		tool.dispose();
	});

	test("rejects a start that exceeds the running limit", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tool = createHandsTool({
			emit: () => {},
			createSession: async () =>
				createFakeSession({ gateFirstPrompt: gate }),
		});
		const tasks = Array.from({ length: MAX_HANDS }, (_, index) => ({
			kind: "scout" as const,
			input: { root: "src", question: `running ${index}` },
		}));

		await execute(tool, { action: "start", hands: tasks });
		const rejected = await execute(tool, {
			action: "start",
			hands: tasks.slice(0, 1),
		});
		const text =
			rejected.content[0]?.type === "text" ? rejected.content[0].text : "";

		expect(rejected.isError).toBe(true);
		expect(text).toContain("Too many running hands");
		release();
		tool.dispose();
	});

	test("closes collected hands and keeps running hands", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tool = createHandsTool({
			emit: () => {},
			createSession: async (index) =>
				index === 0
					? createFakeSession()
					: createFakeSession({ gateFirstPrompt: gate }),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "done" } },
				{ kind: "scout", input: { root: "src", question: "running" } },
			],
		});
		await execute(tool, { action: "wait", hand: "Hand 1" });
		tool.closeCollected();

		const closed = await execute(tool, { action: "read", hand: "Hand 1" });
		const closedText =
			closed.content[0]?.type === "text" ? closed.content[0].text : "";
		expect(closed.isError).toBe(true);
		expect(closedText).toContain("No live hand");

		const running = await execute(tool, { action: "read", hand: "Hand 2" });
		expect(running.isError).toBe(false);

		release();
		tool.dispose();
	});

	test("cancels every running hand when the parent aborts", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const events: HandsEvent[] = [];
		const aborted: number[] = [];
		const disposed: number[] = [];
		let wakes = 0;
		const tool = createHandsTool({
			emit: (event) => events.push(event),
			wake: () => {
				wakes++;
			},
			createSession: async (index) => {
				const session = createFakeSession({ gateFirstPrompt: gate });
				return {
					...session,
					abort: () => aborted.push(index),
					dispose: () => {
						disposed.push(index);
						session.dispose();
					},
				};
			},
		});

		const started = await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "first" } },
				{ kind: "scout", input: { root: "src", question: "second" } },
			],
		});
		const ids = started.details.hands.map((hand) => hand.id);

		tool.cancelAll();

		expect(aborted.sort()).toEqual([0, 1]);
		expect(disposed.sort()).toEqual([0, 1]);
		const updates = events.filter(
			(event): event is Extract<HandsEvent, { type: "hands_updated" }> =>
				event.type === "hands_updated",
		);
		for (const id of ids) {
			const last = updates.filter((event) => event.hand.id === id).at(-1);
			expect(last?.hand.status).toBe("cancelled");
			expect(last?.hand.error).toBeUndefined();
		}

		release();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(wakes).toBe(0);

		const read = await execute(tool, { action: "read", hand: "Hand 1" });
		expect(read.isError).toBe(true);
		tool.dispose();
	});

	test(
		"closes every hand and cancels finished-hand wakes when the parent " +
			"aborts",
		async () => {
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			const wakes: string[] = [];
			const cancels: string[] = [];
			const tool = createHandsTool({
				emit: () => {},
				wake: (text) => wakes.push(text),
				cancelWake: (handId) => {
					cancels.push(handId);
					return true;
				},
				createSession: async (index) =>
					index === 0
						? createFakeSession()
						: createFakeSession({ gateFirstPrompt: gate }),
			});

			const started = await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "finished" } },
					{ kind: "scout", input: { root: "src", question: "running" } },
				],
			});
			const ids = started.details.hands.map((hand) => hand.id);
			await vi.waitFor(() => expect(wakes).toHaveLength(1));

			tool.cancelAll();

			expect(cancels.sort()).toEqual(ids.sort());
			const finished = await execute(tool, {
				action: "read",
				hand: "Hand 1",
			});
			const running = await execute(tool, {
				action: "read",
				hand: "Hand 2",
			});
			expect(finished.isError).toBe(true);
			expect(running.isError).toBe(true);
			release();
			tool.dispose();
		},
	);

	test("does not start hands after the parent aborts", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const wakes: string[] = [];
		const disposed: number[] = [];
		const tool = createHandsTool({
			emit: () => {},
			wake: (text) => wakes.push(text),
			createSession: async (index) => {
				await gate;
				const session = createFakeSession();
				return {
					...session,
					dispose: () => {
						disposed.push(index);
						session.dispose();
					},
				};
			},
		});

		const controller = new AbortController();
		const starting = execute(
			tool,
			{
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "too late" } },
				],
			},
			controller.signal,
		);
		await new Promise((resolve) => setTimeout(resolve, 10));
		tool.cancelAll();
		controller.abort();
		release();

		const started = await starting;
		expect(started.details.aborted).toBe(true);
		expect(disposed).toEqual([0]);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(wakes).toEqual([]);

		const read = await execute(tool, { action: "read", hand: "Hand 1" });
		expect(read.isError).toBe(true);
		tool.dispose();
	});

	test("turns an aborted wait into a quiet aborted result", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const cancels: string[] = [];
		const tool = createHandsTool({
			emit: () => {},
			cancelWake: (handId) => {
				cancels.push(handId);
				return true;
			},
			createSession: async () =>
				createFakeSession({ gateFirstPrompt: gate }),
		});

		const started = await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "cancel this" } },
			],
		});
		const controller = new AbortController();
		const waiting = execute(tool, { action: "wait" }, controller.signal);
		controller.abort();
		const aborted = await waiting;

		expect(aborted.isError).toBe(true);
		expect(aborted.details.aborted).toBe(true);
		const text =
			aborted.content[0]?.type === "text" ? aborted.content[0].text : "";
		expect(text).toBe("Aborted");
		expect(text).not.toContain("Reason:");
		expect(cancels).toContain(started.details.hands[0]?.id);

		release();
		tool.dispose();
	});

	test("shows the coordinator note and queues live notes", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const events: HandsEvent[] = [];
		const tool = createHandsTool({
			emit: (event) => events.push(event),
			createSession: async () =>
				createFakeSession({ gateFirstPrompt: gate }),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{
					kind: "scout",
					input: { root: "src", question: "check login" },
					note: "focus on the parser",
				},
			],
		});
		const startEvent = events.find((event) => event.type === "hands_started");
		const firstTask =
			startEvent?.type === "hands_started"
				? startEvent.hands[0]?.task
				: undefined;
		expect(firstTask).toContain("Coordinator note:\nfocus on the parser");

		const noted = await execute(tool, {
			action: "note",
			hand: "Hand 1",
			message: "also check the logout path",
		});
		expect(
			noted.content[0]?.type === "text" ? noted.content[0].text : "",
		).toContain("Note queued");

		release();
		const waited = await execute(tool, { action: "wait" });
		const waitedText =
			waited.content[0]?.type === "text" ? waited.content[0].text : "";
		expect(waitedText).toContain("Coordinator note");
		tool.dispose();
	});

	test("records hand usage for the parent session", async () => {
		const recorded: Array<{
			provider: string;
			model: string;
			cost: number;
			handId: string;
			handKind: string;
		}> = [];
		const tool = createHandsTool({
			emit: () => {},
			recordUsage: (provider, model, usage, meta) => {
				recorded.push({ provider, model, cost: usage.cost.total, ...meta });
			},
			createSession: async () =>
				createFakeSession({
					usage: {
						input: 10,
						output: 5,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 15,
						cost: {
							input: 0.004,
							output: 0.006,
							cacheRead: 0,
							cacheWrite: 0,
							total: 0.01,
						},
					},
				}),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "count me" } },
			],
		});
		await execute(tool, { action: "wait" });

		expect(recorded).toEqual([
			{
				provider: "test",
				model: "test/model",
				cost: 0.01,
				handId: expect.stringContaining("hand-"),
				handKind: "scout",
			},
		]);
		tool.dispose();
	});

	test("records hand usage while the hand is still running", async () => {
		const recorded: number[] = [];
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tool = createHandsTool({
			emit: () => {},
			recordUsage: (_provider, _model, usage) => {
				recorded.push(usage.cost.total);
			},
			createSession: async () =>
				createFakeSession({
					gateAfterAssistant: gate,
					usage: {
						input: 10,
						output: 5,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 15,
						cost: {
							input: 0.004,
							output: 0.006,
							cacheRead: 0,
							cacheWrite: 0,
							total: 0.01,
						},
					},
				}),
		});

		await execute(tool, {
			action: "start",
			hands: [
				{ kind: "scout", input: { root: "src", question: "count live" } },
			],
		});
		await vi.waitFor(() => expect(recorded).toEqual([0.01]));

		release();
		await execute(tool, { action: "wait" });
		expect(recorded).toEqual([0.01]);
		tool.dispose();
	});

	test(
		"keeps tool counts cumulative when " +
			"compaction shrinks the transcript",
		async () => {
			const events: HandsEvent[] = [];
			let startedCounts: Record<string, number> | undefined;
			let control:
				| { messages: AgentMessage[]; emit: (event: unknown) => void }
				| undefined;
			const tool = createHandsTool({
				emit: (event) => {
					events.push(event);
					if (event.type === "hands_started")
						startedCounts = event.hands[0]?.toolCounts;
				},
				createSession: async () =>
					createFakeSession({
						runaway: { requests: 4 },
						onReady: (session) => {
							control = session;
						},
					}),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{ kind: "scout", input: { root: "src", question: "count" } },
				],
			});
			expect(startedCounts).toEqual({});

			await execute(tool, { action: "wait", hand: "Hand 1" });
			if (!control) throw new Error("missing fake session control");

			const before = lastUpdatedHand(events);
			expect(before?.toolCounts).toEqual({ read: 4 });
			expect(
				before?.transcript.filter((item) => item.role === "tool"),
			).toHaveLength(4);

			control.messages.splice(0, control.messages.length - 2);
			control.emit({
				type: "message_start",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "compacted" }],
					timestamp: Date.now(),
					stopReason: "end",
				},
			});

			const compacted = lastUpdatedHand(events);
			expect(
				compacted?.transcript.filter((item) => item.role === "tool"),
			).toHaveLength(1);
			expect(compacted?.toolCounts).toEqual({ read: 4 });

			control.emit({
				type: "tool_execution_start",
				toolCallId: "tool-after-compaction",
				toolName: "bash",
				args: {},
			});
			expect(lastUpdatedHand(events)?.toolCounts).toEqual({
				read: 4,
				bash: 1,
			});
			tool.dispose();
		},
	);

	test(
		"counts each tool call once by " + "id and ignores message updates",
		async () => {
			const events: HandsEvent[] = [];
			let control:
				| { messages: AgentMessage[]; emit: (event: unknown) => void }
				| undefined;
			const tool = createHandsTool({
				emit: (event) => events.push(event),
				createSession: async () =>
					createFakeSession({
						onReady: (session) => {
							control = session;
						},
					}),
			});

			await execute(tool, {
				action: "start",
				hands: [
					{
						kind: "scout",
						input: { root: "src", question: "count once" },
					},
				],
			});
			await execute(tool, { action: "wait", hand: "Hand 1" });
			if (!control) throw new Error("missing fake session control");

			const call = {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "call-1", name: "read", arguments: {} },
				],
				timestamp: Date.now(),
				stopReason: "toolUse",
			};
			control.emit({ type: "message_update", message: call });
			control.emit({ type: "message_end", message: call });
			expect(lastUpdatedHand(events)?.toolCounts).toEqual({});

			control.emit({
				type: "tool_execution_start",
				toolCallId: "call-1",
				toolName: "read",
				args: {},
			});
			control.emit({
				type: "tool_execution_start",
				toolCallId: "call-1",
				toolName: "read",
				args: {},
			});
			expect(lastUpdatedHand(events)?.toolCounts).toEqual({ read: 1 });

			control.emit({
				type: "tool_execution_start",
				toolCallId: "nested-call",
				toolName: "grep",
				parentToolCallId: "call-1",
				args: {},
			});
			expect(lastUpdatedHand(events)?.toolCounts).toEqual({ read: 1 });

			control.emit({
				type: "tool_execution_start",
				toolCallId: "call-2",
				toolName: "edit",
				args: {},
			});
			expect(lastUpdatedHand(events)?.toolCounts).toEqual({
				read: 1,
				edit: 1,
			});
			tool.dispose();
		},
	);

	test("sanitizes terminal control and binary tool output", () => {
		const call = (id: string) =>
			({
				role: "assistant",
				content: [
					{ type: "toolCall", id, name: "read", arguments: { path: "a" } },
				],
				stopReason: "toolUse",
				timestamp: 0,
			}) as unknown as AgentMessage;
		const result = (id: string, text: string) =>
			({
				role: "toolResult",
				toolCallId: id,
				toolName: "read",
				content: [{ type: "text", text }],
				isError: false,
				timestamp: 0,
			}) as unknown as AgentMessage;

		const safe = buildHandTranscript([
			call("tool-1"),
			result("tool-1", "ok\x07\x1b[31mred"),
		]);
		const safeItem = safe.find((item) => item.role === "tool");
		if (safeItem?.role !== "tool") throw new Error("missing tool item");
		expect(safeItem.status).toBe("success");
		expect(safeItem.result?.content[0]?.text).toBe("okred");

		const binary = buildHandTranscript([
			call("tool-2"),
			result("tool-2", "start\x00\uFFFD..."),
		]);
		const binaryItem = binary.find((item) => item.role === "tool");
		if (binaryItem?.role !== "tool") throw new Error("missing tool item");
		const binaryText = binaryItem.result?.content[0]?.text ?? "";
		expect(binaryText).toContain("start");
		expect(binaryText).not.toContain("\x00");
		expect(binaryText).not.toContain("binary or control data omitted");
	});
});
