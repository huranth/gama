// INTERACTIVE MODE ------------------------------------------------------------

import type { Usage } from "@huranth/gama-ai";
import { Container } from "@huranth/gama-tui";
import { describe, expect, test, vi } from "vitest";
import type { SessionEntry } from "../src/core/sessions.ts";
import { TermApp } from "../src/term/app.ts";
import { initTheme } from "../src/term/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("TermApp compaction events", () => {
	test("renders compaction and branch summary costs", () => {
		const usage: Usage = {
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
			totalTokens: 100,
			cost: {
				input: 0.01,
				output: 0.02,
				cacheRead: 0.03,
				cacheWrite: 0.065,
				total: 0.125,
			},
		};
		const addCompactionCostNotice = Reflect.get(
			TermApp.prototype,
			"addCompactionCostNotice",
		) as (
			this: { chatContainer: Container },
			notice: {
				type: "compaction_cost";
				kind: "compaction" | "branch_summary";
				usage: Usage;
			},
		) => void;

		initTheme("dark");
		const context = {
			chatContainer: new Container(),
		};
		addCompactionCostNotice.call(context, {
			type: "compaction_cost",
			kind: "compaction",
			usage,
		});
		addCompactionCostNotice.call(context, {
			type: "compaction_cost",
			kind: "branch_summary",
			usage,
		});
		const output = stripAnsi(context.chatContainer.render(120).join("\n"));
		expect(output).toContain("Compaction: 100 tokens (~$0.13)");
		expect(output).toContain("Branch summary: 100 tokens (~$0.13)");
	});

	test("renders each compaction summary without a cost line", () => {
		const currentUsage: Usage = {
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
			totalTokens: 100,
			cost: {
				input: 0.01,
				output: 0.02,
				cacheRead: 0.03,
				cacheWrite: 0.04,
				total: 0.1,
			},
		};
		const previousUsage: Usage = {
			input: 1,
			output: 2,
			cacheRead: 3,
			cacheWrite: 4,
			totalTokens: 10,
			cost: {
				input: 0.001,
				output: 0.002,
				cacheRead: 0.003,
				cacheWrite: 0.004,
				total: 0.01,
			},
		};
		const entries: SessionEntry[] = [
			{
				type: "compaction",
				id: "current",
				parentId: "previous",
				timestamp: "2025-01-02T00:00:00Z",
				summary: "current summary",
				firstKeptEntryId: "kept",
				tokensBefore: 200,
				usage: currentUsage,
			},
			{
				type: "compaction",
				id: "previous",
				parentId: null,
				timestamp: "2025-01-01T00:00:00Z",
				summary: "previous summary",
				firstKeptEntryId: "kept",
				tokensBefore: 100,
				usage: previousUsage,
			},
		];
		const fakeThis = { renderSessionItems: vi.fn() };
		const renderSessionEntries = Reflect.get(
			TermApp.prototype,
			"renderSessionEntries",
		) as (this: typeof fakeThis, entries: SessionEntry[]) => void;

		renderSessionEntries.call(fakeThis, entries);

		expect(fakeThis.renderSessionItems).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					role: "compactionSummary",
					summary: "current summary",
				}),
				expect.objectContaining({
					role: "compactionSummary",
					summary: "previous summary",
				}),
			],
			{},
		);
	});

	test(
		"leaves the visible transcript " + "alone after manual compaction",
		async () => {
			const usage: Usage = {
				input: 10,
				output: 20,
				cacheRead: 30,
				cacheWrite: 40,
				totalTokens: 100,
				cost: {
					input: 0.01,
					output: 0.02,
					cacheRead: 0.03,
					cacheWrite: 0.065,
					total: 0.125,
				},
			};
			const fakeThis = {
				isInitialized: true,
				footer: { invalidate: vi.fn() },
				autoCompactionEscapeHandler: undefined as (() => void) | undefined,
				defaultEditor: {},
				chatContainer: { clear: vi.fn() },
				handleCompactionEnd: (
					TermApp.prototype as unknown as {
						handleCompactionEnd: (this: unknown, event: never) => void;
					}
				).handleCompactionEnd,
				renderSessionEntries: vi.fn(),
				addMessageToChat: vi.fn(),
				addCompactionCostNotice: vi.fn(),
				showError: vi.fn(),
				showStatus: vi.fn(),
				clearStatusIndicator: vi.fn(),
				flushCompactionQueue: vi.fn().mockResolvedValue(undefined),
				settingsManager: { getShowTerminalProgress: () => false },
				ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
			};

			const handleEvent = Reflect.get(TermApp.prototype, "handleEvent") as (
				this: typeof fakeThis,
				event: {
					type: "compaction_end";
					reason: "manual" | "threshold" | "overflow";
					result:
						| { tokensBefore: number; summary: string; usage?: Usage }
						| undefined;
					aborted: boolean;
					willRetry: boolean;
					errorMessage?: string;
				},
			) => Promise<void>;

			await handleEvent.call(fakeThis, {
				type: "compaction_end",
				reason: "manual",
				result: {
					tokensBefore: 123,
					summary: "summary",
					usage,
				},
				aborted: false,
				willRetry: false,
			});

			expect(fakeThis.chatContainer.clear).not.toHaveBeenCalled();
			expect(fakeThis.renderSessionEntries).not.toHaveBeenCalled();
			expect(fakeThis.addMessageToChat).not.toHaveBeenCalled();
			expect(fakeThis.addCompactionCostNotice).not.toHaveBeenCalled();
			expect(fakeThis.showStatus).not.toHaveBeenCalled();
			expect(fakeThis.flushCompactionQueue).toHaveBeenCalledWith({
				willRetry: false,
			});
		},
	);

	test("keeps automatic compaction invisible", async () => {
		const fakeThis = {
			isInitialized: true,
			footer: { invalidate: vi.fn() },
			autoCompactionEscapeHandler: undefined as (() => void) | undefined,
			defaultEditor: {},
			chatContainer: { clear: vi.fn() },
			handleCompactionEnd: (
				TermApp.prototype as unknown as {
					handleCompactionEnd: (this: unknown, event: never) => void;
				}
			).handleCompactionEnd,
			renderSessionEntries: vi.fn(),
			addMessageToChat: vi.fn(),
			addCompactionCostNotice: vi.fn(),
			showError: vi.fn(),
			showStatus: vi.fn(),
			clearStatusIndicator: vi.fn(),
			flushCompactionQueue: vi.fn().mockResolvedValue(undefined),
			settingsManager: { getShowTerminalProgress: () => false },
			ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
		};

		const handleEvent = Reflect.get(TermApp.prototype, "handleEvent") as (
			this: typeof fakeThis,
			event: {
				type: "compaction_end";
				reason: "manual" | "threshold" | "overflow";
				result: { tokensBefore: number; summary: string } | undefined;
				aborted: boolean;
				willRetry: boolean;
			},
		) => Promise<void>;

		await handleEvent.call(fakeThis, {
			type: "compaction_end",
			reason: "threshold",
			result: { tokensBefore: 123, summary: "summary" },
			aborted: false,
			willRetry: false,
		});

		expect(fakeThis.chatContainer.clear).not.toHaveBeenCalled();
		expect(fakeThis.renderSessionEntries).not.toHaveBeenCalled();
		expect(fakeThis.addMessageToChat).not.toHaveBeenCalled();
		expect(fakeThis.addCompactionCostNotice).not.toHaveBeenCalled();
		expect(fakeThis.showError).not.toHaveBeenCalled();
		expect(fakeThis.showStatus).not.toHaveBeenCalled();
		expect(fakeThis.flushCompactionQueue).toHaveBeenCalledWith({
			willRetry: false,
		});
	});

	test("does not show a spinner for automatic compaction", async () => {
		const fakeThis = {
			isInitialized: true,
			footer: { invalidate: vi.fn() },
			autoCompactionEscapeHandler: undefined as (() => void) | undefined,
			defaultEditor: { onEscape: undefined as (() => void) | undefined },
			session: { abortCompaction: vi.fn() },
			settingsManager: { getShowTerminalProgress: () => false },
			showStatusIndicator: vi.fn(),
			handleCompactionStart: (
				TermApp.prototype as unknown as {
					handleCompactionStart: (this: unknown, event: never) => void;
				}
			).handleCompactionStart,
			ui: { requestRender: vi.fn() },
		};
		const handleEvent = Reflect.get(TermApp.prototype, "handleEvent") as (
			this: typeof fakeThis,
			event: { type: "compaction_start"; reason: "threshold" },
		) => Promise<void>;

		await handleEvent.call(fakeThis, {
			type: "compaction_start",
			reason: "threshold",
		});

		expect(fakeThis.showStatusIndicator).not.toHaveBeenCalled();
		expect(fakeThis.ui.requestRender).not.toHaveBeenCalled();
	});

	test(
		"renders the full transcript when " + "a compacted session is loaded",
		() => {
			const oldMessage = {
				type: "message",
				id: "old",
				parentId: null,
			} as unknown as SessionEntry;
			const recentMessage = {
				type: "message",
				id: "recent",
				parentId: "old",
			} as unknown as SessionEntry;
			const compaction: SessionEntry = {
				type: "compaction",
				id: "compaction",
				parentId: "recent",
				timestamp: "2025-01-02T00:00:00Z",
				summary: "summary",
				firstKeptEntryId: "recent",
				tokensBefore: 123,
			};
			const fakeThis = {
				sessionManager: {
					getBranch: () => [oldMessage, recentMessage, compaction],
				},
				renderSessionEntries: vi.fn(),
			};
			const renderInitialMessages = Reflect.get(
				TermApp.prototype,
				"renderInitialMessages",
			) as (this: typeof fakeThis) => void;

			renderInitialMessages.call(fakeThis);

			expect(fakeThis.renderSessionEntries).toHaveBeenCalledWith(
				[oldMessage, recentMessage],
				{
					updateFooter: true,
					populateHistory: true,
				},
			);
		},
	);

	test(
		"updates the working state when the same agent run resumes after " +
			"compaction",
		async () => {
			const fakeThis = {
				isInitialized: true,
				footer: { invalidate: vi.fn() },
				workingVisible: true,
				clearStatusIndicator: vi.fn(),
				settingsManager: { getShowTerminalProgress: () => true },
				ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
				handleTurnStart: (
					TermApp.prototype as unknown as {
						handleTurnStart: (this: unknown, event: never) => void;
					}
				).handleTurnStart,
			};
			const handleEvent = Reflect.get(TermApp.prototype, "handleEvent") as (
				this: typeof fakeThis,
				event: { type: "turn_start" },
			) => Promise<void>;

			await handleEvent.call(fakeThis, { type: "turn_start" });

			expect(fakeThis.ui.terminal.setProgress).toHaveBeenCalledWith(true);
			expect(fakeThis.clearStatusIndicator).not.toHaveBeenCalled();
			expect(fakeThis.ui.requestRender).toHaveBeenCalledTimes(1);

			fakeThis.workingVisible = false;
			await handleEvent.call(fakeThis, { type: "turn_start" });

			expect(fakeThis.clearStatusIndicator).toHaveBeenCalledTimes(1);
			expect(fakeThis.ui.requestRender).toHaveBeenCalledTimes(2);
		},
	);

	test("routes interactive response aborts through RunSession", () => {
		const abort = vi.fn(async () => {});
		const ui = {
			clearAllQueues: () => ({ steering: [], followUp: [] }),
			updatePendingMessagesDisplay: vi.fn(),
			session: { abort },
		};
		const restoreQueuedMessagesToEditor = Reflect.get(
			TermApp.prototype,
			"restoreQueuedMessagesToEditor",
		) as (this: typeof ui, options?: { abort?: boolean }) => number;

		restoreQueuedMessagesToEditor.call(ui, { abort: true });

		expect(abort).toHaveBeenCalledOnce();
	});

	test(
		"preserves steering behavior when " + "flushing into an active agent run",
		async () => {
			const fakeThis = {
				compactionQueuedMessages: [
					{ text: "change direction", mode: "steer" as const },
				],
				session: {
					clearQueue: vi.fn(),
					prompt: vi.fn().mockResolvedValue(undefined),
					steer: vi.fn().mockResolvedValue(undefined),
					followUp: vi.fn().mockResolvedValue(undefined),
				},
				isExtensionCommand: vi.fn().mockReturnValue(false),
				updatePendingMessagesDisplay: vi.fn(),
				showError: vi.fn(),
			};

			const flushCompactionQueue = Reflect.get(
				TermApp.prototype,
				"flushCompactionQueue",
			) as (
				this: typeof fakeThis,
				options?: { willRetry?: boolean },
			) => Promise<void>;

			await flushCompactionQueue.call(fakeThis, { willRetry: false });

			expect(fakeThis.session.prompt).toHaveBeenCalledWith(
				"change direction",
				{
					streamingBehavior: "steer",
				},
			);
			expect(fakeThis.compactionQueuedMessages).toEqual([]);
			expect(fakeThis.showError).not.toHaveBeenCalled();
		},
	);
});
