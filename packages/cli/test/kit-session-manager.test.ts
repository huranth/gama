// KIT SESSION -----------------------------------------------------------------

import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentSession } from "../src/core/kit.ts";
import { SessionStore } from "../src/core/sessions.ts";
import { testAnthropicModel } from "./model-run-test-utils.ts";

describe("createAgentSession session manager defaults", () => {
	let tempDir: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = join(
			tmpdir(),
			`gama-sdk-session-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		);
		cwd = join(tempDir, "project");
		agentDir = join(tempDir, "agent");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("uses agentDir for the default persisted session path", async () => {
		const model = testAnthropicModel;
		expect(model).toBeTruthy();

		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model: model!,
		});

		const expectedSessionDir = join(agentDir, "sessions");
		const sessionDir = session.sessionManager.getSessionDir();
		const sessionFile = session.sessionManager.getSessionFile();

		expect(sessionDir).toBe(expectedSessionDir);
		const separator = process.platform === "win32" ? "\\" : "/";
		expect(sessionFile?.startsWith(`${expectedSessionDir}${separator}`)).toBe(
			true,
		);

		session.dispose();
	});

	it("keeps an explicit sessionManager override", async () => {
		const model = testAnthropicModel;
		expect(model).toBeTruthy();

		const sessionManager = SessionStore.inMemory(cwd);
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model: model!,
			sessionManager,
		});

		expect(session.sessionManager).toBe(sessionManager);
		expect(session.sessionManager.isPersisted()).toBe(false);

		session.dispose();
	});

	it(
		"derives cwd from an explicit " + "sessionManager when cwd is omitted",
		async () => {
			const model = testAnthropicModel;
			expect(model).toBeTruthy();

			const sessionCwd = join(tempDir, "session-project");
			mkdirSync(sessionCwd, { recursive: true });
			const sessionManager = SessionStore.inMemory(sessionCwd);
			const { session } = await createAgentSession({
				agentDir,
				model: model!,
				sessionManager,
			});

			expect(session.sessionManager).toBe(sessionManager);
			expect(session.systemPrompt).toContain(
				`<cwd>\n${sessionCwd.replaceAll("\\", "/")}\n</cwd>`,
			);

			const bashTool = session.agent.state.tools.find(
				(tool) => tool.name === "bash",
			);
			expect(bashTool).toBeTruthy();
			const result = await bashTool!.execute("test", {
				command: process.platform === "win32" ? "pwd -W" : "pwd",
				timeout: 30,
			});
			const output = result.content
				.filter(
					(item): item is { type: "text"; text: string } =>
						item.type === "text",
				)
				.map((item) => item.text)
				.join("");

			expect(realpathSync(output.trim())).toBe(realpathSync(sessionCwd));

			session.dispose();
		},
	);

	it("exposes current session state to the built-in bash tool", async () => {
		const model = testAnthropicModel;
		expect(model).toBeTruthy();

		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model: model!,
			thinkingLevel: "high",
		});
		expect(session.sessionFile).toBeTruthy();
		expect(session.systemPrompt).toContain(
			"You can inspect GAMA_* environment variables for current model and " +
				"session details.",
		);

		const bashTool = session.agent.state.tools.find(
			(tool) => tool.name === "bash",
		);
		expect(bashTool).toBeTruthy();
		const result = await bashTool!.execute("test", {
			command:
				`printf '%s\\n' "$GAMA_SESSION_ID" "$GAMA_SESSION_FILE" ` +
				`"$GAMA_PROVIDER" "$GAMA_MODEL` +
				`" "$GAMA_REASONING_LEVEL"`,
			timeout: 30,
		});
		const output = result.content
			.filter(
				(item): item is { type: "text"; text: string } =>
					item.type === "text",
			)
			.map((item) => item.text)
			.join("");

		expect(output.trim().split("\n")).toEqual([
			session.sessionId,
			session.sessionFile,
			model!.provider,
			model!.id,
			session.thinkingLevel,
		]);

		session.dispose();
	});
});
