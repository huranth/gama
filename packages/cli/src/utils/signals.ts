// SIGNALS ---------------------------------------------------------------------

import { exitCodeForSignal } from "../core/exit-code.ts";
import { killTrackedDetachedChildren } from "./shell.ts";

// register

export function registerSignalHandlers(
	onSignal: (code: number) => void,
	cleanups: Array<() => void>,
): void {
	const signals: NodeJS.Signals[] = ["SIGTERM", "SIGINT"];
	if (process.platform !== "win32") signals.push("SIGHUP");

	for (const signal of signals) {
		const handler = () => {
			killTrackedDetachedChildren();
			onSignal(exitCodeForSignal(signal));
		};

		process.on(signal, handler);
		cleanups.push(() => process.off(signal, handler));
	}
}
