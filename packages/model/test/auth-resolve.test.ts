// AUTH RESOLVE ----------------------------------------------------------------

import { describe, expect, it, vi } from "vitest";
import { resolveProviderAuth } from "../src/auth/resolve.ts";
import type {
	ApiKeyAuth,
	ApiKeyCredential,
	AuthContext,
	Credential,
	CredentialInfo,
	CredentialStore,
	ProviderAuth,
} from "../src/auth/types.ts";
import { ModelsError } from "../src/utils/models-error.ts";

// context

function context(values: Record<string, string | undefined> = {}): AuthContext {
	return {
		env: vi.fn(async (name: string) => values[name]),
		fileExists: vi.fn(async () => false),
	};
}

// credential store

function credentialStore(
	credential?: Credential,
	options: { readError?: Error } = {},
): CredentialStore {
	return {
		read: vi.fn(async () => {
			if (options.readError) throw options.readError;
			return credential;
		}),
		list: vi.fn(async (): Promise<readonly CredentialInfo[]> => []),
		modify: vi.fn(async () => credential),
		delete: vi.fn(async () => {}),
	};
}

// api key

function apiKey(
	resolve: ApiKeyAuth["resolve"] = async () => ({
		auth: { apiKey: "resolved" },
	}),
): ApiKeyAuth {
	return { name: "Test Key", resolve: vi.fn(resolve) };
}

// provider

function provider(auth: ProviderAuth = { apiKey: apiKey() }): {
	id: string;
	auth: ProviderAuth;
} {
	return { id: "test-provider", auth };
}

describe("resolveProviderAuth", () => {
	it("returns undefined when the provider has no API-key auth", async () => {
		const store = credentialStore();
		const ctx = context();

		await expect(
			resolveProviderAuth(provider({}), store, ctx),
		).resolves.toBeUndefined();
		expect(store.read).not.toHaveBeenCalled();
	});

	it("uses an explicit override without reading the credential store", async () => {
		const resolve = vi.fn<ApiKeyAuth["resolve"]>(async () => ({
			auth: { apiKey: "resolved" },
		}));
		const store = credentialStore();
		const ctx = context({ INNER: "base" });
		const signal = new AbortController().signal;
		const env = { INNER: "override" };

		await expect(
			resolveProviderAuth(
				provider({ apiKey: apiKey(resolve) }),
				store,
				ctx,
				{
					apiKey: "override-key",
					env,
					signal,
				},
			),
		).resolves.toEqual({ auth: { apiKey: "resolved" } });
		expect(store.read).not.toHaveBeenCalled();
		expect(resolve).toHaveBeenCalledWith({
			ctx: expect.objectContaining({ env: expect.any(Function) }),
			credential: { type: "api_key", key: "override-key", env },
			signal,
		});
	});

	it("merges request environment values over the stored credential", async () => {
		const resolve = vi.fn<ApiKeyAuth["resolve"]>(async () => ({
			auth: { apiKey: "resolved" },
		}));
		const stored: ApiKeyCredential = {
			type: "api_key",
			key: "stored-key",
			env: { INNER: "stored", STORED_ONLY: "yes" },
		};
		const ctx = context({ BASE_ONLY: "base" });

		await resolveProviderAuth(
			provider({ apiKey: apiKey(resolve) }),
			credentialStore(stored),
			ctx,
			{ env: { INNER: "override" } },
		);

		const input = resolve.mock.calls[0]?.[0] as {
			ctx: AuthContext;
			credential: ApiKeyCredential;
		};
		await expect(input.ctx.env("INNER")).resolves.toBe("override");
		await expect(input.ctx.env("BASE_ONLY")).resolves.toBe("base");
		expect(input.credential).toEqual({
			...stored,
			env: { INNER: "override", STORED_ONLY: "yes" },
		});
	});

	it("resolves with undefined credential when the store is empty", async () => {
		const resolve = vi.fn(async () => undefined);

		await expect(
			resolveProviderAuth(
				provider({ apiKey: apiKey(resolve) }),
				credentialStore(),
				context(),
			),
		).resolves.toBeUndefined();
		expect(resolve).toHaveBeenCalledWith({
			ctx: expect.any(Object),
			credential: undefined,
			signal: expect.any(AbortSignal),
		});
	});

	it("wraps credential-store read failures as auth errors", async () => {
		const failure = new Error("credential disk failed");

		await expect(
			resolveProviderAuth(
				provider(),
				credentialStore(undefined, { readError: failure }),
				context(),
			),
		).rejects.toMatchObject({ name: "ModelsError", code: "auth" });

		const error = await resolveProviderAuth(
			provider(),
			credentialStore(undefined, { readError: failure }),
			context(),
		).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ModelsError);
		expect((error as Error).message).toContain(
			"Credential store read failed",
		);
		expect((error as Error).message).toContain("credential disk failed");
	});

	it("wraps provider resolution failures as auth errors", async () => {
		const failure = new Error("key rejected");
		const resolve = vi.fn(async () => {
			throw failure;
		});

		await expect(
			resolveProviderAuth(
				provider({ apiKey: apiKey(resolve) }),
				credentialStore(),
				context(),
			),
		).rejects.toMatchObject({ code: "auth" });

		const error = await resolveProviderAuth(
			provider({ apiKey: apiKey(resolve) }),
			credentialStore(),
			context(),
		).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ModelsError);
		expect((error as Error).message).toContain(
			"API key auth failed for provider test-provider",
		);
		expect((error as Error).message).toContain("key rejected");
	});

	it("rejects promptly when the signal is already aborted", async () => {
		const reason = new Error("cancelled");
		const store = credentialStore();

		await expect(
			resolveProviderAuth(provider(), store, context(), {
				signal: AbortSignal.abort(reason),
			}),
		).rejects.toBe(reason);
		expect(store.read).not.toHaveBeenCalled();
	});
});
