// 5080 SIGNAL -----------------------------------------------------------------

import { rmSync } from "node:fs";
import chalk from "chalk";
import { afterEach, describe, expect, test, vi } from "vitest";
import { APP_NAME } from "../../../src/config.ts";
import type { SessionStore } from "../../../src/core/sessions.ts";
import { TermApp } from "../../../src/term/app.ts";
import { createTempFile, setStdoutIsTTY } from "../../test-helpers.ts";

// TYPES -----------------------------------------------------------------------

type ShutdownThis = {
	isShuttingDown: boolean;
	unregisterSignalHandlers: () => void;
	runtimeHost: { dispose: () => Promise<void> };
	ui: { terminal: { drainInput: (ms: number) => Promise<void> } };
	themeController: { disableAutoSync: () => void };
	stop: () => void;
	sessionManager: SessionStore;
};

// prototype shutdown

type InteractiveModePrototypeWithShutdown = {
	shutdown(
		this: ShutdownThis,
		options?: { fromSignal?: boolean },
	): Promise<void>;
};

// CONSTANTS -------------------------------------------------------------------

const interactiveModePrototype = TermApp.prototype as unknown;
const tempDirs: string[] = [];
const originalStdoutIsTTY = Object.getOwnPropertyDescriptor(
	process.stdout,
	"isTTY",
);

// exit error

class ProcessExitError extends Error {}

// session manager

function createSessionManager(
	options: { sessionFile?: string } = {},
): SessionStore {
	return {
		isPersisted: () => options.sessionFile !== undefined,
		getSessionFile: () => options.sessionFile,
		getSessionId: () => "test-session",
		getSessionDir: () => "/tmp/gama-sessions",
		usesDefaultSessionDir: () => true,
	} as unknown as SessionStore;
}

// temp file

function createSessionFile(): string {
	const { file, dir } = createTempFile("gama-shutdown-resume-hint-");
	tempDirs.push(dir);
	return file;
}

// stdout tty

// stdout tty

function restoreStdoutIsTTY(): void {
	if (originalStdoutIsTTY) {
		Object.defineProperty(process.stdout, "isTTY", originalStdoutIsTTY);
	} else {
		Reflect.deleteProperty(process.stdout, "isTTY");
	}
}

// create context

function createContext(
	order: string[],
	sessionManager = createSessionManager(),
): ShutdownThis {
	return {
		isShuttingDown: false,
		unregisterSignalHandlers: vi.fn(),
		runtimeHost: {
			dispose: vi.fn(async () => {
				order.push("dispose");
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
		sessionManager,
	};
}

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

describe("TermApp.shutdown ordering (#5080)", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		restoreStdoutIsTTY();
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test(
		"signal-triggered shutdown emits session_shutdown before terminal " +
			"writes",
		async () => {
			vi.spyOn(process, "exit").mockImplementation((() => {
				throw new ProcessExitError();
			}) as typeof process.exit);
			const order: string[] = [];
			const context = createContext(order);

			await callShutdown(context, { fromSignal: true });

			expect(order).toEqual(["dispose", "drainInput", "stop"]);
			expect(context.isShuttingDown).toBe(true);
		},
	);

	test(
		"interactive quit stops the TUI " + "before emitting session_shutdown",
		async () => {
			vi.spyOn(process, "exit").mockImplementation((() => {
				throw new ProcessExitError();
			}) as typeof process.exit);
			const order: string[] = [];
			const context = createContext(order);

			await callShutdown(context);

			expect(order).toEqual(["drainInput", "stop", "dispose"]);
		},
	);

	test(
		"interactive quit prints a resume " + "hint for persisted sessions",
		async () => {
			vi.spyOn(process, "exit").mockImplementation((() => {
				throw new ProcessExitError();
			}) as typeof process.exit);
			const stdoutWrite = vi
				.spyOn(process.stdout, "write")
				.mockImplementation((() => true) as typeof process.stdout.write);
			setStdoutIsTTY(true);
			const order: string[] = [];
			const context = createContext(
				order,
				createSessionManager({ sessionFile: createSessionFile() }),
			);

			await callShutdown(context);

			expect(order).toEqual(["drainInput", "stop", "dispose"]);
			expect(stdoutWrite).toHaveBeenCalledWith(
				`${chalk.dim("To resume this session:")} ${APP_NAME} --session ` +
					`test-session\n`,
			);
		},
	);

	test("signal-triggered shutdown does not print a resume hint", async () => {
		vi.spyOn(process, "exit").mockImplementation((() => {
			throw new ProcessExitError();
		}) as typeof process.exit);
		const stdoutWrite = vi
			.spyOn(process.stdout, "write")
			.mockImplementation((() => true) as typeof process.stdout.write);
		setStdoutIsTTY(true);
		const order: string[] = [];
		const context = createContext(
			order,
			createSessionManager({ sessionFile: createSessionFile() }),
		);

		await callShutdown(context, { fromSignal: true });

		for (const call of stdoutWrite.mock.calls) {
			expect(call[0]).not.toContain("To resume this session:");
		}
	});

	test("re-entrant shutdown is a no-op", async () => {
		vi.spyOn(process, "exit").mockImplementation((() => {
			throw new ProcessExitError();
		}) as typeof process.exit);
		const order: string[] = [];
		const context = createContext(order);
		context.isShuttingDown = true;

		await callShutdown(context, { fromSignal: true });

		expect(order).toEqual([]);
		expect(context.runtimeHost.dispose).not.toHaveBeenCalled();
	});
});
