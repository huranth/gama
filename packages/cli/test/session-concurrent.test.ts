// SESSION CONCURRENT ----------------------------------------------------------

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Runner } from "@huranth/gama-agent-core";
import {
	type AssistantMessage,
	type AssistantMessageEvent,
	EventStream,
	type ImageContent,
	type TextContent,
} from "@huranth/gama-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunSession } from "../src/core/session/session.ts";
import { SessionStore } from "../src/core/sessions.ts";
import { SettingsStore } from "../src/core/settings.ts";
import {
	type BuildSystemPromptOptions,
	type NormalizedBuildSystemPromptOptions,
	normalizeBuildSystemPromptOptions,
} from "../src/core/system-prompt.ts";
import { AuthStorage } from "../src/core/vault.ts";
import { createAssistantMessage } from "./assistant-fixture.ts";
import {
	createModelRegistry,
	getModelRuntime,
	registerTestAnthropicProvider,
	testAnthropicModel,
} from "./model-run-test-utils.ts";
import {
	createTestExtensionsResult,
	createTestResourceLoader,
} from "./test-helpers.ts";

// assistant stream

class MockAssistantStream extends EventStream<
	AssistantMessageEvent,
	AssistantMessage
> {
	constructor() {
		super(
			(event) => event.type === "done" || event.type === "error",
			(event) => {
				if (event.type === "done") return event.message;
				if (event.type === "error") return event.error;
				throw new Error("Unexpected event type");
			},
		);
	}
}

// abort watcher

function watchAbort(
	stream: MockAssistantStream,
	signal: AbortSignal | undefined,
): void {
	const check = () => {
		if (signal?.aborted) {
			stream.push({
				type: "error",
				reason: "aborted",
				error: createAssistantMessage("Aborted"),
			});
			return;
		}
		setTimeout(check, 5);
	};
	check();
}

