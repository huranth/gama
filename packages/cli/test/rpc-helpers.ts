// RPC HELPERS -----------------------------------------------------------------

import { vi } from "vitest";
import type { SessionRuntime } from "../src/core/session/runtime.ts";
import type { Harness } from "./suite/harness.ts";

// TYPES -----------------------------------------------------------------------

type NodeListener = Parameters<typeof process.on>[1];

export type ListenerSnapshot = {
	stdinEnd: NodeListener[];
	signals: Map<NodeJS.Signals, NodeListener[]>;
};

// LISTENERS -------------------------------------------------------------------

// take snapshot

export function takeListenerSnapshot(): ListenerSnapshot {
	const signals: NodeJS.Signals[] =
		process.platform === "win32" ? ["SIGTERM"] : ["SIGTERM", "SIGHUP"];

	return {
		stdinEnd: process.stdin.listeners("end") as NodeListener[],
		signals: new Map(
			signals.map((signal) => [
				signal,
				process.listeners(signal) as NodeListener[],
			]),
		),
	};
}

// restore

export function restoreListeners(snapshot: ListenerSnapshot): void {
	for (const listener of process.stdin.listeners("end") as NodeListener[]) {
		if (!snapshot.stdinEnd.includes(listener)) {
			process.stdin.off("end", listener);
		}
	}

	for (const [signal, previousListeners] of snapshot.signals) {
		for (const listener of process.listeners(signal) as NodeListener[]) {
			if (!previousListeners.includes(listener)) {
				process.off(signal, listener);
			}
		}
	}
}

// OUTPUT ----------------------------------------------------------------------

// parse lines

export function parseOutputLines(
	lines: string[],
): Array<Record<string, unknown>> {
	return lines
		.flatMap((line) => line.split("\n"))
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

// RUNTIME ---------------------------------------------------------------------

// host

export function createRuntimeHost(harness: Harness): SessionRuntime {
	return {
		session: harness.session,
		newSession: vi.fn(async () => ({ cancelled: true })),
		switchSession: vi.fn(async () => ({ cancelled: true })),
		fork: vi.fn(async () => ({ cancelled: true, selectedText: "" })),
		dispose: vi.fn(async () => {}),
		setRebindSession: vi.fn(),
	} as unknown as SessionRuntime;
}
