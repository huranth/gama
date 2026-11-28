// STATS -----------------------------------------------------------------------

// average

export function average(values: readonly number[]): number | null {
	return values.length === 0
		? null
		: values.reduce((total, value) => total + value, 0) / values.length;
}

// median

export function median(values: readonly number[]): number | null {
	if (values.length === 0) return null;
	const ordered = [...values].sort((left, right) => left - right);
	return ordered[Math.floor(ordered.length / 2)]!;
}

// range

export function range(
	values: readonly number[],
): readonly [number, number] | null {
	return values.length === 0
		? null
		: [Math.min(...values), Math.max(...values)];
}
