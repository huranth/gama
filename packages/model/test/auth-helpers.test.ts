// AUTH HELPERS ----------------------------------------------------------------

import { describe, expect, it, vi } from "vitest";
import { envApiKeyAuth } from "../src/auth/helpers.ts";
import type {
	ApiKeyCredential,
	AuthContext,
	ProviderAuthInteraction,
} from "../src/auth/types.ts";

// context

function context(values: Record<string, string | undefined> = {}): AuthContext {
	return {
		env: vi.fn(async (name: string) => values[name]),
		fileExists: vi.fn(async () => false),
	};
}

// interaction

function interaction(
	signal: AbortSignal,
	prompt: (prompt: {
		type: "secret";
		message: string;
	}) => Promise<string> = async () => "entered-key",
): ProviderAuthInteraction {
	return { signal, prompt: vi.fn(prompt), notify: vi.fn() };
}

describe("envApiKeyAuth", () => {
	it("prompts for a secret and returns the entered key", async () => {
		const auth = envApiKeyAuth("Test Key", ["TEST_API_KEY"]);
		const prompt = vi.fn(async () => "entered-key");
		const signal = new AbortController().signal;

		await expect(auth.login?.(interaction(signal, prompt))).resolves.toEqual({
			type: "api_key",
			key: "entered-key",
		});
		expect(prompt).toHaveBeenCalledWith({
			type: "secret",
			message: "Enter Test Key",
		});
	});

	it("rejects before prompting when the interaction is already aborted", async () => {
		const auth = envApiKeyAuth("Test Key", ["TEST_API_KEY"]);
		const reason = new Error("cancelled");
		const prompt = vi.fn(async () => "entered-key");

		await expect(
			auth.login?.(interaction(AbortSignal.abort(reason), prompt)),
		).rejects.toBe(reason);
		expect(prompt).not.toHaveBeenCalled();
	});

	it("rejects if the interaction is aborted while prompting", async () => {
		const auth = envApiKeyAuth("Test Key", ["TEST_API_KEY"]);
		const controller = new AbortController();
		const reason = new Error("cancelled during prompt");

		await expect(
			auth.login?.(
				interaction(controller.signal, async () => {
					controller.abort(reason);
					return "late-key";
				}),
			),
		).rejects.toBe(reason);
	});

	it("returns a stored credential without reading environment variables", async () => {
		const auth = envApiKeyAuth("Test Key", ["FIRST_KEY", "SECOND_KEY"]);
		const ctx = context({ FIRST_KEY: "env-key" });
		const credential: ApiKeyCredential = {
			type: "api_key",
			key: "stored-key",
			env: { FIRST_KEY: "credential-env" },
		};

		await expect(
			auth.resolve({
				ctx,
				credential,
				signal: new AbortController().signal,
			}),
		).resolves.toEqual({
			auth: { apiKey: "stored-key" },
			env: { FIRST_KEY: "credential-env" },
			source: "stored credential",
		});
		expect(ctx.env).not.toHaveBeenCalled();
	});

	it("falls back to the first configured non-empty environment variable", async () => {
		const auth = envApiKeyAuth("Test Key", ["FIRST_KEY", "SECOND_KEY"]);
		const ctx = context({ FIRST_KEY: "", SECOND_KEY: "second-key" });

		await expect(
			auth.resolve({ ctx, signal: new AbortController().signal }),
		).resolves.toEqual({
			auth: { apiKey: "second-key" },
			source: "SECOND_KEY",
		});
		expect(ctx.env).toHaveBeenNthCalledWith(1, "FIRST_KEY");
		expect(ctx.env).toHaveBeenNthCalledWith(2, "SECOND_KEY");
	});

	it("returns undefined when no credential or environment key exists", async () => {
		const auth = envApiKeyAuth("Test Key", ["FIRST_KEY"]);

		await expect(
			auth.resolve({ ctx: context(), signal: new AbortController().signal }),
		).resolves.toBeUndefined();
	});

	it("rejects if the signal aborts during environment lookup", async () => {
		const auth = envApiKeyAuth("Test Key", ["FIRST_KEY"]);
		const controller = new AbortController();
		const reason = new Error("cancelled during lookup");
		const ctx: AuthContext = {
			env: vi.fn(async () => {
				controller.abort(reason);
				return "late-key";
			}),
			fileExists: vi.fn(async () => false),
		};

		await expect(
			auth.resolve({ ctx, signal: controller.signal }),
		).rejects.toBe(reason);
	});
});
