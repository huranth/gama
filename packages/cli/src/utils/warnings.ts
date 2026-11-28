// WARNINGS --------------------------------------------------------------------

// silence warnings

function ignoreWarning(): void {}

// mute warnings

export function muteProcessWarnings(): void {
	process.emitWarning = ignoreWarning as typeof process.emitWarning;
}
