// SHARED ----------------------------------------------------------------------

// units -----------------------------------------------------------------------

export const MiB = 1024 * 1024;

// rows ------------------------------------------------------------------------

// row

export type Row = { id: number; value: number; payload: string };

// document

export type Document = { rows: Row[] };

// fixture

export function fixture(count: number): Document {
	return {
		rows: Array.from({ length: count }, (_, id) => ({
			id,
			value: id,
			payload: `row-${id}`,
		})),
	};
}

// clone -----------------------------------------------------------------------

// clone trusted

export function cloneTrusted<T>(value: T): T {
	if (value === null || typeof value !== "object") return value;
	if (Array.isArray(value))
		return value.map((child) => cloneTrusted(child)) as T;
	const result = Object.create(Object.getPrototypeOf(value)) as Record<
		string,
		unknown
	>;
	for (const key of Object.keys(value)) {
		Object.defineProperty(result, key, {
			value: cloneTrusted((value as Record<string, unknown>)[key]),
			writable: true,
			enumerable: true,
			configurable: true,
		});
	}
	return result as T;
}
