// PROVIDER EDIT ---------------------------------------------------------------

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { CUSTOM_PROVIDER_API } from "../src/core/custom-provider.ts";
import { TermApp } from "../src/term/app.ts";
import { runProviderCommand } from "../src/term/handlers/provider.ts";
import { initTheme } from "../src/term/theme/theme.ts";

// TYPES -----------------------------------------------------------------------

type SaveEndpoint = (
	this: unknown,
	providerId: string,
	input: { baseUrl: string; apiKey: string },
) => Promise<void>;

// CONSTANTS -------------------------------------------------------------------

const saveProviderEndpoint = (
	TermApp as unknown as { prototype: { saveProviderEndpoint: SaveEndpoint } }
).prototype.saveProviderEndpoint;

const cleanupDirs: string[] = [];
const previousAgentDir = process.env[ENV_AGENT_DIR];

// agent dir

function createAgentDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "gama-provider-edit-"));
	cleanupDirs.push(dir);
	process.env[ENV_AGENT_DIR] = dir;
	return dir;
}

// models json

function writeModelsJson(dir: string): void {
	writeFileSync(
		join(dir, "models.json"),
		JSON.stringify({
			providers: {
				tokenharbor: {
					name: "tokenharbor",
					baseUrl: "https://tokenharbor.ai/v1",
					api: CUSTOM_PROVIDER_API,
					models: [
						{
							id: "deepseek-v4",
							name: "DeepSeek V4",
							input: ["text"],
							reasoning: false,
						},
					],
					modelOverrides: { "deepseek-v4": { contextWindow: 200_000 } },
				},
				localhost: {
					name: "localhost",
					baseUrl: "http://localhost:9000/v1",
					api: CUSTOM_PROVIDER_API,
					models: [],
				},
			},
		}),
	);
	writeFileSync(
		join(dir, "auth.json"),
		JSON.stringify({ tokenharbor: { type: "api_key", key: "sk-old" } }),
	);
}

// create this

function createThis(
	refresh = vi.fn(async () => ({ aborted: false, errors: new Map() })),
) {
	return {
		session: { modelRuntime: { refresh } },
		showError: vi.fn(),
		showStatus: vi.fn(),
		showWarning: vi.fn(),
		showEditProviderDialog: vi.fn(),
		updateAvailableProviderCount: vi.fn(),
		refreshModelIndicators: vi.fn(),
		footer: { invalidate: vi.fn() },
		showSelector: vi.fn(),
		_refresh: refresh,
	};
}

// read json

function readJson(dir: string, file: string): any {
	return JSON.parse(readFileSync(join(dir, file), "utf-8"));
}

describe("editing a configured provider", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	afterEach(() => {
		for (const dir of cleanupDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
		if (previousAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
		else process.env[ENV_AGENT_DIR] = previousAgentDir;
	});

	it(
		"repoints the provider and replaces " +
			"the key without touching its models",
		async () => {
			const dir = createAgentDir();
			writeModelsJson(dir);
			const fakeThis = createThis();

			await saveProviderEndpoint.call(fakeThis, "tokenharbor", {
				baseUrl: "https://proxy.example.com/v1/",
				apiKey: "sk-new",
			});

			const models = readJson(dir, "models.json");
			expect(models.providers.tokenharbor.baseUrl).toBe(
				"https://proxy.example.com/v1",
			);
			expect(models.providers.tokenharbor.models).toHaveLength(1);
			expect(
				models.providers.tokenharbor.modelOverrides["deepseek-v4"]
					.contextWindow,
			).toBe(200_000);
			expect(models.providers.localhost.baseUrl).toBe(
				"http://localhost:9000/v1",
			);
			expect(readJson(dir, "auth.json").tokenharbor.key).toBe("sk-new");

			expect(fakeThis._refresh).toHaveBeenCalledWith({
				allowNetwork: false,
				providers: ["tokenharbor"],
			});
			expect(fakeThis.showError).not.toHaveBeenCalled();
			expect(fakeThis.footer.invalidate).toHaveBeenCalled();
		},
	);

	it("keeps the stored key when the key field is left blank", async () => {
		const dir = createAgentDir();
		writeModelsJson(dir);
		const fakeThis = createThis();

		await saveProviderEndpoint.call(fakeThis, "tokenharbor", {
			baseUrl: "https://proxy.example.com/v1",
			apiKey: "",
		});

		expect(readJson(dir, "auth.json").tokenharbor.key).toBe("sk-old");
		expect(readJson(dir, "models.json").providers.tokenharbor.baseUrl).toBe(
			"https://proxy.example.com/v1",
		);
	});

	it(
		"refuses an empty base URL and " +
			"reopens the dialog instead of writing",
		async () => {
			const dir = createAgentDir();
			writeModelsJson(dir);
			const fakeThis = createThis();

			await saveProviderEndpoint.call(fakeThis, "tokenharbor", {
				baseUrl: "   ",
				apiKey: "sk-new",
			});

			expect(fakeThis.showError).toHaveBeenCalled();
			expect(fakeThis.showEditProviderDialog).toHaveBeenCalledWith(
				"tokenharbor",
			);
			expect(
				readJson(dir, "models.json").providers.tokenharbor.baseUrl,
			).toBe("https://tokenharbor.ai/v1");
			expect(readJson(dir, "auth.json").tokenharbor.key).toBe("sk-old");
		},
	);
});

describe("listing providers to edit", () => {
	it("offers only configured providers, sorted, with their base URLs", () => {
		const showProviderSelector = vi.fn();
		const fakeThis = {
			session: {
				modelRuntime: {
					getProviders: () => [
						{ id: "tokenharbor", baseUrl: "https://tokenharbor.ai/v1" },
						{
							id: "unconfigured",
							baseUrl: "https://nope.example.com/v1",
						},
						{ id: "localhost", baseUrl: "http://localhost:9000/v1" },
					],
					getProviderAuthStatus: (id: string) =>
						id === "unconfigured"
							? { configured: false }
							: { configured: true, source: "stored" },
				},
			},
			showProviderSelector,
		};

		runProviderCommand(fakeThis as any, undefined);

		expect(showProviderSelector).toHaveBeenCalledWith([
			{
				id: "localhost",
				baseUrl: "http://localhost:9000/v1",
				authLabel: "stored",
			},
			{
				id: "tokenharbor",
				baseUrl: "https://tokenharbor.ai/v1",
				authLabel: "stored",
			},
		]);
	});
});
