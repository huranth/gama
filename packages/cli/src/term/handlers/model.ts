// MODEL -----------------------------------------------------------------------

// IMPORTS ---------------------------------------------------------------------

import { errorMessage } from "../../utils/errors.ts";
import type { TermApp } from "../app.ts";

// API -------------------------------------------------------------------------

export async function runModelCommand(
	app: TermApp,
	searchTerm?: string,
): Promise<void> {
	if (searchTerm === "connect" || searchTerm === "add") {
		app.showConnectProviderDialog();
		return;
	}
	if (!searchTerm) {
		if (app.session.modelRuntime.getAvailableSnapshot().length > 0) {
			await app.fetchModelCatalogsWithLoader();
			app.showModelSelector(undefined, undefined, {
				skipInitialRefresh: true,
			});
		} else app.showConnectProviderDialog();
		return;
	}

	const model = await app.findExactModelMatch(searchTerm);
	if (model) {
		try {
			await app.session.setModel(model, { persist: false });
			app.refreshModelIndicators();
			app.showStatus(`Model: ${model.id}`);
			void app.maybeWarnAboutAnthropicSubscriptionAuth(model);
		} catch (error) {
			app.showError(errorMessage(error));
		}
		return;
	}

	app.showModelSelector(searchTerm, undefined, { skipInitialRefresh: true });
}
