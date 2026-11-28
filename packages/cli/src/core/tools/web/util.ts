// UTIL ------------------------------------------------------------------------

import { sleep as sleepFor } from "../../../utils/sleep.ts";

export function repairNumber(value: unknown): number | undefined {
	if (typeof value === "number")
		return Number.isFinite(value) ? value : undefined;

	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value.trim());
		return Number.isFinite(parsed) ? parsed : undefined;
	}

	if (Array.isArray(value) && value.length === 1)
		return repairNumber(value[0]);

	return undefined;
}

// sleep

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return sleepFor(ms, signal, "Cancelled");
}
