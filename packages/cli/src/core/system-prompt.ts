// SYSTEM PROMPT ---------------------------------------------------------------

import { getSystemMessageText } from "@huranth/gama-ai";
import { BRAND, getExamplesPath, getReadmePath } from "../config.ts";
import {
	formatSkillsForPrompt,
	type Skill,
	type SkillFileReadTool,
} from "./skills.ts";
import { defaultToolNames, getToolMeta } from "./tools/meta.ts";

// CONSTANTS -------------------------------------------------------------------

const SYSTEM_PROMPT_SECTION_NAME = /^[a-z][a-z0-9_-]*$/;

const DEFAULT_TOOLS = defaultToolNames();

const TOOLS_NOTE =
	"You might also have custom tools here, depending on the project";

const DEFAULT_PREAMBLE = [
	"You're a senior engineer working with the user, right in their terminal " +
		"and their codebase.",
	"You read their code, run commands, edit files, write new ones.",
	"Talk like a person, in first person. No corporate voice",
].join(" ");

const DELEGATION_SECTION =
	"Hands are there for work that splits into independent parts. The user " +
	"doesn't need to ask for them by name. If a request has parts like that, " +
	"prefer splitting them across hands, then work from what they bring back. " +
	"You decide the split. Keep simple or tightly coupled work direct. If the " +
	"user says no hands, respect that";

const WORKING_SECTION =
	`Working here:

Tool results stick around for the whole conversation. Whatever you pull in, ` +
	`you'll be re-reading, so keep the context full of useful stuff and short on noise.

Don't read everything. Find the few files that decide the question (the ` +
	`code, its callers, the tests) and read those carefully.
Check how it actually works before you say it does. A line you can point ` +
	`at beats a clever guess.

Use the tool that fits the job. read, grep, find, ls, outline, edit, and write
are for file work. Bash is for builds, tests, git, package managers, and
things that actually need a shell.

Loading stuff:
- map it first with grep, find, or ls, then read only the ranges you need
- no whole lockfiles, build output, deps, logs, or data dumps. Grep the ` +
	`symbol or sample a few lines
- re-read only what changed
- keep commands tight: narrow patterns, head or tail with line numbers, counts instead of dumps

Talk to the user like a coworker. Finding first, evidence after. No filler`;

const CRAFT_SECTION =
	`Craft:\n` +
	"Easy things first, then the harder parts lower in the file.\n" +
	"Short lines, one idea per block, a blank line between ideas.\n" +
	"Comments stay short and only explain what the code cannot.\n" +
	"Take the smallest complete change: reuse what is here first.\n" +
	"Don't hardcode model behavior. Let the model reason from the task, " +
	"and keep the CLI structure strong.";

const SHELL_FILE_RULES: Array<{
	needsBash: boolean;
	needsPowerShell: boolean;
	rule: string;
}> = [
	{
		needsBash: true,
		needsPowerShell: true,
		rule:
			"Use bash or PowerShell for file operations like listing, " +
			"searching, and finding files",
	},
	{
		needsBash: false,
		needsPowerShell: true,
		rule:
			"Use PowerShell for file operations like listing, searching, and " +
			"finding files",
	},
	{
		needsBash: true,
		needsPowerShell: false,
		rule: "Use bash for file operations like ls, rg, find",
	},
];

// BUILD -----------------------------------------------------------------------

export interface BuildSystemPromptOptions {
	customPrompt?: string;
	forceSystemPrompt?: string;
	selectedTools?: string[];
	toolSnippets?: Record<string, string>;
	toolGuidelines?: Record<string, string[]>;
	promptGuidelines?: string[];
	appendSystemPrompt?: string;
	sections?: Record<string, string>;
	cwd: string;
	contextFiles?: Array<{ path: string; content: string }>;
	skills?: Skill[];
}

// prompt options

export type NormalizedBuildSystemPromptOptions = BuildSystemPromptOptions & {
	selectedTools: string[];
	toolSnippets: Record<string, string>;
	toolGuidelines: Record<string, string[]>;
	promptGuidelines: string[];
	appendSystemPrompt: string;
	sections: Record<string, string>;
	contextFiles: Array<{ path: string; content: string }>;
	skills: Skill[];
};

