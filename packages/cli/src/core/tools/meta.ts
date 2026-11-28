// META ------------------------------------------------------------------------

// TYPES -----------------------------------------------------------------------

export type ToolKind = "reading" | "editing" | "running" | "working";

// target kind

export type ToolTargetKind = "path" | "url" | "query" | "command";

// tool target

export interface ToolTarget {
	args: readonly string[];
	kind: ToolTargetKind;
}

// tool meta

export interface ToolMeta {
	name: string;
	kind: ToolKind;
	verbs: { running: string; done: string };
	createdVerbs?: { running: string; done: string };
	overwriteVerbs?: { running: string; done: string };
	target?: ToolTarget;
	fileOp?: "read" | "write" | "edit";
	readsFiles?: boolean;
	searchesFiles?: boolean;
	shell?: boolean;
	web?: boolean;
	capturesCommand?: boolean;
	capturesAnswer?: boolean;
	silent?: boolean;
	readOnly?: boolean;
	coding?: boolean;
	defaultActive?: boolean;
	aggregate?: boolean;
}

// REGISTRY --------------------------------------------------------------------

export const BUILTIN_TOOL_META = {
	read: {
		name: "read",
		kind: "reading",
		verbs: { running: "reading", done: "read" },
		target: { args: ["path", "file_path"], kind: "path" },
		fileOp: "read",
		readsFiles: true,
		silent: true,
		readOnly: true,
		coding: true,
		defaultActive: true,
	},
	grep: {
		name: "grep",
		kind: "reading",
		verbs: { running: "searching", done: "search" },
		target: { args: ["pattern", "query"], kind: "query" },
		searchesFiles: true,
		silent: true,
		readOnly: true,
		coding: true,
		defaultActive: true,
	},
	find: {
		name: "find",
		kind: "reading",
		verbs: { running: "searching", done: "search" },
		target: { args: ["pattern", "query"], kind: "query" },
		searchesFiles: true,
		silent: true,
		readOnly: true,
		coding: true,
		defaultActive: true,
	},
	ls: {
		name: "ls",
		kind: "reading",
		verbs: { running: "listing", done: "list" },
		target: { args: ["path"], kind: "path" },
		searchesFiles: true,
		silent: true,
		readOnly: true,
		coding: true,
		defaultActive: true,
	},
	outline: {
		name: "outline",
		kind: "reading",
		verbs: { running: "outlining", done: "outline" },
		target: { args: ["path", "file_path"], kind: "path" },
		readsFiles: true,
		silent: true,
		readOnly: true,
		coding: true,
		defaultActive: true,
	},
	bash: {
		name: "bash",
		kind: "running",
		verbs: { running: "running", done: "bash" },
		target: { args: ["command"], kind: "command" },
		shell: true,
		capturesCommand: true,
		silent: true,
		coding: true,
		defaultActive: true,
	},
	powershell: {
		name: "powershell",
		kind: "running",
		verbs: { running: "running", done: "powershell" },
		target: { args: ["command"], kind: "command" },
		shell: true,
		capturesCommand: true,
		silent: true,
		defaultActive: false,
	},
	edit: {
		name: "edit",
		kind: "editing",
		verbs: { running: "editing", done: "edit" },
		target: { args: ["path", "file_path"], kind: "path" },
		fileOp: "edit",
		readOnly: false,
		coding: true,
		defaultActive: true,
	},
	write: {
		name: "write",
		kind: "editing",
		verbs: { running: "writing", done: "write" },
		createdVerbs: { running: "writing", done: "create" },
		overwriteVerbs: { running: "editing", done: "edit" },
		target: { args: ["path", "file_path"], kind: "path" },
		fileOp: "write",
		readOnly: false,
		coding: true,
		defaultActive: true,
	},
	fetch: {
		name: "fetch",
		kind: "reading",
		verbs: { running: "fetching", done: "fetch" },
		target: { args: ["url"], kind: "url" },
		web: true,
		silent: false,
		readOnly: true,
		defaultActive: true,
	},
} as const satisfies Record<string, ToolMeta>;

// tool name

export type BuiltinToolName = keyof typeof BUILTIN_TOOL_META;

// STATE -----------------------------------------------------------------------

const BUILTIN_NAMES = Object.keys(BUILTIN_TOOL_META) as BuiltinToolName[];

const overrides = new Map<string, ToolMeta>();

// API -------------------------------------------------------------------------

export function registerToolMeta(meta: ToolMeta): void {
	overrides.set(meta.name, meta);
}

// tool meta

export function getToolMeta(name: string): ToolMeta | undefined {
	const override = overrides.get(name);
	if (override) return override;
	if (!Object.hasOwn(BUILTIN_TOOL_META, name)) return undefined;

	return BUILTIN_TOOL_META[name as BuiltinToolName];
}

// SELECTORS -------------------------------------------------------------------

export function builtinToolNames(keep?: (meta: ToolMeta) => boolean): string[] {
	const names = BUILTIN_NAMES.filter((name) => {
		const meta = BUILTIN_TOOL_META[name];
		return keep ? keep(meta) : true;
	});
	return names;
}

// default tools

export function defaultToolNames(): string[] {
	return builtinToolNames((meta) => meta.defaultActive === true);
}

// coding tools

export function codingToolNames(): string[] {
	return builtinToolNames((meta) => meta.coding === true);
}

// read-only tools

export function readOnlyToolNames(): string[] {
	return builtinToolNames((meta) => meta.readOnly === true);
}

// ARGS ------------------------------------------------------------------------

export function targetArg(
	args: Record<string, unknown>,
	target: ToolTarget | undefined,
): string | undefined {
	if (!target) return undefined;

	for (const name of target.args) {
		const value = args[name];
		if (typeof value === "string" && value) return value;
	}

	return undefined;
}
