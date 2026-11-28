// 5724 SIGTERM ----------------------------------------------------------------

import { afterEach, describe, expect, test, vi } from "vitest";
import { TermApp } from "../../../src/term/app.ts";
import { deferred } from "../../test-helpers.ts";

// shutdown this

type ShutdownThis = {
	isShuttingDown: boolean;
	unregisterSignalHandlers: () => void;
	runtimeHost: { dispose: () => Promise<void> };
	ui: { terminal: { drainInput: (ms: number) => Promise<void> } };
	themeController: { disableAutoSync: () => void };
	stop: () => void;
};

// prototype shutdown

type InteractiveModePrototypeWithShutdown = {
	shutdown(
		this: ShutdownThis,
		options?: { fromSignal?: boolean },
	): Promise<void>;
};

const interactiveModePrototype = TermApp.prototype as unknown;

// exit error

class ProcessExitError extends Error {}

// call shutdown

async function callShutdown(
	context: ShutdownThis,
	options?: { fromSignal?: boolean },
): Promise<void> {
	try {
		await (
			interactiveModePrototype as InteractiveModePrototypeWithShutdown
		).shutdown.call(context, options);
	} catch (error) {
		if (!(error instanceof ProcessExitError)) throw error;
	}
}

describe("TermApp SIGTERM shutdown with signal-exit (#5724)", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test(
		"keeps signal handlers registered while signal-triggered cleanup is " +
			"pending",
		async () => {
			vi.spyOn(process, "exit").mockImplementation((() => {
				throw new ProcessExitError();
			}) as typeof process.exit);

			const order: string[] = [];
			const dispose = deferred();
			const context: ShutdownThis = {
				isShuttingDown: false,
				unregisterSignalHandlers: vi.fn(() => {
					order.push("unregister");
				}),
				runtimeHost: {
					dispose: vi.fn(() => {
						order.push("dispose");
						return dispose.promise;
					}),
				},
				ui: {
					terminal: {
						drainInput: vi.fn(async () => {
							order.push("drainInput");
						}),
					},
				},
				themeController: { disableAutoSync: vi.fn() },
				stop: vi.fn(() => {
					order.push("stop");
				}),
			};

			const shutdownPromise = callShutdown(context, { fromSignal: true });
			await Promise.resolve();

			expect(order).toEqual(["dispose"]);
			expect(context.unregisterSignalHandlers).not.toHaveBeenCalled();

			dispose.resolve();
			await shutdownPromise;

			expect(order).toEqual(["dispose", "drainInput", "stop"]);
		},
	);
});
