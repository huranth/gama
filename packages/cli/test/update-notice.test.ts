// UPDATE NOTICE ---------------------------------------------------------------

import { Container } from "@huranth/gama-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TermApp } from "../src/term/app.ts";
import { runChangelogCommand } from "../src/term/handlers/changelog.ts";
import { getMarkdownTheme, initTheme } from "../src/term/theme/theme.ts";
import { renderContainer } from "./test-helpers.ts";

// render

describe("update notice", () => {
	beforeAll(() => initTheme("dark"));

	it("shows the classic update card", () => {
		const chatContainer = new Container();
		const context = {
			chatContainer,
			ui: { requestRender: vi.fn() },
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
		};

		(TermApp.prototype as any).showNewVersionNotification.call(context, {
			version: "1.1.4",
		});

		const text = renderContainer(chatContainer);

		expect(text).toContain("Update Available");
		expect(text).toContain("New version 1.1.4, run gama update");
		expect(text).toContain("/changelog");
		expect(text).toContain("for details");
		expect(text).not.toContain("gama.dev");
	});

	it("renders a release note inside the card", () => {
		const chatContainer = new Container();
		const context = {
			chatContainer,
			ui: { requestRender: vi.fn() },
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
		};

		(TermApp.prototype as any).showNewVersionNotification.call(context, {
			version: "1.1.4",
			note: "Fixed the updater.",
		});

		expect(renderContainer(chatContainer)).toContain("Fixed the updater.");
	});

	it("marks the card installed once the version matches", () => {
		const chatContainer = new Container();
		const prototype = TermApp.prototype as any;
		const context = {
			availableRelease: { version: "9.9.9" },
			chatContainer,
			ui: { requestRender: vi.fn() },
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
			updateNoticeVersion: "9.9.9",
			updateNoticeCard: undefined,
		};

		prototype.showNewVersionNotification.call(context, { version: "9.9.9" });

		const text = renderContainer(chatContainer);
		expect(text).toContain("Update Installed");
		expect(text).toContain("Updated to 9.9.9. Restart gama");
		expect(text).not.toContain("gama update");
	});

	it("prints no startup changelog when it is hidden", () => {
		const chatContainer = new Container();
		const prototype = TermApp.prototype as any;
		const context = {
			startupNoticesShown: false,
			changelogMarkdown: "## 1.2.0\n\n- New thing.",
			settingsManager: { getCollapseChangelog: () => true },
			showWelcome: vi.fn(),
			chatContainer,
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
		};

		prototype.showStartupNoticesIfNeeded.call(context);

		expect(chatContainer.children).toHaveLength(0);
		expect(context.startupNoticesShown).toBe(true);
	});

	it("prints the startup changelog when it is shown", () => {
		const chatContainer = new Container();
		const prototype = TermApp.prototype as any;
		const context = {
			startupNoticesShown: false,
			changelogMarkdown: "## 1.2.0\n\n- New thing.",
			settingsManager: { getCollapseChangelog: () => false },
			showWelcome: vi.fn(),
			chatContainer,
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
		};

		prototype.showStartupNoticesIfNeeded.call(context);

		expect(renderContainer(chatContainer)).toContain("What's New");
	});

	it("shows release notes for the available update", async () => {
		const chatContainer = new Container();
		const prototype = TermApp.prototype as any;
		const context = {
			availableRelease: {
				version: "1.1.1",
				note: "Update notice is a single dim line.",
			},
			chatContainer,
			ui: { requestRender: vi.fn() },
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
			showWarning: vi.fn(),
			showChangelogPanel: prototype.showChangelogPanel,
		};

		await runChangelogCommand(context as any);

		const text = renderContainer(chatContainer);
		expect(text).toContain("Changelog");
		expect(text).toContain("Update notice is a single dim");
		expect(text.match(/1\.1\.1/g)).toHaveLength(1);
	});
});
