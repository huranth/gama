// PING ------------------------------------------------------------------------

import { BRAND } from "../config.ts";
import type { SettingsStore } from "./settings.ts";

// env flag

export function isTruthyEnvFlag(value: string | undefined): boolean {
	if (!value) return false;
	return (
		value === "1" ||
		value.toLowerCase() === "true" ||
		value.toLowerCase() === "yes"
	);
}

// telemetry enabled

export function isInstallTelemetryEnabled(
	settingsManager: SettingsStore,
	telemetryEnv: string | undefined = process.env[BRAND.env.telemetry],
): boolean {
	return telemetryEnv !== undefined
		? isTruthyEnvFlag(telemetryEnv)
		: settingsManager.getEnableInstallTelemetry();
}