describe("RunSession concurrent prompt guard", () => {
	let session: RunSession;
	let tempDir: string;

	beforeEach(async () => {
		tempDir = join(tmpdir(), `gama-concurrent-test-${Date.now()}`);
		mkdirSync(tempDir, { recursive: true });
	});

	afterEach(async () => {
		delete (globalThis as typeof globalThis & { testExtensionApi?: unknown })
			.testExtensionApi;
		delete (globalThis as typeof globalThis & { testCommandRuns?: unknown })
			.testCommandRuns;
		if (session) {
			session.dispose();
		}
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true });
		}
	});

	async function createSession(onAbort?: () => void) {
		const model = testAnthropicModel;
		let abortSignal: AbortSignal | undefined;

		const agent = new Runner({
			getApiKey: () => "test-key",
			initialState: {
				model,
				systemPrompt: "Test",
				tools: [],
			},
			streamFn: (_model, _context, options) => {
				abortSignal = options?.signal;
				const stream = new MockAssistantStream();
				queueMicrotask(() => {
					stream.push({
						type: "start",
						partial: createAssistantMessage(""),
					});
					watchAbort(stream, abortSignal);
				});
				return stream;
			},
		});

		const sessionManager = SessionStore.inMemory();
		const settingsManager = SettingsStore.create(tempDir, tempDir);
		const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
		const modelRegistry = await createModelRegistry(authStorage, tempDir);
		registerTestAnthropicProvider(modelRegistry);
		await authStorage.modify("anthropic", async () => ({
			type: "api_key",
			key: "test-key",
		}));

		session = new RunSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader(),
			...(onAbort ? { onAbort } : {}),
		});

		return session;
	}

	it("runs the abort hook before the run is marked idle", async () => {
		let streamingAtAbort: boolean | undefined;
		await createSession(() => {
			streamingAtAbort = session.isStreaming;
		});

		const firstPrompt = session.prompt("First message");
		await new Promise((resolve) => setTimeout(resolve, 10));
		await session.abort();

		expect(streamingAtAbort).toBe(true);
		await firstPrompt.catch(() => {});
	});

	it("throw when prompt() called while streaming", async () => {
		await createSession();

		const firstPrompt = session.prompt("First message");

		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(session.isStreaming).toBe(true);

		await expect(session.prompt("Second message")).rejects.toThrow(
			"Agent busy",
		);

		await session.abort();
		await firstPrompt.catch(() => {});
	});

	it(
		"reject a second prompt() issued " +
			"during the first prompt's async setup",
		async () => {
			await createSession();
			let settledCount = 0;
			session.subscribe((event) => {
				if (event.type === "agent_settled") settledCount++;
			});

			const firstPrompt = session.prompt("First message");
			const secondPrompt = session.prompt("Second message");

			await expect(secondPrompt).rejects.toThrow("Agent busy");

			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(session.isStreaming).toBe(true);
			expect(settledCount).toBe(0);

			await session.abort();
			await firstPrompt.catch(() => {});
			expect(settledCount).toBe(1);
		},
	);

	it("allow steer() while streaming", async () => {
		await createSession();

		const firstPrompt = session.prompt("First message");
		await new Promise((resolve) => setTimeout(resolve, 10));

		await expect(session.steer("Steering message")).resolves.toBe("queued");
		expect(session.pendingMessageCount).toBe(1);

		await session.abort();
		await firstPrompt.catch(() => {});
	});

	it("allow followUp() while streaming", async () => {
		await createSession();

		const firstPrompt = session.prompt("First message");
		await new Promise((resolve) => setTimeout(resolve, 10));

		await expect(session.followUp("Follow-up message")).resolves.toBe(
			"queued",
		);
		expect(session.pendingMessageCount).toBe(1);

		await session.abort();
		await firstPrompt.catch(() => {});
	});

	it("queue extension-origin steering messages while streaming", async () => {
		const model = testAnthropicModel;
		let abortSignal: AbortSignal | undefined;
		let sawSteeringMessage = false;
		let lastInputSource: string | undefined;
		const queueEvents: Array<{
			steering: readonly string[];
			followUp: readonly string[];
		}> = [];

		const agent = new Runner({
			getApiKey: () => "test-key",
			initialState: {
				model,
				systemPrompt: "Test",
				tools: [],
			},
			streamFn: (_model, context, options) => {
				abortSignal = options?.signal;
				const stream = new MockAssistantStream();
				queueMicrotask(() => {
					const userTexts = context.messages
						.filter((message) => message.role === "user")
						.map((message) => {
							if (typeof message.content === "string") {
								return message.content;
							}
							return message.content
								.filter(
									(part): part is TextContent | ImageContent =>
										typeof part === "object" && part !== null,
								)
								.filter(
									(part): part is TextContent => part.type === "text",
								)
								.map((part) => part.text)
								.join("\n");
						});

					if (userTexts.includes("Steer from extension")) {
						sawSteeringMessage = true;
						stream.push({
							type: "start",
							partial: createAssistantMessage(""),
						});
						stream.push({
							type: "done",
							reason: "stop",
							message: createAssistantMessage("Steered"),
						});
						return;
					}

					stream.push({
						type: "start",
						partial: createAssistantMessage(""),
					});
					watchAbort(stream, abortSignal);
				});
				return stream;
			},
		});

		const sessionManager = SessionStore.inMemory();
		const settingsManager = SettingsStore.create(tempDir, tempDir);
		const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
		const modelRegistry = await createModelRegistry(authStorage, tempDir);
		registerTestAnthropicProvider(modelRegistry);
		await authStorage.modify("anthropic", async () => ({
			type: "api_key",
			key: "test-key",
		}));

		const extensionsResult = await createTestExtensionsResult([
			(gama) => {
				(
					globalThis as typeof globalThis & { testExtensionApi?: unknown }
				).testExtensionApi = gama;
			},
			(gama) => {
				gama.on("input", async (event) => {
					lastInputSource = event.source;
				});
			},
		]);

		session = new RunSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader({ extensionsResult }),
		});
		session.subscribe((event) => {
			if (event.type === "queue_update") {
				queueEvents.push({
					steering: event.steering,
					followUp: event.followUp,
				});
			}
		});

		const firstPrompt = session.prompt("First message");
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(session.isStreaming).toBe(true);

		const gama = (
			globalThis as typeof globalThis & {
				testExtensionApi?: {
					sendUserMessage: (
						content: string,
						options?: { deliverAs?: "steer" | "followUp" },
					) => void;
				};
			}
		).testExtensionApi;
		expect(gama).toBeDefined();

		gama!.sendUserMessage("Steer from extension", { deliverAs: "steer" });
		await new Promise((resolve) => setTimeout(resolve, 25));

		expect(session.pendingMessageCount).toBe(1);
		expect(session.getSteeringMessages()).toContain("Steer from extension");
		expect(lastInputSource).toBe("extension");
		expect(
			queueEvents.some((event) =>
				event.steering.includes("Steer from extension"),
			),
		).toBe(true);

		await session.abort();
		await firstPrompt.catch(() => {});

		expect(sawSteeringMessage).toBe(true);
	});

	it("allow prompt() after previous completes", async () => {
		const model = testAnthropicModel;
		const agent = new Runner({
			getApiKey: () => "test-key",
			initialState: {
				model,
				systemPrompt: "Test",
				tools: [],
			},
			streamFn: () => {
				const stream = new MockAssistantStream();
				queueMicrotask(() => {
					stream.push({
						type: "start",
						partial: createAssistantMessage(""),
					});
					stream.push({
						type: "done",
						reason: "stop",
						message: createAssistantMessage("Done"),
					});
				});
				return stream;
			},
		});

		const sessionManager = SessionStore.inMemory();
		const settingsManager = SettingsStore.create(tempDir, tempDir);
		const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
		const modelRegistry = await createModelRegistry(authStorage, tempDir);
		registerTestAnthropicProvider(modelRegistry);
		await authStorage.modify("anthropic", async () => ({
			type: "api_key",
			key: "test-key",
		}));

		session = new RunSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader(),
		});

		await session.prompt("First message");

		expect(session.isStreaming).toBe(false);

		await expect(session.prompt("Second message")).resolves.not.toThrow();
	});

	it("wait for queued agent events before emitting tool_call", async () => {
		const model = testAnthropicModel;
		const tool = {
			name: "dummy",
			description: "Dummy tool",
			label: "dummy",
			parameters: Type.Object({ q: Type.String() }),
			execute: async (_toolCallId: string, params: unknown) => {
				const q =
					typeof params === "object" && params !== null && "q" in params
						? String((params as { q: unknown }).q)
						: "";
				return {
					content: [{ type: "text" as const, text: `result:${q}` }],
					details: {},
				};
			},
		};

		const agent = new Runner({
			getApiKey: () => "test-key",
			initialState: {
				model,
				systemPrompt: "Test",
				tools: [tool],
			},
			streamFn: async (_model, context) => {
				const stream = new MockAssistantStream();
				queueMicrotask(() => {
					const toolResultCount = context.messages.filter(
						(message) => message.role === "toolResult",
					).length;
					if (toolResultCount > 0) {
						const message: AssistantMessage = {
							role: "assistant",
							content: [{ type: "text", text: "done" }],
							api: "anthropic-messages",
							provider: "anthropic",
							model: "mock",
							usage: {
								input: 1,
								output: 1,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 2,
								cost: {
									input: 0,
									output: 0,
									cacheRead: 0,
									cacheWrite: 0,
									total: 0,
								},
							},
							stopReason: "stop",
							timestamp: Date.now(),
						};
						stream.push({
							type: "start",
							partial: { ...message, content: [] },
						});
						stream.push({ type: "done", reason: "stop", message });
						return;
					}

					const message: AssistantMessage = {
						role: "assistant",
						content: [
							{
								type: "toolCall",
								id: "toolu_1",
								name: "dummy",
								arguments: { q: "x" },
							},
							{
								type: "toolCall",
								id: "toolu_2",
								name: "dummy",
								arguments: { q: "y" },
							},
						],
						api: "anthropic-messages",
						provider: "anthropic",
						model: "mock",
						usage: {
							input: 1,
							output: 1,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 2,
							cost: {
								input: 0,
								output: 0,
								cacheRead: 0,
								cacheWrite: 0,
								total: 0,
							},
						},
						stopReason: "toolUse",
						timestamp: Date.now(),
					};

					stream.push({
						type: "start",
						partial: { ...message, content: [] },
					});
					stream.push({ type: "done", reason: "toolUse", message });
				});
				return stream;
			},
		});

		const sessionManager = SessionStore.inMemory();
		const settingsManager = SettingsStore.create(tempDir, tempDir);
		const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
		const modelRegistry = await createModelRegistry(authStorage, tempDir);
		registerTestAnthropicProvider(modelRegistry);
		await authStorage.modify("anthropic", async () => ({
			type: "api_key",
			key: "test-key",
		}));

		session = new RunSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader(),
			baseToolsOverride: { dummy: tool },
		});

		const snapshots: string[][] = [];
		const sessionWithRunner = session as unknown as {
			_extensionRunner?: {
				hasHandlers: (eventType: string) => boolean;
				emit: (event: {
					type: string;
					message?: { role?: string };
				}) => Promise<void>;
				emitMessageEnd: (event: {
					type: string;
					message?: { role?: string };
				}) => Promise<undefined>;
				emitToolCall: (event: {
					type: string;
					toolCallId: string;
				}) => Promise<undefined>;
				emitInput: (
					text: string,
					images: unknown,
					source: "interactive" | "rpc" | "extension",
					streamingBehavior?: "steer" | "followUp",
				) => Promise<{ action: "continue" }>;
				emitBeforeAgentStart: (
					prompt: string,
					images: unknown,
					systemPromptOptions: BuildSystemPromptOptions,
				) => Promise<{
					messages: [];
					systemPromptOptions: NormalizedBuildSystemPromptOptions;
				}>;
				invalidate: (message?: string) => void;
			};
		};
		sessionWithRunner._extensionRunner = {
			hasHandlers: (eventType) => eventType === "tool_call",
			emit: async () => {},
			emitMessageEnd: async () => undefined,
			emitToolCall: async () => {
				snapshots.push(
					sessionManager
						.getEntries()
						.filter((entry) => entry.type === "message")
						.map((entry) => entry.message.role),
				);
				return undefined;
			},
			emitInput: async () => ({ action: "continue" }),
			emitBeforeAgentStart: async (
				_prompt,
				_images,
				systemPromptOptions,
			) => ({
				messages: [],
				systemPromptOptions:
					normalizeBuildSystemPromptOptions(systemPromptOptions),
			}),
			invalidate: () => {},
		};

		await session.prompt("hi");
		await session.agent.waitForIdle();

		expect(snapshots).toEqual([
			["system", "user", "assistant"],
			["system", "user", "assistant"],
		]);
	});

	it(
		"persist message_end events in " + "order with slow extension handlers",
		async () => {
			const model = testAnthropicModel;
			const tool = {
				name: "dummy",
				description: "Dummy tool",
				label: "dummy",
				parameters: Type.Object({ q: Type.String() }),
				execute: async (_toolCallId: string, params: unknown) => {
					const q =
						typeof params === "object" && params !== null && "q" in params
							? String((params as { q: unknown }).q)
							: "";
					return {
						content: [{ type: "text" as const, text: `result:${q}` }],
						details: {},
					};
				},
			};

			const agent = new Runner({
				getApiKey: () => "test-key",
				initialState: {
					model,
					systemPrompt: "Test",
					tools: [tool],
				},
				streamFn: async (_model, context) => {
					const stream = new MockAssistantStream();
					queueMicrotask(() => {
						const hasToolResult = context.messages.some(
							(message) => message.role === "toolResult",
						);

						if (hasToolResult) {
							const message: AssistantMessage = {
								role: "assistant",
								content: [{ type: "text", text: "done" }],
								api: "anthropic-messages",
								provider: "anthropic",
								model: "mock",
								usage: {
									input: 1,
									output: 1,
									cacheRead: 0,
									cacheWrite: 0,
									totalTokens: 2,
									cost: {
										input: 0,
										output: 0,
										cacheRead: 0,
										cacheWrite: 0,
										total: 0,
									},
								},
								stopReason: "stop",
								timestamp: Date.now(),
							};
							stream.push({
								type: "start",
								partial: { ...message, content: [] },
							});
							stream.push({ type: "done", reason: "stop", message });
							return;
						}

						const message: AssistantMessage = {
							role: "assistant",
							content: [
								{ type: "text", text: "calling tool" },
								{
									type: "toolCall",
									id: "toolu_1",
									name: "dummy",
									arguments: { q: "x" },
								},
							],
							api: "anthropic-messages",
							provider: "anthropic",
							model: "mock",
							usage: {
								input: 1,
								output: 1,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 2,
								cost: {
									input: 0,
									output: 0,
									cacheRead: 0,
									cacheWrite: 0,
									total: 0,
								},
							},
							stopReason: "toolUse",
							timestamp: Date.now(),
						};

						stream.push({
							type: "start",
							partial: { ...message, content: [] },
						});
						stream.push({ type: "done", reason: "toolUse", message });
					});
					return stream;
				},
			});

			const sessionManager = SessionStore.inMemory();
			const settingsManager = SettingsStore.create(tempDir, tempDir);
			const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
			const modelRegistry = await createModelRegistry(authStorage, tempDir);
			registerTestAnthropicProvider(modelRegistry);
			await authStorage.modify("anthropic", async () => ({
				type: "api_key",
				key: "test-key",
			}));

			session = new RunSession({
				agent,
				sessionManager,
				settingsManager,
				cwd: tempDir,
				modelRuntime: getModelRuntime(modelRegistry),
				resourceLoader: createTestResourceLoader(),
				baseToolsOverride: { dummy: tool },
			});

			const sessionWithRunner = session as unknown as {
				_extensionRunner?: {
					hasHandlers: (eventType: string) => boolean;
					emit: (event: {
						type: string;
						message?: { role?: string };
					}) => Promise<void>;
					emitMessageEnd: (event: {
						type: string;
						message?: { role?: string };
					}) => Promise<undefined>;
					emitInput: (
						text: string,
						images: unknown,
						source: "interactive" | "rpc" | "extension",
						streamingBehavior?: "steer" | "followUp",
					) => Promise<{ action: "continue" }>;
					emitBeforeAgentStart: (
						prompt: string,
						images: unknown,
						systemPromptOptions: BuildSystemPromptOptions,
					) => Promise<{
						messages: [];
						systemPromptOptions: NormalizedBuildSystemPromptOptions;
					}>;
					invalidate: (message?: string) => void;
				};
			};
			sessionWithRunner._extensionRunner = {
				hasHandlers: () => false,
				emit: async () => {},
				emitMessageEnd: async (event) => {
					if (
						event.type === "message_end" &&
						event.message?.role === "assistant"
					) {
						await new Promise((resolve) => setTimeout(resolve, 40));
					}
					return undefined;
				},
				emitInput: async () => ({ action: "continue" }),
				emitBeforeAgentStart: async (
					_prompt,
					_images,
					systemPromptOptions,
				) => ({
					messages: [],
					systemPromptOptions:
						normalizeBuildSystemPromptOptions(systemPromptOptions),
				}),
				invalidate: () => {},
			};

			await session.prompt("hi");
			await session.agent.waitForIdle();
			await new Promise((resolve) => setTimeout(resolve, 100));

			const messageEntries = sessionManager
				.getEntries()
				.filter((entry) => entry.type === "message");
			expect(messageEntries.map((entry) => entry.message.role)).toEqual([
				"system",
				"user",
				"assistant",
				"toolResult",
				"system",
				"assistant",
			]);
		},
	);
});
