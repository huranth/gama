// UPDATE INSTALL --------------------------------------------------------------

import { Container } from "@huranth/gama-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../src/config.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/config.ts")>();
	return {
		...actual,
		getSelfUpdateCommand: () => ({
			command: "npm",
			args: ["install", "-g", "@huranth/gama-harness@9.9.9"],
			display: "npm install -g @huranth/gama-harness@9.9.9",
		}),
	};
});

vi.mock("cross-spawn", () => ({
	spawn: vi.fn(() => {
		const { EventEmitter } = require("node:events");
		const child = new EventEmitter() as any;
		child.stdout = new EventEmitter();
		child.stderr = new EventEmitter();
		setImmediate(() => {
			child.stdout.emit("data", "added 1 package\n");
			child.emit("close", 0);
		});
		return child;
	}),
}));

import { installRelease } from "../src/term/handlers/update.ts";
import { getMarkdownTheme, initTheme } from "../src/term/theme/theme.ts";
import { renderContainer } from "./test-helpers.ts";

// render

describe("update install", () => {
	beforeAll(() => initTheme("dark"));

	it("streams the install output into the chat", async () => {
		const chatContainer = new Container();
		const context = {
			availableRelease: { version: "9.9.9" },
			updateInProgress: false,
			updateNoticeVersion: undefined,
			updateNoticeCard: undefined,
			chatContainer,
			ui: { requestRender: vi.fn() },
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
			showWarning: vi.fn(),
		};

		await installRelease(context as any, {
			version: "9.9.9",
		});

		const text = renderContainer(chatContainer);

		expect(text).toContain("Updating gama");
		expect(text).toContain("-> 9.9.9");
		expect(text).toContain("npm install -g @huranth/gama-harness@9.9.9");
		expect(text).toContain("added 1 package");
		expect(context.availableRelease).toBeUndefined();
		expect(context.updateNoticeVersion).toBe("9.9.9");
		expect(context.updateInProgress).toBe(false);
	});

	it("strips 8-bit control sequences from install output", async () => {
		const { spawn } = await import("cross-spawn");
		vi.mocked(spawn).mockImplementationOnce(() => {
			const { EventEmitter } = require("node:events");
			const child = new EventEmitter() as any;
			child.stdout = new EventEmitter();
			child.stderr = new EventEmitter();
			setImmediate(() => {
				child.stdout.emit(
					"data",
					"added \u009d52;c;cHduZWQ=\u009c package\n",
				);
				child.emit("close", 0);
			});
			return child;
		});

		const chatContainer = new Container();
		const context = {
			availableRelease: { version: "9.9.9" },
			updateInProgress: false,
			updateNoticeVersion: undefined,
			updateNoticeCard: undefined,
			chatContainer,
			ui: { requestRender: vi.fn() },
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
			showWarning: vi.fn(),
		};

		await installRelease(context as any, { version: "9.9.9" });

		const text = renderContainer(chatContainer);

		expect(text).not.toMatch(/[\u007f-\u009f]/);
		expect(text).toContain("added  package");
	});

	it("shows a final line without a trailing newline", async () => {
		const { spawn } = await import("cross-spawn");
		vi.mocked(spawn).mockImplementationOnce(() => {
			const { EventEmitter } = require("node:events");
			const child = new EventEmitter() as any;
			child.stdout = new EventEmitter();
			child.stderr = new EventEmitter();
			setImmediate(() => {
				child.stdout.emit("data", "done");
				child.emit("close", 0);
			});
			return child;
		});

		const chatContainer = new Container();
		const context = {
			availableRelease: { version: "9.9.9" },
			updateInProgress: false,
			updateNoticeVersion: undefined,
			updateNoticeCard: undefined,
			chatContainer,
			ui: { requestRender: vi.fn() },
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
			showWarning: vi.fn(),
		};

		await installRelease(context as any, { version: "9.9.9" });

		expect(renderContainer(chatContainer)).toContain("done");
	});

	it("reports a failed install and keeps the update available", async () => {
		const { spawn } = await import("cross-spawn");
		vi.mocked(spawn).mockImplementationOnce(() => {
			const { EventEmitter } = require("node:events");
			const child = new EventEmitter() as any;
			child.stdout = new EventEmitter();
			child.stderr = new EventEmitter();
			setImmediate(() => child.emit("close", 2));
			return child;
		});

		const chatContainer = new Container();
		const context = {
			availableRelease: { version: "9.9.9" },
			updateInProgress: false,
			updateNoticeVersion: undefined,
			updateNoticeCard: undefined,
			chatContainer,
			ui: { requestRender: vi.fn() },
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
			showWarning: vi.fn(),
		};

		const ok = await installRelease(context as any, {
			version: "9.9.9",
		});

		expect(ok).toBe(false);
		expect(renderContainer(chatContainer)).toContain("Update failed: 2");
		expect(context.updateInProgress).toBe(false);
		expect(context.availableRelease).toEqual({ version: "9.9.9" });
		expect(context.updateNoticeVersion).toBeUndefined();
	});

	it("ignores a second install while one is running", async () => {
		const { spawn } = await import("cross-spawn");
		const calls = vi.mocked(spawn).mock.calls.length;
		const chatContainer = new Container();
		const context = {
			availableRelease: { version: "9.9.9" },
			updateInProgress: true,
			updateNoticeVersion: undefined,
			updateNoticeCard: undefined,
			chatContainer,
			ui: { requestRender: vi.fn() },
		};

		const ok = await installRelease(context as any, {
			version: "9.9.9",
		});

		expect(ok).toBe(false);
		expect(vi.mocked(spawn).mock.calls.length).toBe(calls);
		expect(chatContainer.children).toHaveLength(0);
	});
});
