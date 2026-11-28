// PLATFORM --------------------------------------------------------------------

// command

export function commandForPlatform(command) {
	return process.platform === "win32" ? `${command}.cmd` : command;
}
