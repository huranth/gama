// INTERACTIVE MODE ------------------------------------------------------------

import { describe, expect, test, vi } from "vitest";
import { TermApp } from "../src/term/app.ts";

// settings manager

function createSettingsManager(
	warnings: { anthropicExtraUsage?: boolean } = {},
) {
	return {
		getWarnings: vi.fn().mockReturnValue(warnings),
	};
}

// model runtime

function createModelRuntime(
	credential: { type: "oauth" } | undefined,
	apiKey?: string,
) {
	return {
		checkAuth: vi.fn().mockResolvedValue(credential),
		getAuth: vi
			.fn()
			.mockResolvedValue(apiKey ? { auth: { apiKey } } : undefined),
	};
}

describe("TermApp.maybeWarnAboutAnthropicSubscriptionAuth", () => {
	test("warns once when Anthropic subscription auth is detected", async () => {
		const modelRuntime = createModelRuntime(undefined, "sk-ant-oat01-test");
		const fakeThis: any = {
			anthropicSubscriptionWarningShown: false,
			settingsManager: createSettingsManager(),
			session: { modelRuntime },
			showWarning: vi.fn(),
		};

		await (
			TermApp as any
		).prototype.maybeWarnAboutAnthropicSubscriptionAuth.call(fakeThis, {
			provider: "anthropic",
		});
		await (
			TermApp as any
		).prototype.maybeWarnAboutAnthropicSubscriptionAuth.call(fakeThis, {
			provider: "anthropic",
		});

		expect(fakeThis.showWarning).toHaveBeenCalledTimes(1);
		expect(modelRuntime.getAuth).toHaveBeenCalledTimes(1);
	});

	test("does not warn for non-Anthropic models", async () => {
		const modelRuntime = createModelRuntime(undefined);
		const fakeThis: any = {
			anthropicSubscriptionWarningShown: false,
			settingsManager: createSettingsManager(),
			session: { modelRuntime },
			showWarning: vi.fn(),
		};

		await (
			TermApp as any
		).prototype.maybeWarnAboutAnthropicSubscriptionAuth.call(fakeThis, {
			provider: "openai",
		});

		expect(fakeThis.showWarning).not.toHaveBeenCalled();
		expect(modelRuntime.getAuth).not.toHaveBeenCalled();
	});

	test(
		"does not warn when Anthropic " + "extra usage warning is disabled",
		async () => {
			const modelRuntime = createModelRuntime(undefined);
			const fakeThis: any = {
				anthropicSubscriptionWarningShown: false,
				settingsManager: createSettingsManager({
					anthropicExtraUsage: false,
				}),
				session: { modelRuntime },
				showWarning: vi.fn(),
			};

			await (
				TermApp as any
			).prototype.maybeWarnAboutAnthropicSubscriptionAuth.call(fakeThis, {
				provider: "anthropic",
			});

			expect(fakeThis.showWarning).not.toHaveBeenCalled();
			expect(modelRuntime.checkAuth).not.toHaveBeenCalled();
			expect(modelRuntime.getAuth).not.toHaveBeenCalled();
		},
	);
});
