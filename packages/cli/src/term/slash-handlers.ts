// SLASH HANDLERS --------------------------------------------------------------

import { errorMessage } from "../utils/errors.ts";
import type { TermApp } from "./app.ts";
import { parseOnOff } from "./commands.ts";
import { runChangelogCommand } from "./handlers/changelog.ts";
import {
	runAutoCompactCommand,
	runCompactAtCommand,
} from "./handlers/compaction.ts";
import { runContextCommand } from "./handlers/context.ts";
import { runModelCommand } from "./handlers/model.ts";
import { runProviderCommand } from "./handlers/provider.ts";
import { COMPACTION_IN_PROGRESS, RESPONSE_IN_PROGRESS } from "./progress.ts";

// COMMANDS --------------------------------------------------------------------

export const TERM_SLASH_COMMANDS = [
	"model",
	"history",
	"provider",
	"context",
	"stats",
	"cache",
	"warm",
	"changelog",
	"update",
	"summaries",
	"bell",
	"autocompact",
	"compact-at",
	"compact",
	"reason",
] as const;

// TYPES -----------------------------------------------------------------------

type TermSlashCommand = (typeof TERM_SLASH_COMMANDS)[number];

// slash handler

type TermSlashHandler = (
	argument: string | undefined,
) => boolean | Promise<boolean>;

// HANDLERS --------------------------------------------------------------------

export function termSlashHandlers(app: TermApp): Map<string, TermSlashHandler> {
	const toggle = (
		argument: string | undefined,
		usage: string,
		get: () => boolean,
		set: (value: boolean) => void,
		label: string,
	): true => {
		const choice = parseOnOff(argument);
		if (choice !== "toggle" && choice !== "on" && choice !== "off") {
			app.showWarning(usage);
			return true;
		}
		const enabled = choice === "toggle" ? !get() : choice === "on";
		set(enabled);
		app.showStatus(`${label} ${enabled ? "on" : "off"}`);
		return true;
	};

	const handlers: Record<TermSlashCommand, TermSlashHandler> = {
		model: async (argument) => {
			await runModelCommand(app, argument);
			return true;
		},
		history: () => {
			app.showSessionSelector();
			return true;
		},
		provider: (argument) => {
			runProviderCommand(app, argument || undefined);
			return true;
		},
		context: async (argument) => {
			await runContextCommand(app, argument || undefined);
			return true;
		},
		stats: (argument) => {
			if (argument !== undefined) {
				app.showWarning("Usage: /stats");
				return true;
			}
			app.showStatsPanel();
			return true;
		},
		cache: (argument) => {
			if (argument !== undefined) {
				app.showWarning("Usage: /cache");
				return true;
			}
			app.showCachePanel();
			return true;
		},
		warm: (argument) => {
			if (argument !== undefined) {
				app.showWarning("Usage: /warm");
				return true;
			}
			const enabled = app.settingsManager.getCacheWarmingMode() === "off";
			app.session.setCacheWarmingMode(enabled ? "idle" : "off");
			app.showStatus(`Warming ${enabled ? "on" : "off"}`);
			return true;
		},
		changelog: async (argument) => {
			if (argument !== undefined) {
				app.showWarning("Usage: /changelog");
				return true;
			}
			await runChangelogCommand(app);
			return true;
		},
		update: (argument) => {
			if (argument !== undefined) {
				app.showWarning("Usage: /update");
				return true;
			}
			app.handleUpdateCommand();
			return true;
		},
		summaries: (argument) =>
			toggle(
				argument,
				"Usage: /summaries [on|off]",
				() => app.settingsManager.getPromptSummaries(),
				(value) => app.settingsManager.setPromptSummaries(value),
				"Summaries",
			),
		bell: (argument) =>
			toggle(
				argument,
				"Usage: /bell [on|off]",
				() => app.settingsManager.getNotifyOnTurnEnd(),
				(value) => app.settingsManager.setNotifyOnTurnEnd(value),
				"Turn bell",
			),
		autocompact: (argument) => {
			runAutoCompactCommand(app, argument);
			return true;
		},
		"compact-at": (argument) => {
			runCompactAtCommand(app, argument);
			return true;
		},
		compact: async (argument) => {
			const instructions = (argument ?? "").trim();
			if (/^at(?:\s|$)/i.test(instructions)) {
				runCompactAtCommand(app, instructions.slice(2).trim());
				return true;
			}
			if (app.session.isStreaming || app.session.isPreparingPrompt) {
				app.showWarning(RESPONSE_IN_PROGRESS);
				return true;
			}
			if (app.session.isCompacting) {
				app.showWarning(COMPACTION_IN_PROGRESS);
				return true;
			}
			try {
				await app.session.compact(instructions || undefined);
			} catch (error) {
				app.showError(errorMessage(error));
			}
			return true;
		},
		reason: async (argument) => {
			await app.handleReasonCommand(argument || undefined);
			return true;
		},
	};

	return new Map(Object.entries(handlers));
}
