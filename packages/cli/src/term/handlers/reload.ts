// RELOAD ----------------------------------------------------------------------

// IMPORTS ---------------------------------------------------------------------

import { type Component, Container, Spacer } from "@huranth/gama-tui";
import { errorMessage } from "../../utils/errors.ts";
import type { TermApp } from "../app.ts";
import { isExpandable } from "../chat.ts";
import { DynamicBorder } from "../parts/dynamic-border.ts";
import { ThemedText } from "../parts/themed-text.ts";
import { COMPACTION_IN_PROGRESS, RESPONSE_IN_PROGRESS } from "../progress.ts";
import { setRegisteredThemes, theme } from "../theme/theme.ts";

// API -------------------------------------------------------------------------

export async function runReloadCommand(app: TermApp): Promise<void> {
	if (app.session.isStreaming) {
		app.showWarning(RESPONSE_IN_PROGRESS);
		return;
	}
	if (app.session.isCompacting) {
		app.showWarning(COMPACTION_IN_PROGRESS);
		return;
	}

	app.resetExtensionUI();

	const borderColor = (s: string) => theme.fg("border", s);
	const reloadBox = new Container();
	reloadBox.addChild(new DynamicBorder(borderColor));
	reloadBox.addChild(new Spacer(1));
	reloadBox.addChild(
		new ThemedText(() => theme.fg("muted", "Reloading config"), 1, 0),
	);
	reloadBox.addChild(new Spacer(1));
	reloadBox.addChild(new DynamicBorder(borderColor));

	const previousEditor = app.editor;
	app.editorContainer.clear();
	app.editorContainer.addChild(reloadBox);
	app.ui.setFocus(reloadBox);
	app.ui.requestRender(true);
	await new Promise((resolve) => process.nextTick(resolve));

	const dismissReloadBox = (editor: Component) => {
		app.editorContainer.clear();
		app.editorContainer.addChild(editor);
		app.ui.setFocus(editor);
		app.ui.requestRender();
	};

	let chatRestoredBeforeSessionStart = false;
	let reloadBoxDismissed = false;
	const restoreChatBeforeSessionStart = () => {
		if (chatRestoredBeforeSessionStart) {
			return;
		}
		app.hideThinkingBlock = app.settingsManager.getHideThinkingBlock();
		app.outputPad = app.settingsManager.getOutputPad();
		app.rebuildChatFromMessages();
		chatRestoredBeforeSessionStart = true;
	};

	try {
		await app.session.reload({
			beforeSessionStart: restoreChatBeforeSessionStart,
		});
		restoreChatBeforeSessionStart();
		app.keybindings.reload();
		const activeHeader = app.customHeader ?? app.builtInHeader;
		if (isExpandable(activeHeader)) {
			activeHeader.setExpanded(app.toolOutputExpanded);
		}
		setRegisteredThemes(app.session.resourceLoader.getThemes().themes);
		app.applyRuntimeSettings();
		app.themeController.applyFromSettings();
		app.setupAutocompleteProvider();
		app.setupExtensionShortcuts(app.session.extensionRunner);
		app.showLoadedResources({ force: false, showDiagnosticsWhenQuiet: true });
		const modelsError = app.session.modelRuntime.getError();
		if (modelsError) {
			app.showError(`Models failed: ${modelsError}`);
		}
		app.showStatus("Reloaded config");
		dismissReloadBox(app.editor as Component);
		reloadBoxDismissed = true;
	} catch (error) {
		if (!reloadBoxDismissed) {
			dismissReloadBox(previousEditor as Component);
		}
		app.showError(`Reload failed: ${errorMessage(error)}`);
	}
}
