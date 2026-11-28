// 3592 NO ---------------------------------------------------------------------

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@huranth/gama-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentSession } from "../../../src/core/kit.ts";
import { DefaultResourceLoader } from "../../../src/core/resource-loader.ts";
import {
	createAgentSessionFromServices,
	createAgentSessionServices,
} from "../../../src/core/session/services.ts";
import { SessionStore } from "../../../src/core/sessions.ts";
import { SettingsStore } from "../../../src/core/settings.ts";

describe(
	"regression #3592: no-builtin-tools " + "keeps extension tools enabled",
	() => {
		let tempDir: string;
		let agentDir: string;

		beforeEach(() => {
			tempDir = join(
				tmpdir(),
				`gama-no-builtin-tools-${Date.now()}-${Math.random().toString(36).slice(2)}`,
			);
			agentDir = join(tempDir, "agent");
			mkdirSync(agentDir, { recursive: true });
		});

		afterEach(() => {
			if (tempDir && existsSync(tempDir)) {
				rmSync(tempDir, { recursive: true, force: true });
			}
		});

		async function createSession(options?: {
			noTools?: "all" | "builtin";
			tools?: string[];
		}) {
			const settingsManager = SettingsStore.create(tempDir, agentDir);
			const sessionManager = SessionStore.inMemory(tempDir);
			const resourceLoader = new DefaultResourceLoader({
				cwd: tempDir,
				agentDir,
				settingsManager,
				extensionFactories: [
					(gama) => {
						gama.on("session_start", () => {
							gama.registerTool({
								name: "dynamic_tool",
								label: "Dynamic Tool",
								description: "Tool registered from session_start",
								promptSnippet: "Run dynamic test behavior",
								parameters: Type.Object({}),
								execute: async () => ({
									content: [{ type: "text", text: "ok" }],
									details: {},
								}),
							});
						});
					},
				],
			});
			await resourceLoader.reload();

			const { session } = await createAgentSession({
				cwd: tempDir,
				agentDir,
				model: getModel("anthropic", "claude-sonnet-4-5")!,
				settingsManager,
				sessionManager,
				resourceLoader,
				noTools: options?.noTools,
				tools: options?.tools,
			});
			await session.bindExtensions({});
			return session;
		}

		it(
			"keeps extension tools active when " +
				"built-in defaults are disabled",
			async () => {
				const session = await createSession({ noTools: "builtin" });

				expect(
					session
						.getAllTools()
						.map((tool) => tool.name)
						.sort(),
				).toEqual([
					"bash",
					"dynamic_tool",
					"edit",
					"fetch",
					"find",
					"grep",
					"ls",
					"outline",
					"powershell",
					"read",
					"write",
				]);
				expect(session.getActiveToolNames()).toEqual(["dynamic_tool"]);
				expect(session.systemPrompt).toContain(
					"- dynamic_tool: Run dynamic test behavior",
				);
				expect(session.systemPrompt).not.toContain("- read:");
				expect(session.systemPrompt).not.toContain("- bash:");
				session.dispose();
			},
		);

		it("still disables all tools when noTools is all", async () => {
			const session = await createSession({ noTools: "all" });

			expect(session.getAllTools()).toEqual([]);
			expect(session.getActiveToolNames()).toEqual([]);
			expect(session.systemPrompt).toContain("<tools>\n(none)\n");
			session.dispose();
		});

		it("propagates noTools through service-based session creation", async () => {
			const settingsManager = SettingsStore.create(tempDir, agentDir);
			const sessionManager = SessionStore.inMemory(tempDir);
			const services = await createAgentSessionServices({
				cwd: tempDir,
				agentDir,
				settingsManager,
			});

			const { session } = await createAgentSessionFromServices({
				services,
				sessionManager,
				model: getModel("anthropic", "claude-sonnet-4-5")!,
				noTools: "builtin",
			});

			expect(session.getActiveToolNames()).toEqual([]);
			expect(session.systemPrompt).toContain("<tools>\n(none)\n");
			expect(session.systemPrompt).not.toContain("- read:");
			session.dispose();
		});
	},
);
