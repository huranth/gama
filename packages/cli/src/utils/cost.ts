// COST ------------------------------------------------------------------------

export const COST_DISPLAY_THRESHOLD = 0.01;

export const COST_DECIMALS = 2;

// format cost

export function formatCost(cost: number): string {
	return cost >= COST_DISPLAY_THRESHOLD
		? cost.toFixed(COST_DECIMALS)
		: cost.toPrecision(COST_DECIMALS);
}
