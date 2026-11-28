// SESSION COMPACTION ----------------------------------------------------------

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Runner } from "@huranth/gama-agent-core";
import { fauxAssistantMessage } from "@huranth/gama-ai";
import { registerFauxProvider, streamSimple } from "@huranth/gama-ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunSession, type SessionEvent } from "../src/core/session/session.ts";
import { SessionStore } from "../src/core/sessions.ts";
import { SettingsStore } from "../src/core/settings.ts";
import { AuthStorage } from "../src/core/vault.ts";
import { createCodingTools } from "../src/index.ts";
import {
	createModelRegistry,
	getModelRuntime,
} from "./model-run-test-utils.ts";
import { createTestResourceLoader } from "./test-helpers.ts";

describe("RunSession compaction e2e", () => {
	let session: RunSession;
	let tempDir: string;
	let sessionManager: SessionStore;
	let events: SessionEvent[];

	beforeEach(async () => {
		tempDir = join(tmpdir(), `gama-compaction-test-${Date.now()}`);
		mkdirSync(tempDir, { recursive: true });

		events = [];
	});

	afterEach(async () => {
		if (session) {
			session.dispose();
		}
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true });
		}
	});

	async function createSession(inMemory = false) {
		const faux = registerFauxProvider();
		const model = faux.getModel();
		faux.setResponses(
			Array.from({ length: 12 }, (_, index) =>
				fauxAssistantMessage(
					`## Objective\n- response ${index}\n${"- detail\n".repeat(40)}`,
				),
			),
		);
		const agent = new Runner({
			getApiKey: () => "faux-key",
			streamFn: streamSimple,
			initialState: {
				model,
				systemPrompt: "You are a helpful assistant. Be concise.",
				tools: createCodingTools(process.cwd()),
			},
		});

		sessionManager = inMemory
			? SessionStore.inMemory()
			: SessionStore.create(tempDir);
		const settingsManager = SettingsStore.create(tempDir, tempDir);
		settingsManager.applyOverrides({ compaction: { keepRecentTokens: 1 } });
		const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
		await authStorage.modify(model.provider, async () => ({
			type: "api_key",
			key: "faux-key",
		}));
		const modelRegistry = await createModelRegistry(authStorage);
		modelRegistry.registerProvider(model.provider, {
			baseUrl: model.baseUrl,
			apiKey: "faux-key",
			api: faux.api,
			models: faux.models.map((registeredModel) => ({
				id: registeredModel.id,
				name: registeredModel.name,
				api: registeredModel.api,
				reasoning: registeredModel.reasoning,
				input: registeredModel.input,
				cost: registeredModel.cost,
				contextWindow: registeredModel.contextWindow,
				maxTokens: registeredModel.maxTokens,
			})),
		});

		session = new RunSession({
			agent,
			sessionManager,
			settingsManager,
			cwd: tempDir,
			modelRuntime: getModelRuntime(modelRegistry),
			resourceLoader: createTestResourceLoader(),
		});

		session.subscribe((event) => {
			events.push(event);
		});
		await session.bindExtensions({});

		return session;
	}

	it("trigger manual compaction via compact()", async () => {
		await createSession();

		await session.prompt("What is 2+2? Reply with just the number.");
		await session.agent.waitForIdle();

		await session.prompt("What is 3+3? Reply with just the number.");
		await session.agent.waitForIdle();

		const result = await session.compact();

		expect(result.summary).toBeDefined();
		expect(result.summary.length).toBeGreaterThan(0);
		expect(result.tokensBefore).toBeGreaterThan(0);

		const messages = session.messages;
		expect(messages.length).toBeGreaterThan(0);

		const firstTurn = messages.find((message) => message.role !== "system");
		expect(firstTurn?.role).toBe("compactionSummary");
	}, 120000);

	it("maintain valid session state after compaction", async () => {
		await createSession();

		await session.prompt("What is the capital of France? One word answer.");
		await session.agent.waitForIdle();

		await session.prompt("What is the capital of Germany? One word answer.");
		await session.agent.waitForIdle();

		await session.compact();

		await session.prompt("What is the capital of Italy? One word answer.");
		await session.agent.waitForIdle();

		expect(session.messages.length).toBeGreaterThan(0);

		const assistantMessages = session.messages.filter(
			(m) => m.role === "assistant",
		);
		expect(assistantMessages.length).toBeGreaterThan(0);
	}, 180000);

	it("persist compaction to session file", async () => {
		await createSession();

		await session.prompt("Say hello");
		await session.agent.waitForIdle();

		await session.prompt("Say goodbye");
		await session.agent.waitForIdle();

		await session.compact();

		const entries = sessionManager.getEntries();

		const compactionEntries = entries.filter((e) => e.type === "compaction");
		expect(compactionEntries.length).toBe(1);

		const compaction = compactionEntries[0];
		expect(compaction.type).toBe("compaction");
		if (compaction.type === "compaction") {
			expect(compaction.summary.length).toBeGreaterThan(0);
			expect(typeof compaction.firstKeptEntryId).toBe("string");
			expect(compaction.tokensBefore).toBeGreaterThan(0);
		}
	}, 120000);

	it("fork with --no-session mode (in-memory only)", async () => {
		await createSession(true);

		await session.prompt("What is 2+2? Reply with just the number.");
		await session.agent.waitForIdle();

		await session.prompt("What is 3+3? Reply with just the number.");
		await session.agent.waitForIdle();

		const result = await session.compact();

		expect(result.summary).toBeDefined();
		expect(result.summary.length).toBeGreaterThan(0);

		const entries = sessionManager.getEntries();
		const compactionEntries = entries.filter((e) => e.type === "compaction");
		expect(compactionEntries.length).toBe(1);
	}, 120000);

	it("emit compaction events during manual compaction", async () => {
		await createSession();

		await session.prompt("Say hello");
		await session.agent.waitForIdle();

		await session.compact();

		const compactionEvents = events.filter(
			(e) => e.type === "compaction_start" || e.type === "compaction_end",
		);
		expect(compactionEvents).toHaveLength(2);
		expect(compactionEvents[0]).toEqual({
			type: "compaction_start",
			reason: "manual",
		});
		expect(compactionEvents[1]).toMatchObject({
			type: "compaction_end",
			reason: "manual",
			aborted: false,
			willRetry: false,
		});

		const messageEndEvents = events.filter((e) => e.type === "message_end");
		expect(messageEndEvents.length).toBeGreaterThan(0);
	}, 120000);
});
