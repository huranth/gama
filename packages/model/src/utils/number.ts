// NUMBER ----------------------------------------------------------------------

// checks ----------------------------------------------------------------------

// positive

export function isPositive(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

// convert ---------------------------------------------------------------------

// positive number

export function positiveNumber(value: unknown): number | undefined {
	return isPositive(value) ? value : undefined;
}
