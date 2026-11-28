// BASH ------------------------------------------------------------------------

// IMPORTS ---------------------------------------------------------------------

import type { TruncationResult } from "../../core/tools/truncate.ts";
import { errorMessage } from "../../utils/errors.ts";
import type { TermApp } from "../app.ts";
import { BashExecutionComponent } from "../parts/bash-execution.ts";

// TYPES -----------------------------------------------------------------------

type BashOutcome = {
	readonly output: string;
	readonly exitCode: number | undefined;
	readonly cancelled: boolean;
	readonly truncated: boolean;
	readonly fullOutputPath?: string;
};

// HELPERS ---------------------------------------------------------------------

function truncationOf(result: BashOutcome): TruncationResult | undefined {
	return result.truncated
		? ({ truncated: true, content: result.output } as TruncationResult)
		: undefined;
}

// API -------------------------------------------------------------------------

export async function runBashCommand(
	app: TermApp,
	command: string,
	excludeFromContext = false,
): Promise<void> {
	const extensionRunner = app.session.extensionRunner;

	let eventResult:
		| Awaited<ReturnType<typeof extensionRunner.emitUserBash>>
		| undefined;
	try {
		eventResult = await extensionRunner.emitUserBash({
			type: "user_bash",
			command,
			excludeFromContext,
			cwd: app.sessionManager.getCwd(),
		});
	} catch (error) {
		app.showError(`Bash hook failed: ${errorMessage(error)}`);
		return;
	}

	if (eventResult?.result) {
		const result = eventResult.result;

		app.bashComponent = new BashExecutionComponent(
			command,
			app.ui,
			excludeFromContext,
		);
		if (app.session.isStreaming) {
			app.pendingMessagesContainer.addChild(app.bashComponent);
			app.pendingBashComponents.push(app.bashComponent);
		} else {
			app.chatContainer.addChild(app.bashComponent);
		}

		if (result.output) {
			app.bashComponent.appendOutput(result.output);
		}
		app.bashComponent.setComplete(
			result.exitCode,
			result.cancelled,
			truncationOf(result),
			result.fullOutputPath,
		);

		app.session.recordBashResult(command, result, { excludeFromContext });
		app.bashComponent = undefined;
		app.ui.requestRender();
		return;
	}

	const isDeferred = app.session.isStreaming;
	app.bashComponent = new BashExecutionComponent(
		command,
		app.ui,
		excludeFromContext,
	);

	if (isDeferred) {
		app.pendingMessagesContainer.addChild(app.bashComponent);
		app.pendingBashComponents.push(app.bashComponent);
	} else {
		app.chatContainer.addChild(app.bashComponent);
	}
	app.ui.requestRender();

	try {
		const result = await app.session.executeBash(
			command,
			(chunk) => {
				if (app.bashComponent) {
					app.bashComponent.appendOutput(chunk);
					app.ui.requestRender();
				}
			},
			{ excludeFromContext, operations: eventResult?.operations },
		);

		if (app.bashComponent) {
			app.bashComponent.setComplete(
				result.exitCode,
				result.cancelled,
				truncationOf(result),
				result.fullOutputPath,
			);
		}
	} catch (error) {
		if (app.bashComponent) {
			app.bashComponent.setFailed();
		}
		app.showError(`Bash failed: ${errorMessage(error)}`);
	}

	app.bashComponent = undefined;
	app.ui.requestRender();
}
