// CLAUDE CODE -----------------------------------------------------------------

const VERSION_ENV = "GAMA_CLAUDE_CODE_VERSION";

const DEFAULT_VERSION = "2.1.280";

export const claudeCodeVersion = process.env[VERSION_ENV] ?? DEFAULT_VERSION;

const claudeCodeTools = [
	"Read",
	"Write",
	"Edit",
	"Bash",
	"Grep",
	"Glob",
	"AskUserQuestion",
	"EnterPlanMode",
	"ExitPlanMode",
	"KillShell",
	"NotebookEdit",
	"Skill",
	"Task",
	"TaskOutput",
	"TodoWrite",
	"WebFetch",
	"WebSearch",
];

const toolLookup = new Map(
	claudeCodeTools.map((tool) => [tool.toLowerCase(), tool]),
);

// code name

export function toClaudeCodeName(name: string): string {
	return toolLookup.get(name.toLowerCase()) ?? name;
}