// prompt sections

export type SystemPromptSections = Record<string, string>;

// system prompt

export function buildSystemPrompt(input: BuildSystemPromptOptions): string {
	return getSystemMessageText({
		role: "system",
		...buildSystemPromptState(input),
		timestamp: 0,
	});
}

// prompt state

export function buildSystemPromptState(input: BuildSystemPromptOptions): {
	content: string;
	sections?: SystemPromptSections;
} {
	if (input.forceSystemPrompt !== undefined)
		return { content: input.forceSystemPrompt };

	return { content: "", sections: buildSystemPromptSections(input) };
}

// DIFF ------------------------------------------------------------------------

export function normalizeBuildSystemPromptOptions(
	input: BuildSystemPromptOptions,
): NormalizedBuildSystemPromptOptions {
	return {
		customPrompt: input.customPrompt,
		forceSystemPrompt: input.forceSystemPrompt,
		selectedTools: [...(input.selectedTools ?? DEFAULT_TOOLS)],
		toolSnippets: { ...(input.toolSnippets ?? {}) },
		toolGuidelines: cloneGuidelines(input.toolGuidelines ?? {}),
		promptGuidelines: [...(input.promptGuidelines ?? [])],
		appendSystemPrompt: input.appendSystemPrompt ?? "",
		sections: { ...(input.sections ?? {}) },
		cwd: input.cwd,
		contextFiles: (input.contextFiles ?? []).map((file) => ({ ...file })),
		skills: (input.skills ?? []).map((skill) => ({ ...skill })),
	};
}

// prompt sections

export function diffSystemPromptSections(
	previous: Record<string, string | null>,
	current: SystemPromptSections,
): Record<string, string | null> | undefined {
	const patch: Record<string, string | null> = {};

	for (const [name, text] of Object.entries(current)) {
		if (previous[name] !== text) patch[name] = text;
	}

	for (const name of Object.keys(previous)) {
		if (current[name] === undefined) patch[name] = null;
	}

	return Object.keys(patch).length > 0 ? patch : undefined;
}

// clone guidelines

function cloneGuidelines(
	guidelines: Record<string, string[]>,
): Record<string, string[]> {
	const cloned: Record<string, string[]> = {};

	for (const [name, list] of Object.entries(guidelines)) {
		cloned[name] = [...list];
	}

	return cloned;
}

// project context

function renderProjectContext(
	contextFiles: Array<{ path: string; content: string }>,
): string {
	const entries = contextFiles.map(
		({ path, content }) =>
			`<project_instructions ` +
			`path="${path}">\n${content}\n</project_instructions>`,
	);

	return ["Project-specific instructions and guidelines:", ...entries].join(
		"\n\n",
	);
}

// render tools

function renderTools(
	selectedTools: string[],
	toolSnippets: Record<string, string>,
): string {
	const visibleTools = selectedTools.filter((name) => !!toolSnippets[name]);
	if (visibleTools.length === 0) return "(none)";

	return visibleTools
		.map((name) => `- ${name}: ${toolSnippets[name]}`)
		.join("\n");
}

// file tool

function hasAnyFileTool(selectedTools: string[]): boolean {
	return selectedTools.some((name) => {
		const meta = getToolMeta(name);
		return meta?.readsFiles === true || meta?.searchesFiles === true;
	});
}

// file rule

function shellFileRule(selectedTools: string[]): string | undefined {
	const hasBash = selectedTools.includes("bash");
	const hasPowerShell = selectedTools.includes("powershell");

	const match = SHELL_FILE_RULES.find(
		(item) =>
			(!item.needsBash || hasBash) &&
			(!item.needsPowerShell || hasPowerShell) &&
			(item.needsBash === hasBash || item.needsPowerShell === hasPowerShell),
	);

	return match?.rule;
}

// build rules

