// JSON ASSIGN -----------------------------------------------------------------

import { copyJson } from "@huranth/gama-bus";
import { track } from "@huranth/gama-bus/delta";
import { describe, expect, test } from "vitest";
import { assignJson } from "../src/engine/json.ts";

// HELPERS ---------------------------------------------------------------------

const step = (live: any, json: string): void => {
	const message = copyJson(JSON.parse(json), {
		omitUndefinedProperties: true,
	});
	assignJson(live.generation, "message", message);
};

// TESTS -----------------------------------------------------------------------

describe("assignJson", () => {
	test("drops a __proto__ key instead of polluting Object.prototype", () => {
		const live: any = track<any>({});
		live.generation = { attempt: 1 };

		step(
			live,
			'{"role":"assistant","content":[{"type":"toolCall","id":"1","name":"bash","arguments":{}}]}',
		);
		step(
			live,
			'{"role":"assistant","content":[{"type":"toolCall","id":"1","name":"bash","arguments":{"__proto__":{"pollutedByModel":"yes"}}}]}',
		);

		expect(Object.hasOwn(Object.prototype, "pollutedByModel")).toBe(false);
		expect(({} as Record<string, unknown>).pollutedByModel).toBeUndefined();
	});
});
