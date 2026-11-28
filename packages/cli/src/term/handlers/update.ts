// UPDATE ----------------------------------------------------------------------

// IMPORTS ---------------------------------------------------------------------

import { Spacer } from "@huranth/gama-tui";
import { spawn as crossSpawn } from "cross-spawn";
import {
	APP_NAME,
	getSelfUpdateCommand,
	getSelfUpdateUnavailableInstruction,
	PACKAGE_NAME,
	VERSION,
} from "../../config.ts";
import { stripAnsi } from "../../utils/ansi.ts";
import { errorMessage } from "../../utils/errors.ts";
import { sanitizeBinaryOutput } from "../../utils/shell.ts";
import type { LatestGamaRelease } from "../../utils/version-check.ts";
import type { TermApp } from "../app.ts";
import { ThemedText } from "../parts/themed-text.ts";
import { theme } from "../theme/theme.ts";

// API -------------------------------------------------------------------------

export async function installRelease(
	app: TermApp,
	release: LatestGamaRelease,
): Promise<boolean> {
	if (app.updateInProgress) return false;

	const command = getSelfUpdateCommand(PACKAGE_NAME, undefined, {
		packageName: PACKAGE_NAME,
		installSpec: `${PACKAGE_NAME}@${release.version}`,
	});
	if (!command) {
		app.showWarning(getSelfUpdateUnavailableInstruction(PACKAGE_NAME));
		return false;
	}

	app.updateInProgress = true;
	const output: string[] = [];
	const panel = new ThemedText(() => output.join("\n"), 1, 0);
	app.chatContainer.addChild(new Spacer(1));
	app.chatContainer.addChild(panel);

	const write = (line: string) => {
		output.push(line);
		panel.invalidate();
		app.ui.requestRender();
	};

	let buffer = "";
	const read = (chunk: string) => {
		buffer += sanitizeBinaryOutput(stripAnsi(chunk))
			.replace(/\r\n/g, "\n")
			.replace(/\r/g, "\n");
		const lines = buffer.split("\n");
		buffer = lines.pop() ?? "";
		for (const line of lines) {
			if (line.trim()) write(theme.fg("muted", line));
		}
	};

	const flushBuffer = () => {
		if (!buffer.trim()) return;
		write(theme.fg("muted", buffer.trim()));
		buffer = "";
	};

	try {
		write(
			theme.bold(`Updating ${APP_NAME} ${VERSION} -> ${release.version}`),
		);
		write(theme.fg("dim", command.display));

		for (const step of command.steps ?? [command]) {
			const exitCode = await new Promise<number>((resolve) => {
				const child = crossSpawn(step.command, step.args, {
					stdio: ["ignore", "pipe", "pipe"],
				});
				child.stdout?.on("data", (chunk) => read(chunk.toString()));
				child.stderr?.on("data", (chunk) => read(chunk.toString()));
				child.on("error", (error) => {
					write(theme.fg("error", `Start failed: ${error.message}`));
					resolve(1);
				});
				child.on("close", (code) => resolve(code ?? 1));
			});

			flushBuffer();
			if (exitCode !== 0) {
				write(theme.fg("error", `Update failed: ${exitCode}`));
				return false;
			}
		}

		flushBuffer();
		app.availableRelease = undefined;
		app.updateNoticeVersion = release.version;
		app.updateNoticeCard?.invalidate();
		app.ui.requestRender();
		return true;
	} catch (error) {
		flushBuffer();
		write(theme.fg("error", `Update failed: ${errorMessage(error)}`));
		return false;
	} finally {
		app.updateInProgress = false;
	}
}
