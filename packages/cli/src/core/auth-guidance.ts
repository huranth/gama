// AUTH GUIDANCE ---------------------------------------------------------------

export const AUTH_HEADER_REQUIRES_KEY =
	"authHeader requires a resolved API key";

export function formatNoModelsAvailableMessage(): string {
	return "No models, add API key";
}

// selected message

export function formatNoModelSelectedMessage(): string {
	return "No model selected, run /model";
}

// found message

export function formatNoApiKeyFoundMessage(provider: string): string {
	const providerDisplay =
		provider === "unknown" ? "the selected model" : provider;
	return `No API key for ${providerDisplay}`;
}
