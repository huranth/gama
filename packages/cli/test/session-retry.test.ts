// SESSION RETRY ---------------------------------------------------------------

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AgentEvent,
	type AgentTool,
	Runner,
} from "@huranth/gama-agent-core";
import {
	type AssistantMessage,
	type AssistantMessageEvent,
	EventStream,
} from "@huranth/gama-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunSession } from "../src/core/session/session.ts";
import { SessionStore } from "../src/core/sessions.ts";
import { SettingsStore } from "../src/core/settings.ts";
import { AuthStorage } from "../src/core/vault.ts";
import { createAssistantMessage as makeMsg } from "./assistant-fixture.ts";
import {
	createModelRegistry,
	getModelRuntime,
	registerTestAnthropicProvider,
	testAnthropicModel,
} from "./model-run-test-utils.ts";
import { createTestResourceLoader } from "./test-helpers.ts";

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

// assistant message

function createAssistantMessage(
	text: string,
	overrides?: Partial<AssistantMessage>,
): AssistantMessage {
	return makeMsg(text, overrides);
}

// TYPES -----------------------------------------------------------------------

type SessionWithExtensionEmitHook = {
	_emitExtensionEvent: (event: AgentEvent) => Promise<void>;
};

describe("RunSession retry", () => {
	let session: RunSession;
	let tempDir: string;

	beforeEach(async () => {
		tempDir = join(tmpdir(), `gama-retry-test-${Date.now()}`);
		mkdirSync(tempDir, { recursive: true });
	});

	afterEach(() => {
		if (session) {
			session.dispose();
		}
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true });
		}
	});

	async function createSession(options?: {
		failCount?: number;
		maxRetries?: number;
		maxAgentDelayMs?: number;
		delayAssistantMessageEndMs?: number;
	}) {
		const failCount = options?.failCount ?? 1;
		const maxRetries = options?.maxRetries ?? 3;
		const maxAgentDelayMs = options?.maxAgentDelayMs ?? 60000;
		const delayAssistantMessageEndMs =
			options?.delayAssistantMessageEndMs ?? 0;
		let callCount = 0;

		const model = testAnthropicModel;
		const agent = new Runner({
			getApiKey: () => "test-key",
			initialState: { model, systemPrompt: "Test", tools: [] },
			streamFn: () => {
				callCount++;
				const stream = new MockAssistantStream();
				queueMicrotask(() => {
					if (callCount <= failCount) {
						const msg = createAssistantMessage("", {
							stopReason: "error",
							errorMessage: "overloaded_error",
						});
						stream.push({ type: "start", partial: msg });
						stream.push({ type: "error", reason: "error", error: msg });
					} else {
						const msg = createAssistantMessage("Success");
						stream.push({ type: "start", partial: msg });
						stream.push({ type: "done", reason: "stop", message: msg });
					}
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
		settingsManager.applyOverrides({
			retry: { enabled: true, maxRetries, baseDelayMs: 1, maxAgentDelayMs },
		});

		session = new RunSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader(),
		});

		if (delayAssistantMessageEndMs > 0) {
			const sessionWithHook =
				session as unknown as SessionWithExtensionEmitHook;
			const original =
				sessionWithHook._emitExtensionEvent.bind(sessionWithHook);
			sessionWithHook._emitExtensionEvent = async (event: AgentEvent) => {
				if (
					event.type === "message_end" &&
					event.message.role === "assistant"
				) {
					await new Promise((resolve) =>
						setTimeout(resolve, delayAssistantMessageEndMs),
					);
				}
				await original(event);
			};
		}

		return { session, getCallCount: () => callCount };
	}

	it("retries after a transient error and succeeds", async () => {
		const created = await createSession({ failCount: 1 });
		const events: string[] = [];
		created.session.subscribe((event) => {
			if (event.type === "auto_retry_start")
				events.push(`start:${event.attempt}`);
			if (event.type === "auto_retry_end")
				events.push(`end:success=${event.success}`);
		});

		await created.session.prompt("Test");

		expect(created.getCallCount()).toBe(2);
		expect(events).toEqual(["start:1", "end:success=true"]);
		expect(created.session.isRetrying).toBe(false);
	});

	it("exhausts max retries and emits failure", async () => {
		const created = await createSession({ failCount: 99, maxRetries: 2 });
		const events: string[] = [];
		created.session.subscribe((event) => {
			if (event.type === "auto_retry_start")
				events.push(`start:${event.attempt}`);
			if (event.type === "auto_retry_end")
				events.push(`end:success=${event.success}`);
		});

		await created.session.prompt("Test");

		expect(created.getCallCount()).toBe(3);
		expect(events).toContain("start:1");
		expect(events).toContain("start:2");
		expect(events).toContain("end:success=false");
		expect(created.session.isRetrying).toBe(false);
	});

	it("caps agent retry delay", async () => {
		const created = await createSession({
			failCount: 4,
			maxRetries: 5,
			maxAgentDelayMs: 5,
		});
		const delays: number[] = [];
		created.session.subscribe((event) => {
			if (event.type === "auto_retry_start") delays.push(event.delayMs);
		});

		await created.session.prompt("Test");

		expect(delays).toEqual([1, 2, 4, 5]);
	});

	it(
		"prompt waits for retry completion even when assistant message_end " +
			"handling is delayed",
		async () => {
			const created = await createSession({
				failCount: 1,
				delayAssistantMessageEndMs: 40,
			});

			await created.session.prompt("Test");

			expect(created.getCallCount()).toBe(2);
			expect(created.session.isRetrying).toBe(false);
		},
	);

	it("retries provider network_error failures", async () => {
		const created = await createSession({ failCount: 0 });
		let callCount = 0;
		const streamFn = () => {
			callCount++;
			const stream = new MockAssistantStream();
			queueMicrotask(() => {
				if (callCount === 1) {
					const msg = createAssistantMessage("", {
						stopReason: "error",
						errorMessage: "Provider finish_reason: network_error",
					});
					stream.push({ type: "start", partial: msg });
					stream.push({ type: "error", reason: "error", error: msg });
					return;
				}

				const msg = createAssistantMessage("Recovered after retry");
				stream.push({ type: "start", partial: msg });
				stream.push({ type: "done", reason: "stop", message: msg });
			});
			return stream;
		};
		created.session.dispose();

		const model = testAnthropicModel;
		const agent = new Runner({
			getApiKey: () => "test-key",
			initialState: { model, systemPrompt: "Test", tools: [] },
			streamFn: streamFn,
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
		settingsManager.applyOverrides({
			retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 },
		});
		session = new RunSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader(),
		});

		const events: string[] = [];
		session.subscribe((event) => {
			if (event.type === "auto_retry_start")
				events.push(`start:${event.attempt}`);
			if (event.type === "auto_retry_end")
				events.push(`end:success=${event.success}`);
		});

		await session.prompt("Test");

		expect(callCount).toBe(2);
		expect(events).toEqual(["start:1", "end:success=true"]);
	});

	it(
		"prompt waits for full agent loop " + "when retry produces tool calls",
		async () => {
			let callCount = 0;
			const toolExecuted = { value: false };

			const echoTool: AgentTool = {
				name: "echo",
				label: "Echo",
				description: "Echo text back",
				parameters: Type.Object({ text: Type.String() }),
				execute: async () => {
					toolExecuted.value = true;
					return {
						content: [{ type: "text", text: "echoed" }],
						details: undefined,
					};
				},
			};

			const model = testAnthropicModel;
			const agent = new Runner({
				getApiKey: () => "test-key",
				initialState: { model, systemPrompt: "Test", tools: [] },
				streamFn: () => {
					callCount++;
					const stream = new MockAssistantStream();
					queueMicrotask(() => {
						if (callCount === 1) {
							const msg = createAssistantMessage("", {
								stopReason: "error",
								errorMessage: "overloaded_error",
							});
							stream.push({ type: "start", partial: msg });
							stream.push({
								type: "error",
								reason: "error",
								error: msg,
							});
						} else if (callCount === 2) {
							const msg: AssistantMessage = {
								...createAssistantMessage("Looking that up now."),
								stopReason: "toolUse",
								content: [
									{ type: "text", text: "Looking that up now." },
									{
										type: "toolCall",
										id: "call_1",
										name: "echo",
										arguments: { text: "hello" },
									},
								],
							};
							stream.push({ type: "start", partial: msg });
							stream.push({
								type: "done",
								reason: "toolUse",
								message: msg,
							});
						} else {
							const msg = createAssistantMessage("Final answer.");
							stream.push({ type: "start", partial: msg });
							stream.push({
								type: "done",
								reason: "stop",
								message: msg,
							});
						}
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
			settingsManager.applyOverrides({
				retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 },
			});

			session = new RunSession({
				agent,
				sessionManager,
				settingsManager,
				cwd: tempDir,
				modelRuntime: getModelRuntime(modelRegistry),
				resourceLoader: createTestResourceLoader(),
				baseToolsOverride: { echo: echoTool },
			});

			await session.prompt("Test");

			expect(callCount).toBe(3);
			expect(toolExecuted.value).toBe(true);
			expect(session.isStreaming).toBe(false);
			await session.prompt("Follow-up");
			expect(callCount).toBe(4);
		},
	);

	it("abortRetry cancels an active retry", async () => {
		let callCount = 0;
		let retryStarted: () => void = () => {};
		const retryStartedPromise = new Promise<void>((resolve) => {
			retryStarted = resolve;
		});
		const model = testAnthropicModel;
		const agent = new Runner({
			getApiKey: () => "test-key",
			initialState: { model, systemPrompt: "Test", tools: [] },
			streamFn: () => {
				callCount++;
				const stream = new MockAssistantStream();
				if (callCount === 1) {
					queueMicrotask(() => {
						const msg = createAssistantMessage("", {
							stopReason: "error",
							errorMessage: "overloaded_error",
						});
						stream.push({ type: "start", partial: msg });
						stream.push({ type: "error", reason: "error", error: msg });
					});
				} else {
					retryStarted();
					setTimeout(() => {
						const msg = createAssistantMessage("", {
							stopReason: "error",
							errorMessage: "overloaded_error",
						});
						stream.push({ type: "start", partial: msg });
						stream.push({ type: "error", reason: "error", error: msg });
					}, 50);
				}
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
		settingsManager.applyOverrides({
			retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 },
		});
		session = new RunSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader(),
		});

		const prompt = session.prompt("Test");
		await retryStartedPromise;
		session.abortRetry();
		await prompt;

		expect(callCount).toBe(2);
		expect(session.isRetrying).toBe(false);
	}, 2000);
});
