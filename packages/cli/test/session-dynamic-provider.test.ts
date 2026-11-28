// SESSION DYNAMIC -------------------------------------------------------------

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Provider } from "@huranth/gama-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExtensionFactory } from "../src/core/kit.ts";
import { createAgentSession } from "../src/core/kit.ts";
import { ModelHub } from "../src/core/model-run.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SessionStore } from "../src/core/sessions.ts";
import { SettingsStore } from "../src/core/settings.ts";
import { AuthStorage } from "../src/core/vault.ts";
import { testAnthropicModel } from "./model-run-test-utils.ts";

// anthropic provider

function nativeAnthropicProvider(baseUrl: string): Provider {
	const model = { ...testAnthropicModel, baseUrl };
	return {
		id: "anthropic",
		name: "Native Anthropic",
		baseUrl,
		auth: {
			apiKey: {
				name: "Test API key",
				resolve: async () => ({
					auth: { apiKey: "test-key" },
					source: "test",
				}),
			},
		},
		getModels: () => [model],
		stream: () => {
			throw new Error("unused");
		},
		streamSimple: () => {
			throw new Error("unused");
		},
	};
}

describe("RunSession dynamic provider registration", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = join(
			tmpdir(),
			`gama-dynamic-provider-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	async function createSession(
		extensionFactories: ExtensionFactory[],
		options: { seedModelsJson?: boolean } = {},
	) {
		const settingsManager = SettingsStore.create(tempDir, agentDir);
		const sessionManager = SessionStore.inMemory();
		const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
		await authStorage.modify("anthropic", async () => ({
			type: "api_key",
			key: "test-key",
		}));
		if (options.seedModelsJson ?? true) {
			writeFileSync(
				join(agentDir, "models.json"),
				JSON.stringify({
					providers: {
						anthropic: {
							apiKey: "test-key",
							api: "anthropic-messages",
							models: [
								{
									id: testAnthropicModel.id,
									name: testAnthropicModel.name,
									reasoning: true,
									input: ["text"],
									cost: testAnthropicModel.cost,
									contextWindow: 200_000,
									maxTokens: 8192,
									baseUrl: "https://api.anthropic.com",
								},
							],
						},
					},
				}),
			);
		}
		const modelRuntime = await ModelHub.create({
			credentials: authStorage,
			modelsPath: join(agentDir, "models.json"),
		});
		const resourceLoader = new DefaultResourceLoader({
			cwd: tempDir,
			agentDir,
			settingsManager,
			extensionFactories,
		});
		await resourceLoader.reload();

		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model: testAnthropicModel,
			settingsManager,
			sessionManager,
			modelRuntime,
			resourceLoader,
		});

		return session;
	}

	async function capturePromptBaseUrl(
		session: Awaited<ReturnType<typeof createSession>>,
	): Promise<string | undefined> {
		let baseUrl: string | undefined;
		session.agent.streamFunction = async (model) => {
			baseUrl = model.baseUrl;
			throw new Error("stop");
		};
		await session.prompt("hello");
		return baseUrl;
	}

	it(
		"applies top-level registerProvider " + "overrides to the active model",
		async () => {
			const session = await createSession([
				(gama) => {
					gama.registerProvider("anthropic", {
						baseUrl: "http://localhost:8080/top-level",
					});
				},
			]);

			expect(session.model?.baseUrl).toBe("http://localhost:8080/top-level");
			expect(await capturePromptBaseUrl(session)).toBe(
				"http://localhost:8080/top-level",
			);

			session.dispose();
		},
	);

	it(
		"applies session_start registerProvider " +
			"overrides to the active model",
		async () => {
			const session = await createSession([
				(gama) => {
					gama.on("session_start", () => {
						gama.registerProvider("anthropic", {
							baseUrl: "http://localhost:8080/session-start",
						});
					});
				},
			]);

			await session.bindExtensions({});

			expect(session.model?.baseUrl).toBe(
				"http://localhost:8080/session-start",
			);
			expect(await capturePromptBaseUrl(session)).toBe(
				"http://localhost:8080/session-start",
			);

			session.dispose();
		},
	);

	it(
		"registers native gama-ai " + "providers during extension loading",
		async () => {
			const session = await createSession(
				[
					(gama) => {
						gama.registerProvider(
							nativeAnthropicProvider(
								"http://localhost:8080/native-top-level",
							),
						);
					},
				],
				{ seedModelsJson: false },
			);

			expect(session.model?.baseUrl).toBe(
				"http://localhost:8080/native-top-level",
			);
			expect(await capturePromptBaseUrl(session)).toBe(
				"http://localhost:8080/native-top-level",
			);

			session.dispose();
		},
	);

	it(
		"applies command-time registerProvider " + "overrides without reload",
		async () => {
			const session = await createSession([
				(gama) => {
					gama.registerCommand("use-proxy", {
						description: "Use proxy",
						handler: async () => {
							gama.registerProvider("anthropic", {
								baseUrl: "http://localhost:8080/command",
							});
						},
					});
				},
			]);

			await session.bindExtensions({});
			await session.prompt("/use-proxy");

			expect(session.model?.baseUrl).toBe("http://localhost:8080/command");
			expect(await capturePromptBaseUrl(session)).toBe(
				"http://localhost:8080/command",
			);

			session.dispose();
		},
	);

	it("registers native gama-ai providers at command time", async () => {
		const session = await createSession(
			[
				(gama) => {
					gama.registerCommand("use-native", {
						description: "Use native provider",
						handler: async () => {
							gama.registerProvider(
								nativeAnthropicProvider(
									"http://localhost:8080/native-command",
								),
							);
						},
					});
				},
			],
			{ seedModelsJson: false },
		);

		await session.bindExtensions({});
		await session.prompt("/use-native");

		expect(session.model?.baseUrl).toBe(
			"http://localhost:8080/native-command",
		);
		expect(await capturePromptBaseUrl(session)).toBe(
			"http://localhost:8080/native-command",
		);

		session.dispose();
	});
});