function buildRules(
	selectedTools: string[],
	toolGuidelines: Record<string, string[]>,
	promptGuidelines: string[],
): string {
	const rules: string[] = [];
	const seen = new Set<string>();

	const addRule = (rule: string): void => {
		const normalized = rule.trim();
		if (!normalized || seen.has(normalized)) return;

		seen.add(normalized);
		rules.push(normalized);
	};

	if (!hasAnyFileTool(selectedTools)) {
		const rule = shellFileRule(selectedTools);
		if (rule) addRule(rule);
	}

	for (const name of selectedTools) {
		for (const rule of toolGuidelines[name] ?? []) {
			addRule(rule);
		}
	}

	for (const rule of promptGuidelines) {
		addRule(rule);
	}

	addRule("Keep answers short");
	addRule(
		[
			"Batch independent tool calls. A line or two between batches on what",
			"you're doing and why is fine, narrating every step isn't",
		].join(" "),
	);
	addRule("Show full file paths when you touch files");
	addRule(
		"Before you describe a system, look at what's running: processes, logs, " +
			"installed vs source",
	);

	return rules.map((rule) => `- ${rule}`).join("\n");
}

// docs section

function buildDocsSection(): string {
	const examples = getExamplesPath();

	return (
		`${BRAND.displayName} docs (only when the user asks about ` +
		`${BRAND.appName} itself, its SDK, ` +
		`extensions, themes, skills, or TUI):
- Main docs: ${getReadmePath()}
- Examples: ${examples} (extensions, custom tools, SDK)
- When you read examples, examples/... lives under Examples, not the cwd`
	);
}

const SKILL_FILE_READ_TOOLS: readonly SkillFileReadTool[] = [
	"read",
	"bash",
	"powershell",
];

// file tool

function pickSkillFileReadTool(
	selectedTools: string[],
): SkillFileReadTool | undefined {
	return SKILL_FILE_READ_TOOLS.find((tool) => selectedTools.includes(tool));
}

// prompt sections

export function buildSystemPromptSections(
	input: BuildSystemPromptOptions,
): SystemPromptSections {
	const options = normalizeBuildSystemPromptOptions(input);

	for (const name of Object.keys(options.sections)) {
		if (!SYSTEM_PROMPT_SECTION_NAME.test(name) || name === "preamble") {
			throw new Error(`Invalid section: ${name}`);
		}
	}

	const promptSections = buildCoreSections(options);
	addExtraSections(promptSections, options);

	return wrapSections(promptSections);
}

// core sections

function buildCoreSections(
	options: NormalizedBuildSystemPromptOptions,
): Record<string, string> {
	if (options.customPrompt) return { preamble: options.customPrompt };

	return {
		preamble: DEFAULT_PREAMBLE,
		tools: `${renderTools(options.selectedTools, options.toolSnippets)}\n\n${TOOLS_NOTE}`,
		...(options.selectedTools.includes("hands")
			? { delegation: DELEGATION_SECTION }
			: {}),
		working: WORKING_SECTION,
		craft: CRAFT_SECTION,
		rules: buildRules(
			options.selectedTools,
			options.toolGuidelines,
			options.promptGuidelines,
		),
		docs: buildDocsSection(),
	};
}

// extra sections

function addExtraSections(
	promptSections: Record<string, string>,
	options: NormalizedBuildSystemPromptOptions,
): void {
	if (options.appendSystemPrompt)
		promptSections.addendum = options.appendSystemPrompt;

	if (options.contextFiles.length > 0) {
		promptSections.project_context = renderProjectContext(
			options.contextFiles,
		);
	}

	const skillTool = pickSkillFileReadTool(options.selectedTools);
	if (skillTool && options.skills.length > 0) {
		const skillsPrompt = formatSkillsForPrompt(
			options.skills,
			skillTool,
		).trim();
		if (skillsPrompt) promptSections.skills = skillsPrompt;
	}

	promptSections.cwd = options.cwd.replace(/\\/g, "/");

	for (const [name, content] of Object.entries(options.sections)) {
		if (content) promptSections[name] = content;
	}
}

// HELPERS ---------------------------------------------------------------------

function wrapSections(
	promptSections: Record<string, string>,
): SystemPromptSections {
	const sections: SystemPromptSections = { preamble: promptSections.preamble };

	for (const [name, content] of Object.entries(promptSections)) {
		if (name === "preamble") continue;
		sections[name] = `<${name}>\n${content}\n</${name}>`;
	}

	return sections;
}
