// CONTEXT ---------------------------------------------------------------------

// IMPORTS ---------------------------------------------------------------------

import { getModelsPath } from "../../config.ts";
import { saveModelOverride } from "../../core/custom-provider.ts";
import { errorMessage } from "../../utils/errors.ts";
import type { TermApp } from "../app.ts";
import { parseContextWindowInput, showContextPanel } from "../commands.ts";
import { formatTokens } from "../parts/footer.ts";

// API -------------------------------------------------------------------------

export async function runContextCommand(
	app: TermApp,
	argument?: string,
): Promise<void> {
	const model = app.session.model;
	if (!model) {
		app.showWarning("No model selected");
		return;
	}

	const modelsPath = getModelsPath();

	if (argument) {
		const tokens = parseContextWindowInput(argument);
		if (tokens === undefined) {
			app.showWarning(
				`Invalid context window "${argument}". Use a token count like 200000 or 1m`,
			);
			return;
		}
		try {
			await saveModelOverride(modelsPath, model.provider, model.id, {
				contextWindow: tokens,
			});
			await app.session.modelRuntime.refresh({ allowNetwork: false });
			const updated = app.session.modelRuntime
				.getAvailableSnapshot()
				.find(
					(candidate) =>
						candidate.provider === model.provider &&
						candidate.id === model.id,
				);
			if (updated) {
				await app.session.setModel(updated, { persist: false });
			}
			app.footer.invalidate();
			showContextPanel(app, [
				["model", `${model.provider}/${model.id}`],
				["context window", `${formatTokens(tokens)} tokens`],
				["change with", "/context <tokens>"],
				["stored in", modelsPath],
			]);
		} catch (error) {
			app.showError(errorMessage(error));
		}
		return;
	}

	const currentWindow = model.contextWindow ?? 0;
	const windowLabel =
		currentWindow > 0 ? `${formatTokens(currentWindow)} tokens` : "unknown";
	showContextPanel(app, [
		["model", `${model.provider}/${model.id}`],
		["context window", windowLabel],
		[
			"max output",
			model.maxTokens > 0
				? `${formatTokens(model.maxTokens)} tokens`
				: "unknown",
		],
		["change with", "/context <tokens>  like /context 1m"],
		["stored in", modelsPath],
	]);
}
