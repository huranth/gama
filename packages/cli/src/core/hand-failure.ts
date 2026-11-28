// HAND FAILURE ----------------------------------------------------------------

import { formatNotice } from "./notices.ts";

export const HAND_START_NEXT =
	'Retry action "start" with the same typed hands. If it fails again, start ' +
	"fewer hands at once";

export const HAND_RUN_NEXT =
	'Use action "talk" to ask for the missing fact, or start a new hand with a ' +
	"narrower input";

// hand failure

export function formatHandFailure(
	reason: string | undefined,
	next: string = HAND_RUN_NEXT,
): string {
	const detail = formatNotice(reason ?? "");
	return `Reason: ${detail}\nNext: ${next}`;
}

// hand error

export function formatHandError(reason: string | undefined): string {
	return formatNotice(reason ?? "");
}

// error body

export function formatHandErrorBody(text: string | undefined): string {
	const clean = (text ?? "").replace(/\r\n?/g, "\n").trim();
	const reason = clean.match(/(?:^|\n)Reason:\s*([^\n]+)/i)?.[1];

	return formatHandError(reason ?? clean);
}

// failure next

export function handFailureNext(action: string | undefined): string {
	if (action === "start") return HAND_START_NEXT;
	if (action === "wait" || action === "read" || action === "talk")
		return HAND_RUN_NEXT;
	return "Retry the action with valid parameters";
}
