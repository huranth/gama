// OPENAI PRICING --------------------------------------------------------------

import type { ResponseCreateParamsStreaming } from "openai/resources/responses/responses.js";
import type { Model, Usage } from "../types.ts";

// service tier

type ServiceTier = ResponseCreateParamsStreaming["service_tier"];

export const DEFAULT_PRIORITY_MULTIPLIER = 2;

const FLEX_MULTIPLIER = 0.5;

const NO_MULTIPLIER = 1;

// pricing options

type PricingOptions = {
	fastIsPriority: boolean;
};

// pricing model

type PricingModel = Model<"openai-responses"> | Model<"openai-codex-responses">;

// multiplier

function serviceTierMultiplier(
	model: PricingModel,
	serviceTier: ServiceTier | undefined,
	options: PricingOptions,
): number {
	switch (serviceTier) {
		case "flex":
			return FLEX_MULTIPLIER;
		case "priority":
			return (
				model.compat?.priorityServiceTierMultiplier ??
				DEFAULT_PRIORITY_MULTIPLIER
			);
		case "fast":
			return options.fastIsPriority
				? (model.compat?.priorityServiceTierMultiplier ??
						DEFAULT_PRIORITY_MULTIPLIER)
				: NO_MULTIPLIER;
		default:
			return NO_MULTIPLIER;
	}
}

// tier pricing

export function applyServiceTierPricing(
	usage: Usage,
	serviceTier: ServiceTier | undefined,
	model: PricingModel,
	options: PricingOptions,
): void {
	const multiplier = serviceTierMultiplier(model, serviceTier, options);
	if (multiplier === NO_MULTIPLIER) return;

	usage.cost.input *= multiplier;
	usage.cost.output *= multiplier;
	usage.cost.cacheRead *= multiplier;
	usage.cost.cacheWrite *= multiplier;
	usage.cost.total =
		usage.cost.input +
		usage.cost.output +
		usage.cost.cacheRead +
		usage.cost.cacheWrite;
}
