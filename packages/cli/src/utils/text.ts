// TEXT ------------------------------------------------------------------------

import { splitBom } from "@huranth/gama-ai/utils/edit-match";

// strip bom

export function stripBom(content: string): string {
	return splitBom(content).text;
}

// capitalize

export function capitalize(value: string): string {
	return value.replace(/^./, (letter) => letter.toUpperCase());
}

// split lines

export function splitLines(text: string): string[] {
	const lines = text
		.split("\n")
		.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));

	if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();

	return lines;
}
