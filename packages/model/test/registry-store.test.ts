// REGISTRY STORE --------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { InMemoryModelsStore } from "../src/registry-store.ts";
import type { AnyModel } from "../src/types.ts";

// model

function model(id: string): AnyModel {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider: "test-provider",
		baseUrl: "http://127.0.0.1:9",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 4_096,
	} as AnyModel;
}

describe("InMemoryModelsStore", () => {
	it("stores isolated entry copies and returns isolated reads", async () => {
		const store = new InMemoryModelsStore();
		const entry = {
			models: [model("one")],
			lastModified: 10,
			checkedAt: 20,
			etag: "abc",
		};

		await store.write("provider", entry);
		entry.models.push(model("two"));
		entry.etag = "mutated";

		const first = await store.read("provider");
		expect(first).toEqual({
			models: [model("one")],
			lastModified: 10,
			checkedAt: 20,
			etag: "abc",
		});
		expect(first).not.toBe(entry);
		expect(first?.models).not.toBe(entry.models);

		if (first) (first.models as AnyModel[]).push(model("three"));
		const second = await store.read("provider");
		expect(second?.models.map((item) => item.id)).toEqual(["one"]);
	});

	it("returns undefined for an absent provider and deletes entries", async () => {
		const store = new InMemoryModelsStore();

		await expect(store.read("missing")).resolves.toBeUndefined();
		await store.write("provider", { models: [model("one")] });
		await expect(store.read("provider")).resolves.toMatchObject({
			models: [expect.objectContaining({ id: "one" })],
		});

		await store.delete("provider");
		await expect(store.read("provider")).resolves.toBeUndefined();
	});

	it("honors an aborted signal for read, write, and delete", async () => {
		const store = new InMemoryModelsStore();
		const reason = new Error("cancelled");
		const options = { signal: AbortSignal.abort(reason) };

		await expect(store.read("provider", options)).rejects.toBe(reason);
		await expect(
			store.write("provider", { models: [] }, options),
		).rejects.toBe(reason);
		await expect(store.delete("provider", options)).rejects.toBe(reason);
	});
});
