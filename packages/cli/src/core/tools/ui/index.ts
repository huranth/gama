// UI --------------------------------------------------------------------------

import { stripAnsi } from "../../../utils/ansi.ts";
import { sanitizeBinaryOutput } from "../../../utils/shell.ts";
import type { ToolRenderers } from "../../ext/types.ts";
import type { ToolName } from "../index.ts";
import { createShellRenderers } from "./bash.ts";
import { editRenderers } from "./edit.ts";
import { findRenderers } from "./find.ts";
import { grepRenderers } from "./grep.ts";
import { lsRenderers } from "./ls.ts";
import { outlineRenderers } from "./outline.ts";
import { readRenderers } from "./read.ts";
import { webfetchRenderers } from "./web.ts";
import { writeRenderers } from "./write.ts";

export type { ToolRenderers };

export {
	createShellRenderers,
	editRenderers,
	findRenderers,
	grepRenderers,
	outlineRenderers,
	lsRenderers,
	readRenderers,
	webfetchRenderers,
	writeRenderers,
};

// tool renderers

export function createAllToolRenderers(): Record<ToolName, ToolRenderers> {
	return {
		read: readRenderers,
		bash: createShellRenderers("$"),
		powershell: createShellRenderers("PS>"),
		edit: editRenderers,
		write: writeRenderers,
		grep: grepRenderers,
		find: findRenderers,
		ls: lsRenderers,
		outline: outlineRenderers,
		fetch: webfetchRenderers,
	};
}

const ALL_RENDERERS = createAllToolRenderers();

// display args

function sanitizeDisplayArgs<T>(value: T): T {
	if (typeof value === "string")
		return sanitizeBinaryOutput(stripAnsi(value)) as T;
	if (Array.isArray(value)) return value.map(sanitizeDisplayArgs) as T;
	if (value && typeof value === "object") {
		const result: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value)) {
			result[key] = sanitizeDisplayArgs(entry);
		}
		return result as T;
	}

	return value;
}

// in renderers

export function withBuiltInRenderers<TDefinition extends ToolRenderers>(
	toolName: string,
	definition: TDefinition | undefined,
): TDefinition | ToolRenderers | undefined {
	const builtIn = ALL_RENDERERS[toolName as ToolName];
	const renderCall = definition?.renderCall ?? builtIn?.renderCall;
	if (!renderCall) return definition ?? builtIn;

	return {
		...builtIn,
		...definition,
		renderCall: (args, theme, context) =>
			renderCall(
				toolName === "edit" ? args : sanitizeDisplayArgs(args),
				theme,
				context,
			),
		renderResult: definition?.renderResult ?? builtIn?.renderResult,
	};
}
