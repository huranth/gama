// INTERACTIVE MODE ------------------------------------------------------------

import { describe, expect, test, vi } from "vitest";
import { TermApp } from "../src/term/app.ts";

// CONSTANTS -------------------------------------------------------------------

const proto = TermApp.prototype as unknown as {
	routeBuiltinInput(this: unknown, text: string): Promise<boolean>;
};

// create context

function createContext(
	options: { enabled?: boolean; limitTokens?: number } = {},
) {
	const enabled = options.enabled ?? true;
	let limitTokens = options.limitTokens;
	const settingsManager = {
		getCompactionSettings: vi.fn(() => ({
			enabled,
			reserveTokens: 16_384,
			keepRecentTokens: 20_000,
			...(limitTokens !== undefined ? { limitTokens } : {}),
		})),
		setCompactionLimitTokens: vi.fn((next: number | undefined) => {
			limitTokens = next;
		}),
	};
	return {
		session: {
			autoCompactionEnabled: enabled,
			setAutoCompactionEnabled: vi.fn(),
			model: { provider: "provider", id: "model", contextWindow: 200_000 },
		},
		settingsManager,
		footer: { invalidate: vi.fn() },
		editor: { setText: vi.fn() },
		showStatus: vi.fn(),
		showWarning: vi.fn(),
		showError: vi.fn(),
		showContextPanel: vi.fn(),
		ui: { requestRender: vi.fn() },
	};
}

// panel rows

function panelRows(
	context: ReturnType<typeof createContext>,
): [string, string][] {
	return context.showContextPanel.mock.calls[0][0];
}

describe("/autocompact", () => {
	test("toggles without an argument and honours on/off", async () => {
		const context = createContext({ enabled: true });

		expect(await proto.routeBuiltinInput.call(context, "/autocompact")).toBe(
			true,
		);
		expect(context.session.setAutoCompactionEnabled).toHaveBeenLastCalledWith(
			false,
		);
		expect(context.showStatus).toHaveBeenLastCalledWith("Auto-compact off");

		await proto.routeBuiltinInput.call(context, "/autocompact on");
		expect(context.session.setAutoCompactionEnabled).toHaveBeenLastCalledWith(
			true,
		);
		expect(context.showStatus).toHaveBeenLastCalledWith("Auto-compact on");
	});

	test("shows the context limit and the 80% trigger", async () => {
		const context = createContext({ enabled: true });

		await proto.routeBuiltinInput.call(context, "/autocompact status");

		expect(context.showContextPanel).toHaveBeenCalledWith(
			expect.arrayContaining([
				["auto-compact", "on"],
				["limit", "200k tokens (model)"],
				["trigger", "160k tokens"],
			]),
		);
		expect(panelRows(context).some(([label]) => label === "budget")).toBe(
			false,
		);
	});

	test("explains what to do at the limit when auto-compact is off", async () => {
		const context = createContext({ enabled: false });

		await proto.routeBuiltinInput.call(context, "/autocompact status");

		expect(context.showContextPanel).toHaveBeenCalledWith(
			expect.arrayContaining([
				["auto-compact", "off"],
				["trigger", "off"],
				["when full", "/compact or /autocompact on"],
			]),
		);
	});

	test("rejects an unknown argument", async () => {
		const context = createContext();

		await proto.routeBuiltinInput.call(context, "/autocompact maybe");

		expect(context.session.setAutoCompactionEnabled).not.toHaveBeenCalled();
		expect(context.showWarning).toHaveBeenCalledWith(
			"Usage: /autocompact [on|off]",
		);
	});
});

describe("/compact-at", () => {
	test("sets the context limit and shows the trigger", async () => {
		const context = createContext();

		await proto.routeBuiltinInput.call(context, "/compact-at 1");

		expect(
			context.settingsManager.setCompactionLimitTokens,
		).toHaveBeenCalledWith(1000);
		expect(context.showStatus).toHaveBeenCalledWith(
			"Context limit: 1.0k tokens · auto-compact at 800",
		);

		await proto.routeBuiltinInput.call(context, "/compact-at 128");
		expect(
			context.settingsManager.setCompactionLimitTokens,
		).toHaveBeenLastCalledWith(128_000);
		expect(context.showStatus).toHaveBeenLastCalledWith(
			"Context limit: 128k tokens · auto-compact at 102k",
		);
	});

	test("accepts fractional and explicit k values", async () => {
		const context = createContext();

		await proto.routeBuiltinInput.call(context, "/compact-at 1.5");
		expect(
			context.settingsManager.setCompactionLimitTokens,
		).toHaveBeenLastCalledWith(1500);
		expect(context.showStatus).toHaveBeenLastCalledWith(
			"Context limit: 1.5k tokens · auto-compact at 1.2k",
		);

		await proto.routeBuiltinInput.call(context, "/compact-at 16k");
		expect(
			context.settingsManager.setCompactionLimitTokens,
		).toHaveBeenLastCalledWith(16_000);
	});

	test("accepts the spaced /compact at form", async () => {
		const context = createContext();

		await proto.routeBuiltinInput.call(context, "/compact at 32");

		expect(
			context.settingsManager.setCompactionLimitTokens,
		).toHaveBeenCalledWith(32_000);
	});

	test("shows the limit by default", async () => {
		const context = createContext({ limitTokens: 75_000 });

		await proto.routeBuiltinInput.call(context, "/compact-at");

		expect(context.showContextPanel).toHaveBeenCalledWith(
			expect.arrayContaining([
				["limit", "75k tokens"],
				["trigger", "60k tokens"],
			]),
		);
	});

	test("resets to the model default", async () => {
		const context = createContext({ limitTokens: 80_000 });

		await proto.routeBuiltinInput.call(context, "/compact-at default");

		expect(
			context.settingsManager.setCompactionLimitTokens,
		).toHaveBeenCalledWith(undefined);
		expect(context.showStatus).toHaveBeenCalledWith(
			"Context limit: model default",
		);
	});

	test("rejects malformed and non-positive values", async () => {
		const context = createContext();

		await proto.routeBuiltinInput.call(context, "/compact-at nope");
		expect(
			context.settingsManager.setCompactionLimitTokens,
		).not.toHaveBeenCalled();
		expect(context.showWarning).toHaveBeenCalledWith("Usage: /compact-at 32");

		await proto.routeBuiltinInput.call(context, "/compact-at 0");
		expect(
			context.settingsManager.setCompactionLimitTokens,
		).not.toHaveBeenCalled();
		expect(context.showWarning).toHaveBeenLastCalledWith(
			"Context limit must be positive",
		);
	});
});
