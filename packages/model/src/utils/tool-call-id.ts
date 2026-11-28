// TOOL CALL -------------------------------------------------------------------

export const MAX_TOOL_CALL_ID_LENGTH = 64;

// sanitize

export function sanitizeIdCharacters(id: string): string {
	return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

// tool id

export function normalizeToolCallId(id: string): string {
	return sanitizeIdCharacters(id).slice(0, MAX_TOOL_CALL_ID_LENGTH);
}
