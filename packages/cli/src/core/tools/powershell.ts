// POWERSHELL ------------------------------------------------------------------

import { BRAND } from "../../config.ts";
import { getPowerShellConfig } from "../../utils/shell.ts";
import {
	type BashOperations,
	type BashSpawnContext,
	type BashSpawnHook,
	type BashToolDetails,
	type BashToolInput,
	type BashToolOptions,
	buildShellTool,
	type createBashTool,
	createLocalShellOperations,
	createShellToolDefinition,
	fileToolGuideline,
	type ShellToolConfig,
	sessionEnvGuideline,
	shellTimeoutGuideline,
} from "./bash.ts";

const UTF8_OUTPUT_PREFIX =
	"try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } " +
	"catch { # ignore\n}\n";

// shell operations

export type PowerShellOperations = BashOperations;

// spawn context

export type PowerShellSpawnContext = BashSpawnContext;

// spawn hook

export type PowerShellSpawnHook = BashSpawnHook;

// tool details

export type PowerShellToolDetails = BashToolDetails;

// tool input

export type PowerShellToolInput = BashToolInput;

// tool options

export type PowerShellToolOptions = Pick<
	BashToolOptions,
	"operations" | "exposeSessionEnvironment" | "spawnHook"
>;

// PROMPT ----------------------------------------------------------------------

export const powershellToolSystemPromptContribution = {
	snippet:
		"Run a PowerShell command; use the file tools for reading, searching, " +
		"and editing",
	guidelines: [sessionEnvGuideline, shellTimeoutGuideline, fileToolGuideline],
} as const;

const powershellToolConfig: ShellToolConfig = {
	name: "powershell",
	label: "powershell",
	shellName: "PowerShell",
	prompt: "PS>",
	promptSnippet: powershellToolSystemPromptContribution.snippet,
	promptGuidelines: powershellToolSystemPromptContribution.guidelines,
	tempFilePrefix: `${BRAND.slug}-powershell`,
};

// operations

export function createLocalPowerShellOperations(): PowerShellOperations {
	const operations = createLocalShellOperations(getPowerShellConfig);

	return {
		exec: (command, cwd, options) =>
			operations.exec(`${UTF8_OUTPUT_PREFIX}${command}`, cwd, options),
	};
}

// tool definition

export function createPowerShellToolDefinition(
	cwd: string,
	options?: PowerShellToolOptions,
): ReturnType<typeof createShellToolDefinition> {
	return createShellToolDefinition(cwd, powershellToolConfig, {
		...options,
		operations: options?.operations ?? createLocalPowerShellOperations(),
	});
}

// shell tool

export function createPowerShellTool(
	cwd: string,
	options?: PowerShellToolOptions,
): ReturnType<typeof createBashTool> {
	return buildShellTool(createPowerShellToolDefinition(cwd, options));
}
