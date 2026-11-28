// 7829 INVALID ----------------------------------------------------------------

import { Container } from "@huranth/gama-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntimeDiagnostic } from "../../../src/core/session/services.ts";
import { TermApp } from "../../../src/term/app.ts";
import { initTheme } from "../../../src/term/theme/theme.ts";
import { createHarness } from "../harness.ts";

// render

function render(container: Container): string {
	return container.children.flatMap((child) => child.render(120)).join("\n");
}

describe("issue #7829 invalid settings warning", () => {
	beforeAll(() => initTheme("dark"));

	it("renders startup diagnostics inside the transcript", async () => {
		const harness = await createHarness();
		const previousOffline = process.env.GAMA_OFFLINE;
		process.env.GAMA_OFFLINE = "1";
		try {
			const chatContainer = new Container();
			const startupDiagnostics: AgentSessionRuntimeDiagnostic[] = [
				{
					type: "warning",
					message:
						"Invalid settings file /tmp/settings.json: malformed JSON",
				},
			];
			const context = {
				init: vi.fn(async () => {}),
				options: { startupDiagnostics },
				chatContainer,
				outputPad: 1,
				ui: { requestRender: vi.fn() },
				version: "test",
				showWarning: (
					TermApp.prototype as unknown as {
						showWarning(message: string): void;
					}
				).showWarning,
				session: harness.session,
				checkForGamaUpdate: vi.fn(),
				checkForPackageUpdates: vi.fn().mockResolvedValue([]),
				checkTmuxKeyboardSetup: vi.fn().mockResolvedValue(undefined),
				maybeWarnAboutAnthropicSubscriptionAuth: vi.fn(),
				getUserInput: vi.fn(() => new Promise<string>(() => {})),
			};
			const run = (
				TermApp.prototype as unknown as {
					run(this: typeof context): Promise<void>;
				}
			).run;

			void run.call(context);

			await vi.waitFor(() => {
				expect(render(chatContainer)).toContain(
					"Warning: Invalid settings file /tmp/settings.json: malformed " +
						"JSON",
				);
			});
		} finally {
			if (previousOffline === undefined) delete process.env.GAMA_OFFLINE;
			else process.env.GAMA_OFFLINE = previousOffline;
			harness.cleanup();
		}
	});
});
