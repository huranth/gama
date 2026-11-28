// BUILTIN SLASH ---------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { TERM_SLASH_COMMANDS } from "../src/term/app.ts";

describe("builtin slash commands", () => {
	it(
		"registers /history for browsing " +
			"past sessions in the current folder",
		() => {
			const history = BUILTIN_SLASH_COMMANDS.find(
				(command) => command.name === "history",
			);
			expect(history).toEqual({
				name: "history",
				description: "Resume sessions from this folder",
			});
		},
	);

	it("registers /s and /q for choosing prompt delivery", () => {
		const steering = BUILTIN_SLASH_COMMANDS.find(
			(command) => command.name === "s",
		);
		const queue = BUILTIN_SLASH_COMMANDS.find(
			(command) => command.name === "q",
		);

		expect(steering?.description).toBeTruthy();
		expect(queue?.description).toBeTruthy();
	});

	it("registers auto-compaction controls", () => {
		const toggle = BUILTIN_SLASH_COMMANDS.find(
			(command) => command.name === "autocompact",
		);
		const threshold = BUILTIN_SLASH_COMMANDS.find(
			(command) => command.name === "compact-at",
		);

		expect(toggle?.description).toBeTruthy();
		expect(threshold?.description).toBeTruthy();
	});

	it("keeps command names unique", () => {
		const names = BUILTIN_SLASH_COMMANDS.map((command) => command.name);
		expect(new Set(names).size).toBe(names.length);
	});

	it("routes every terminal command the registry advertises", () => {
		const handled = BUILTIN_SLASH_COMMANDS.map(
			(command) => command.name,
		).filter((name) => name !== "s" && name !== "q");

		expect([...TERM_SLASH_COMMANDS].sort()).toEqual([...handled].sort());
	});
});
