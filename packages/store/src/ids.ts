// IDS -------------------------------------------------------------------------

import type { Id, Seq } from "./types.ts";

// id number

export function idFromNumber<I extends Id<string>>(value: number): I {
	return value as I;
}

// seq number

export function seqFromNumber(value: number): Seq {
	return value as Seq;
}
