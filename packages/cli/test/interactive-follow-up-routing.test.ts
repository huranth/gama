// INTERACTIVE FOLLOW ----------------------------------------------------------

import { describe, expect, test, vi } from "vitest";
import { TermApp } from "../src/term/app.ts";
import { runBashCommand } from "../src/term/handlers/bash.ts";
import { runModelCommand } from "../src/term/handlers/model.ts";

vi.mock("../src/term/handlers/bash.ts", () => ({
	runBashCommand: vi.fn(async () => {}),
}));

vi.mock("../src/term/handlers/model.ts", () => ({
	runModelCommand: vi.fn(async () => {}),
}));

// fake mode

function fakeMode(text: string) {
	return {
		editor: {
			getText: () => text,
			setText: vi.fn(),
			addToHistory: vi.fn(),
			onSubmit: undefined,
		},
		session: {
			isCompacting: false,
			isStreaming: true,
			isBashRunning: false,
			prompt: vi.fn(),
		},
		routeBuiltinInput: TermApp.prototype.routeBuiltinInput,
		updateEditorBorderColor: vi.fn(),
		updatePendingMessagesDisplay: vi.fn(),
		ui: { requestRender: vi.fn() },
		reportPromptFailure: vi.fn(),
	};
}

// follow up

async function followUp(fake: ReturnType<typeof fakeMode>): Promise<void> {
	const handleFollowUp = TermApp.prototype.handleFollowUp as unknown as (
		this: typeof fake,
	) => Promise<void>;
	await handleFollowUp.call(fake);
}

describe("follow-up routing while streaming", () => {
	test("runs !cmd as bash instead of queueing it for the model", async () => {
		const fake = fakeMode("!ls -la");
		await followUp(fake);
		expect(runBashCommand).toHaveBeenCalledWith(fake, "ls -la", false);
		expect(fake.session.prompt).not.toHaveBeenCalled();
	});

	test(
		"opens builtin /model instead " + "of queueing it for the model",
		async () => {
			const fake = fakeMode("/model foo");
			await followUp(fake);
			expect(runModelCommand).toHaveBeenCalledWith(fake, "foo");
			expect(fake.session.prompt).not.toHaveBeenCalled();
		},
	);

	test("still queues plain text as a follow-up", async () => {
		const fake = fakeMode("also add tests");
		await followUp(fake);
		expect(fake.session.prompt).toHaveBeenCalledWith("also add tests", {
			streamingBehavior: "followUp",
		});
	});
});
