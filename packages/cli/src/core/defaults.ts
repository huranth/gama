// DEFAULTS --------------------------------------------------------------------

import type { ThinkingLevel } from "@huranth/gama-agent-core";
import type { ThinkingLevelMap } from "@huranth/gama-ai";

// level preset

export interface ReasoningLevelPreset {
	tier: ThinkingLevel;
	name: string;
	hint: string;
}

export const DEFAULT_THINKING_LEVEL: ThinkingLevel = "medium";

export const REASONING_LEVELS: readonly ReasoningLevelPreset[] = [
	{ tier: "off", name: "parked", hint: "Reasoning off, one-shot responses" },
	{
		tier: "minimal",
		name: "idling",
		hint: "Quick thought when needed",
	},
	{
		tier: "low",
		name: "cruising",
		hint: "Coasting on autopilot, light reasoning",
	},
	{ tier: "medium", name: "steady", hint: "Balanced pace, standard mode" },
	{
		tier: "high",
		name: "pushing",
		hint: "Leaning on it, deliberate reasoning",
	},
	{
		tier: "xhigh",
		name: "overdrive",
		hint: "Extra gear, extended deliberation",
	},
	{
		tier: "max",
		name: "redline",
		hint: "Full throttle, maximum deliberation",
	},
];

export const THINKING_LEVEL_OPTIONS: readonly ThinkingLevel[] =
	REASONING_LEVELS.map((level) => level.tier);

// level map

export function mapThinkingLevels(
	value: (level: ThinkingLevel) => string | null | undefined,
): ThinkingLevelMap {
	const map: ThinkingLevelMap = {};
	for (const level of THINKING_LEVEL_OPTIONS) {
		const mapped = value(level);
		if (mapped !== undefined) map[level] = mapped;
	}
	return map;
}

export const THINKING_DESCRIPTIONS: Record<ThinkingLevel, string> = {
	off: "No reasoning",
	minimal: "Very brief reasoning (~1k tokens)",
	low: "Light reasoning (~2k tokens)",
	medium: "Moderate reasoning (~8k tokens)",
	high: "Deep reasoning (~16k tokens)",
	xhigh: "Extra-high reasoning (~32k tokens)",
	max: "Maximum reasoning",
};

// level name

export function reasoningLevelName(tier: string): string {
	return REASONING_LEVELS.find((level) => level.tier === tier)?.name ?? tier;
}

// level tier

export function reasoningLevelTier(name: string): ThinkingLevel | undefined {
	const entry = REASONING_LEVELS.find(
		(level) => level.name.toLowerCase() === name.toLowerCase().trim(),
	);
	return entry?.tier;
}
