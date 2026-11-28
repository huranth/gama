// COMPACTION ------------------------------------------------------------------

// IMPORTS ---------------------------------------------------------------------

import {
	getCompactionLimitTokens,
	getCompactionTriggerTokens,
} from "../../core/comp/index.ts";
import { errorMessage } from "../../utils/errors.ts";
import type { TermApp } from "../app.ts";
import { parseOnOff } from "../commands.ts";
import { formatTokens } from "../parts/footer.ts";

// CONSTANTS -------------------------------------------------------------------

const TOKENS_PER_K = 1000;

// API -------------------------------------------------------------------------

export function runAutoCompactCommand(app: TermApp, argument?: string): void {
	const choice = parseOnOff(argument, true);
	if (choice === "status") {
		showAutoCompactStatus(app);
		return;
	}
	if (choice === "invalid") {
		app.showWarning("Usage: /autocompact [on|off]");
		return;
	}

	const enabled =
		choice === "toggle"
			? !app.session.autoCompactionEnabled
			: choice === "on";
	app.session.setAutoCompactionEnabled(enabled);
	app.footer.invalidate();
	app.showStatus(`Auto-compact ${enabled ? "on" : "off"}`);
	app.ui.requestRender();
}

// API -------------------------------------------------------------------------

export function runCompactAtCommand(app: TermApp, argument?: string): void {
	const value = (argument ?? "").trim().toLowerCase();
	if (!value) {
		showAutoCompactStatus(app);
		return;
	}
	if (value === "default" || value === "reset") {
		try {
			app.settingsManager.setCompactionLimitTokens(undefined);
			app.showStatus("Context limit: model default");
			app.ui.requestRender();
		} catch (error) {
			app.showError(errorMessage(error));
		}
		return;
	}

	const match = /^(\d+(?:\.\d+)?|\.\d+)\s*k?$/.exec(value);
	if (!match) {
		app.showWarning("Usage: /compact-at 32");
		return;
	}
	const tokens = Math.round(Number(match[1]) * TOKENS_PER_K);
	if (!Number.isSafeInteger(tokens) || tokens <= 0) {
		app.showWarning("Context limit must be positive");
		return;
	}

	try {
		app.settingsManager.setCompactionLimitTokens(tokens);
		const model = app.session.model;
		const settings = app.settingsManager.getCompactionSettings(
			model ?? undefined,
		);
		const contextWindow = model?.contextWindow ?? tokens;
		const limit = getCompactionLimitTokens(contextWindow, settings);
		const trigger = getCompactionTriggerTokens(contextWindow, settings);
		app.showStatus(
			`Context limit: ${formatTokens(limit)} tokens · auto-compact at ${formatTokens(trigger)}`,
		);
		app.ui.requestRender();
	} catch (error) {
		app.showError(errorMessage(error));
	}
}

// HELPERS ---------------------------------------------------------------------

function showAutoCompactStatus(app: TermApp): void {
	try {
		const model = app.session.model;
		const settings = app.settingsManager.getCompactionSettings(
			model ?? undefined,
		);
		const contextWindow = model?.contextWindow ?? 0;
		const limit =
			contextWindow > 0
				? getCompactionLimitTokens(contextWindow, settings)
				: settings.limitTokens;
		const trigger =
			contextWindow > 0
				? getCompactionTriggerTokens(contextWindow, settings)
				: undefined;
		const limitText =
			limit === undefined
				? "unknown"
				: `${formatTokens(limit)} tokens${settings.limitTokens === undefined && contextWindow > 0 ? " (model)" : ""}`;
		const triggerText =
			trigger === undefined
				? "unknown"
				: app.session.autoCompactionEnabled
					? `${formatTokens(trigger)} tokens`
					: "off";

		const rows: [string, string][] = [
			["auto-compact", app.session.autoCompactionEnabled ? "on" : "off"],
			["limit", limitText],
			["trigger", triggerText],
			["change with", "/autocompact on|off  ·  /compact-at 128"],
		];
		if (!app.session.autoCompactionEnabled) {
			rows.splice(3, 0, ["when full", "/compact or /autocompact on"]);
		}
		app.showContextPanel(rows);
	} catch (error) {
		app.showError(errorMessage(error));
	}
}
