// ANSI ------------------------------------------------------------------------

export function stripAnsi(line: string): string {
	return line.replace(/\x1b\[[0-9;]*m/g, "");
}
