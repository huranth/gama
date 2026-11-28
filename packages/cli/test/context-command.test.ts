// CONTEXT COMMAND -------------------------------------------------------------

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TermApp } from "../src/term/app.ts";

// MOCKS -----------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
	showContextPanel: vi.fn(),
	saveModelOverride: vi.fn(),
}));

vi.mock("../src/term/commands.ts", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../src/term/commands.ts")>();
	return { ...actual, showContextPanel: mocks.showContextPanel };
});

vi.mock("../src/config.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/config.ts")>();
	return { ...actual, getModelsPath: () => "/models.json" };
});

vi.mock("../src/core/custom-provider.ts", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../src/core/custom-provider.ts")>();
	return { ...actual, saveModelOverride: mocks.saveModelOverride };
});

import { runContextCommand } from "../src/term/handlers/context.ts";

// model

function model(overrides: Record<string, unknown> = {}) {
	return {
		provider: "test",
		id: "model",
		contextWindow: 0,
		maxTokens: 0,
		...overrides,
	};
}

// app

function makeApp(sessionModel: unknown, snapshot: unknown[] = []) {
	const session = {
		model: sessionModel,
		modelRuntime: {
			refresh: vi.fn(async () => {}),
			getAvailableSnapshot: vi.fn(() => snapshot),
		},
		setModel: vi.fn(async () => {}),
	};
	const app = {
		session,
		footer: { invalidate: vi.fn() },
		showWarning: vi.fn(),
		showError: vi.fn(),
	} as unknown as TermApp;

	return { app, session };
}

// panel rows

function panelRows(): [string, string][] {
	return (mocks.showContextPanel.mock.calls.at(-1)?.[1] ?? []) as [
		string,
		string,
	][];
}

// row

function row(label: string): string | undefined {
	return panelRows().find(([name]) => name === label)?.[1];
}

describe("runContextCommand", () => {
	beforeEach(() => {
		mocks.showContextPanel.mockReset();
		mocks.saveModelOverride.mockReset();
		mocks.saveModelOverride.mockResolvedValue(undefined);
	});

	it("warns when no model is selected", async () => {
		const { app } = makeApp(undefined);

		await runContextCommand(app);

		expect(app.showWarning).toHaveBeenCalledWith("No model selected");
		expect(mocks.showContextPanel).not.toHaveBeenCalled();
	});

	it("shows the current window when no argument is given", async () => {
		const { app } = makeApp(model());

		await runContextCommand(app);

		expect(row("model")).toBe("test/model");
		expect(row("context window")).toBe("unknown");
		expect(row("max output")).toBe("unknown");
		expect(row("stored in")).toBe("/models.json");
	});

	it("shows token counts when configured", async () => {
		const { app } = makeApp(
			model({ contextWindow: 128000, maxTokens: 4096 }),
		);

		await runContextCommand(app);

		expect(row("context window")).not.toBe("unknown");
		expect(row("context window")).toContain("tokens");
		expect(row("max output")).not.toBe("unknown");
	});

	it("saves a parsed override and refreshes the model", async () => {
		const updated = model({ contextWindow: 1_000_000 });
		const { app, session } = makeApp(model(), [updated]);

		await runContextCommand(app, "1m");

		expect(mocks.saveModelOverride).toHaveBeenCalledWith(
			"/models.json",
			"test",
			"model",
			{
				contextWindow: 1_000_000,
			},
		);
		expect(session.modelRuntime.refresh).toHaveBeenCalledWith({
			allowNetwork: false,
		});
		expect(session.setModel).toHaveBeenCalledWith(updated, {
			persist: false,
		});
		expect(app.footer.invalidate).toHaveBeenCalledOnce();
		expect(row("context window")).not.toBe("unknown");
	});

	it("accepts shorthand units", async () => {
		const { app } = makeApp(model(), [model({ contextWindow: 128_000 })]);

		await runContextCommand(app, "128k");

		expect(mocks.saveModelOverride).toHaveBeenCalledWith(
			"/models.json",
			"test",
			"model",
			{
				contextWindow: 128_000,
			},
		);
	});

	it("rejects invalid input", async () => {
		const { app } = makeApp(model());

		await runContextCommand(app, "many");

		expect(app.showWarning).toHaveBeenCalledWith(
			'Invalid context window "many". Use a token count like 200000 or 1m',
		);
		expect(mocks.saveModelOverride).not.toHaveBeenCalled();
		expect(mocks.showContextPanel).not.toHaveBeenCalled();
	});

	it("reports save failures", async () => {
		const { app, session } = makeApp(model());
		mocks.saveModelOverride.mockRejectedValueOnce(new Error("no disk"));

		await runContextCommand(app, "200000");

		expect(app.showError).toHaveBeenCalledWith("no disk");
		expect(session.modelRuntime.refresh).not.toHaveBeenCalled();
		expect(app.footer.invalidate).not.toHaveBeenCalled();
	});

	it("still reports the window when the refreshed snapshot lacks the model", async () => {
		const { app, session } = makeApp(model(), []);

		await runContextCommand(app, "200000");

		expect(session.setModel).not.toHaveBeenCalled();
		expect(app.footer.invalidate).toHaveBeenCalledOnce();
		expect(row("context window")).not.toBe("unknown");
	});
});
