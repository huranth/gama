// REVISION VALIDATOR ----------------------------------------------------------

import { isJsonContainer } from "../json.ts";
import type { JsonValue } from "../types.ts";

// GUARDS ----------------------------------------------------------------------

// assert primitive

function assertPrimitive(value: unknown): null | boolean | number | string {
	if (
		value === null ||
		typeof value === "string" ||
		typeof value === "boolean"
	)
		return value;
	if (typeof value === "number" && Number.isFinite(value)) return value;
	throw new TypeError("Replicated state values must be strict JSON");
}

// plain object

function assertPlainObject(value: object): void {
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) {
		throw new TypeError(
			"Replicated state containers must be plain objects or arrays",
		);
	}
}

// dense array

function assertDenseArray(value: readonly unknown[]): void {
	if (Object.getPrototypeOf(value) !== Array.prototype) {
		throw new TypeError("Replicated state arrays must be plain arrays");
	}
	const keys = Reflect.ownKeys(value);
	if (
		keys.length !== value.length + 1 ||
		keys.some((key) => typeof key !== "string")
	) {
		throw new TypeError(
			"Replicated state arrays must be dense and contain only indexed " +
				"entries",
		);
	}
	for (let index = 0; index < value.length; index++) {
		const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
		if (
			descriptor === undefined ||
			!descriptor.enumerable ||
			!("value" in descriptor) ||
			descriptor.value === undefined
		) {
			throw new TypeError(
				"Replicated state arrays must contain enumerable indexed data " +
					"properties with defined values",
			);
		}
	}
}

// revision validator

export class JsonRevisionValidator {
	validate<T extends JsonValue>(value: T): T {
		return this.#validate(
			value,
			new Set<object>(),
			new WeakSet<object>(),
		) as T;
	}

	#validate(
		value: JsonValue,
		ancestors: Set<object>,
		finished: WeakSet<object>,
	): JsonValue {
		if (!isJsonContainer(value)) return assertPrimitive(value);

		if (finished.has(value)) return value;

		if (ancestors.has(value))
			throw new TypeError("Replicated state cannot contain cycles");
		ancestors.add(value);

		try {
			if (Array.isArray(value)) {
				assertDenseArray(value);
				for (let index = 0; index < value.length; index++)
					this.#validate(value[index]!, ancestors, finished);
			} else {
				assertPlainObject(value);

				for (const key of Reflect.ownKeys(value)) {
					if (typeof key === "symbol")
						throw new TypeError(
							"Replicated state cannot contain symbol properties",
						);
					const descriptor = Object.getOwnPropertyDescriptor(value, key);
					if (
						descriptor === undefined ||
						!descriptor.enumerable ||
						!("value" in descriptor)
					) {
						throw new TypeError(
							"Replicated state objects must contain enumerable data " +
								"properties",
						);
					}
					this.#validate(
						descriptor.value as JsonValue,
						ancestors,
						finished,
					);
				}
			}
			finished.add(value);
			return value;
		} finally {
			ancestors.delete(value);
		}
	}
}
