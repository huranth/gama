// RECORD STATE ----------------------------------------------------------------

import { idFromNumber } from "../ids.ts";
import type {
	DocumentCreate,
	DocumentPoint,
	DocumentRecord,
	Id,
} from "../types.ts";

// mint id

export function mintId<I extends Id<string>>(nextId: number): I {
	if (!Number.isSafeInteger(nextId)) throw new Error("ID exhausted");

	return idFromNumber<I>(nextId);
}

// alive

export function isAliveAt(record: DocumentRecord, at: DocumentPoint): boolean {
	if (at === "current") return record.retiredAt === undefined;
	return (
		record.createdAt <= at &&
		(record.retiredAt === undefined || at < record.retiredAt)
	);
}

// current only

export function isCurrentOnly(
	record: DocumentRecord | DocumentCreate,
): boolean {
	return record.scope.kind !== "conversation" || record.history === "latest";
}
