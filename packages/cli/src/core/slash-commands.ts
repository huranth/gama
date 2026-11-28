// SLASH COMMANDS --------------------------------------------------------------

import type { SourceInfo } from "./origin.ts";

// command source

export type SlashCommandSource = "extension" | "prompt" | "skill";

// command info

export interface SlashCommandInfo {
	name: string;
	description?: string;
	source: SlashCommandSource;
	sourceInfo: SourceInfo;
}

// slash command

export interface BuiltinSlashCommand {
	name: string;
	description: string;
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<BuiltinSlashCommand> = [
	{ name: "s", description: "Send now, or set default" },
	{
		name: "q",
		description: "Queue until idle, or default",
	},
	{ name: "model", description: "Switch to another model" },
	{
		name: "history",
		description: "Resume sessions from this folder",
	},
	{ name: "provider", description: "Edit base URL and key" },
	{ name: "context", description: "Show or set context window" },
	{ name: "reason", description: "Set reasoning effort level" },
	{
		name: "compact",
		description: "Summarize to free context",
	},
	{
		name: "autocompact",
		description: "Enable or disable automatic compaction",
	},
	{
		name: "compact-at",
		description: "Context limit in k tokens",
	},
	{ name: "bell", description: "Bell after long runs" },
	{ name: "cache", description: "Show prompt cache stats" },
	{ name: "warm", description: "Toggle prompt cache warming" },
	{ name: "stats", description: "Show session and context stats" },
	{ name: "changelog", description: "Show release notes" },
	{ name: "update", description: "Install the available update" },
	{
		name: "summaries",
		description: "Summaries for long prompts",
	},
];
