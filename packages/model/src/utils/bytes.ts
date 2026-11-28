// BYTES -----------------------------------------------------------------------

// CONSTANTS -------------------------------------------------------------------

export const BYTES_PER_KB = 1024;

export const BYTES_PER_MB = BYTES_PER_KB * 1024;

// split lines

export function splitLinesForCounting(content: string): string[] {
	if (content.length === 0) return [];

	const lines = content.split("\n");

	if (content.endsWith("\n")) lines.pop();

	return lines;
}

// format size

export function formatSize(bytes: number): string {
	if (bytes < BYTES_PER_KB) return `${bytes}B`;
	if (bytes < BYTES_PER_MB) return `${(bytes / BYTES_PER_KB).toFixed(1)}KB`;

	return `${(bytes / BYTES_PER_MB).toFixed(1)}MB`;
}

// starts with

export function startsWith(buffer: Uint8Array, bytes: number[]): boolean {
	if (buffer.length < bytes.length) return false;
	return bytes.every((byte, index) => buffer[index] === byte);
}

// starts ascii

export function startsWithAscii(
	buffer: Uint8Array,
	offset: number,
	text: string,
): boolean {
	if (buffer.length < offset + text.length) return false;
	for (let index = 0; index < text.length; index++) {
		if (buffer[offset + index] !== text.charCodeAt(index)) return false;
	}

	return true;
}
