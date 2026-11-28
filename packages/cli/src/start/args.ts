// ARGS ------------------------------------------------------------------------

import type { ThinkingLevel } from "@huranth/gama-agent-core";
import chalk from "chalk";
import {
	APP_NAME,
	BRAND,
	CONFIG_DIR_NAME,
	ENV_AGENT_DIR,
	ENV_SESSION_DIR,
	PACKAGE_DIR_ENV,
	SESSION_FILE_EXTENSION,
} from "../config.ts";
import {
	reasoningLevelTier,
	THINKING_LEVEL_OPTIONS,
} from "../core/defaults.ts";
import type { ExtensionFlag } from "../core/ext/types.ts";
import type { TuiMode } from "../core/settings.ts";

// CONSTANTS -------------------------------------------------------------------

const VALUE_FLAGS = new Set([
	"--provider",
	"--model",
	"--api-key",
	"--system-prompt",
	"--append-system-prompt",
	"--session",
	"--session-id",
	"--fork",
	"--session-dir",
	"--models",
	"--tools",
	"--exclude-tools",
	"--export",
	"--extension",
	"--skill",
	"--prompt-template",
	"--theme",
]);

const FLAG_PREFIX_LENGTH = 2;

const FLAG_WIDTH = 30;

// TYPES -----------------------------------------------------------------------

export type Mode = "text" | "json" | "rpc";

// args

export interface Args {
	provider?: string;
	model?: string;
	apiKey?: string;
	systemPrompt?: string;
	appendSystemPrompt?: string[];
	thinking?: ThinkingLevel;
	continue?: boolean;
	resume?: boolean;
	help?: boolean;
	version?: boolean;
	mode?: Mode;
	name?: string;
	noSession?: boolean;
	firstRun?: boolean;
	session?: string;
	sessionId?: string;
	fork?: string;
	sessionDir?: string;
	models?: string[];
	tools?: string[];
	excludeTools?: string[];
	noTools?: boolean;
	noBuiltinTools?: boolean;
	extensions?: string[];
	noExtensions?: boolean;
	print?: boolean;
	export?: string;
	noSkills?: boolean;
	skills?: string[];
	promptTemplates?: string[];
	noPromptTemplates?: boolean;
	themes?: string[];
	useTheme?: string;
	noThemes?: boolean;
	noContextFiles?: boolean;
	listModels?: string | true;
	offline?: boolean;
	tuiMode?: TuiMode;
	verbose?: boolean;
	messages: string[];
	fileArgs: string[];
	unknownFlags: Map<string, boolean | string>;
	unknownFlagValueArgs: Array<{
		name: string;
		value: string;
		messageIndex: number;
	}>;
	diagnostics: Array<{ type: "warning" | "error"; message: string }>;
}

// PARSING ---------------------------------------------------------------------

export function isValidThinkingLevel(level: string): level is ThinkingLevel {
	return THINKING_LEVEL_OPTIONS.includes(level as ThinkingLevel);
}

// MATH ------------------------------------------------------------------------

export function normalizeSessionName(value: string): string | undefined {
	const name = value.trim();
	return name.length > 0 ? name : undefined;
}

// PARSE -----------------------------------------------------------------------

export function parseThinkingLevel(value: string): ThinkingLevel | undefined {
	if (isValidThinkingLevel(value)) return value;
	return reasoningLevelTier(value);
}

// HELPERS ---------------------------------------------------------------------

function splitList(value: string): string[] {
	return value
		.split(",")
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

// flag values

export function restoreBooleanFlagValues(
	result: Args,
	booleanFlags: ReadonlySet<string>,
): void {
	for (const {
		name,
		value,
		messageIndex,
	} of result.unknownFlagValueArgs.toReversed()) {
		if (!booleanFlags.has(name)) continue;
		result.messages.splice(messageIndex, 0, value);
		result.unknownFlags.set(name, true);
	}
}

// RENDER ----------------------------------------------------------------------

export function printHelp(extensionFlags?: ExtensionFlag[]): void {
	const extensionFlagsText =
		extensionFlags && extensionFlags.length > 0
			? `\n${chalk.bold("Extension CLI Flags:")}\n${extensionFlags
					.map((flag) => {
						const value = flag.type === "string" ? " <value>" : "";
						const description =
							flag.description ?? `Registered by ${flag.extensionPath}`;
						return (
							`  --${flag.name}${value}`.padEnd(FLAG_WIDTH) + description
						);
					})
					.join("\n")}\n`
			: "";
	console.log(
		`${chalk.bold(APP_NAME)} - AI coding assistant with read, bash, edit, write tools

${chalk.bold("Usage:")}
  ${APP_NAME} [options] [--] [@files...] [messages...]

${chalk.bold("Options:")}
  --provider <name>              Provider to search for --model (requires --model)
  --model <pattern>              Model pattern or ID (supports "provider/id" and optional ` +
			`":<thinking>")
  --api-key <key>                API key (env vars if omitted)
  --system-prompt <text>         System prompt (default: coding assistant prompt)
  --append-system-prompt <text>  Append text or file contents to the system prompt ` +
			`(can be used multiple times)
  --mode <mode>                  Output mode: text (default), json, or rpc
  --print, -p                    Non-interactive mode: process prompt and exit
  --continue, -c                 Continue previous session
  --resume, -r                   Select a session to resume
  --session <path|id>            Use specific session file or partial UUID
  --session-id <id>              Use exact project session ID, creating it if missing
  --fork <path|id>               Fork specific session file or partial UUID into a new session
  --session-dir <dir>            Directory for session storage and lookup
  --no-session                   Don't save session (ephemeral)
  --first-run                    Start with an empty config (first-run view)
  --name, -n <name>              Set session display name
  --models <patterns>            Comma-separated model patterns for Ctrl+P cycling
                                 Supports globs (anthropic/*, *sonnet*) and fuzzy matching
  --no-tools, -nt                Disable all tools by default (built-in and extension)
  --no-builtin-tools, -nbt       Disable built-in tools by default but keep ` +
			`extension/custom tools enabled
  --tools, -t <tools>            Comma-separated allowlist of tool names to enable
                                 Applies to built-in, extension, and custom tools
  --exclude-tools, -xt <tools>   Comma-separated denylist of tool names to disable
                                 Applies to built-in, extension, and custom tools
  --thinking <level>             Reasoning level: parked, idling, cruising, steady,
                                 pushing, overdrive, redline (canonical: off, minimal,
                                 low, medium, high, xhigh, max)
  --extension, -e <path>         Load an extension file or builtin:<name> ` +
			`(can be used multiple times)
  --no-extensions, -ne           Disable extension discovery and built-in extensions ` +
			`(explicit -e paths still work)
  --skill <path>                 Load a skill file or directory (can be used multiple times)
  --no-skills, -ns               Disable skills discovery and loading
  --prompt-template <path>       Load a prompt template file or directory ` +
			`(can be used multiple times)
  --no-prompt-templates, -np     Disable prompt template discovery and loading
  --theme <path>                 Load a theme file or directory (can be used multiple times)
  --use-theme <name[/name]>      Set the initial interactive theme for this run
  --no-themes                    Disable theme discovery and loading
  --no-context-files, -nc        Disable AGENTS.md and CLAUDE.md discovery and loading
  --export <file>                Export session file to HTML and exit
  --list-models [search]         List available models (with optional fuzzy search)
  --verbose                      Force verbose startup (overrides quietStartup setting)
  --tui-mode <mode>              TUI mode: fullscreen (default) or regular
  --offline                      Disable startup network operations (same as ${BRAND.env.offline}=1)
  --                             End option parsing; treat remaining arguments as messages/files
  --help, -h                     Show this help
  --version, -v                  Show version number

Extensions can register more flags (such as --plan from plan-mode extension)` +
			`${extensionFlagsText}

${chalk.bold("Examples:")}
  # Interactive mode
  ${APP_NAME}

  # Interactive mode with initial prompt
  ${APP_NAME} "List all .ts files in src/"

  # Include files in initial message
  ${APP_NAME} @prompt.md @image.png "What color is the sky?"

  # Non-interactive mode (process and exit)
  ${APP_NAME} -p "List all .ts files in src/"

  # Prompt beginning with a dash
  ${APP_NAME} -p -- "- Summarize these points"

  # Multiple messages (interactive)
  ${APP_NAME} "Read package.json" "What dependencies do we have?"

  # Continue previous session
  ${APP_NAME} --continue "What did we discuss?"

  # Start a named session
  ${APP_NAME} --name "Refactor auth module"

  # Use a different configured model
  ${APP_NAME} --provider my-provider --model my-model "Help me refactor this " +
  	"code"

  # Use model with provider prefix (no --provider needed)
  ${APP_NAME} --model my-provider/my-model "Help me refactor this code"

  # Use model with thinking level shorthand
  ${APP_NAME} --model my-model:high "Solve this complex problem"

  # Limit model cycling to specific models
  ${APP_NAME} --models model-a,model-b,model-c

  # Limit to a specific provider with glob pattern
  ${APP_NAME} --models "my-provider/*"

  # Cycle models with fixed thinking levels
  ${APP_NAME} --models model-a:high,model-b:low

  # Start with a specific thinking level
  ${APP_NAME} --thinking high "Solve this complex problem"

  # Read-only mode (no file modifications possible)
  ${APP_NAME} --tools read,grep,find,ls -p "Review the code in src/"

  # Disable one tool while keeping the rest available
  ${APP_NAME} --exclude-tools ask_question

  # Export a session file to HTML
  ${APP_NAME} --export ~/${CONFIG_DIR_NAME}/agent/sessions/01a1059e-fc71-75e1-9d49-8804c2edb6b8${SESSION_FILE_EXTENSION}
  ${APP_NAME} --export session${SESSION_FILE_EXTENSION} output.html

${chalk.bold("Environment Variables:")}
  ANTHROPIC_AUTH_TOKEN             - Bearer auth token for Anthropic-protocol endpoints
  ANTHROPIC_API_KEY                - API key for Anthropic-protocol endpoints
  AZURE_OPENAI_API_KEY             - API key for Azure OpenAI endpoints
  AZURE_OPENAI_BASE_URL            - Azure OpenAI/Cognitive Services base URL ` +
			`(such as https://{resource}.openai.azure.com)
  AZURE_OPENAI_RESOURCE_NAME       - Azure OpenAI resource name (alternative to base URL)
  AZURE_OPENAI_API_VERSION         - Azure OpenAI API version (default: v1)
  AZURE_OPENAI_DEPLOYMENT_NAME_MAP - Azure OpenAI model=deployment map (comma-separated)
  GOOGLE_CLOUD_PROJECT             - Google Cloud project for Vertex AI endpoints
  GOOGLE_CLOUD_LOCATION            - Google Cloud location for Vertex AI endpoints
  GOOGLE_APPLICATION_CREDENTIALS   - Service account file for Vertex AI endpoints
  AWS_PROFILE                      - AWS profile for Bedrock endpoints
  AWS_ACCESS_KEY_ID                - AWS access key for Bedrock endpoints
  AWS_SECRET_ACCESS_KEY            - AWS secret key for Bedrock endpoints
  AWS_BEARER_TOKEN_BEDROCK         - Bedrock API key (bearer token)
  AWS_REGION                       - AWS region for Bedrock endpoints (such as us-east-1)
  ${ENV_AGENT_DIR.padEnd(32)} - Config directory (default: ~/${CONFIG_DIR_NAME}/agent)
  ${ENV_SESSION_DIR.padEnd(32)} - Session storage directory (overridden by --session-dir)
  ${PACKAGE_DIR_ENV.padEnd(32)} - Override package directory (for Nix/Guix store paths)
  ${BRAND.env.offline.padEnd(32)} - Disable startup network operations when set to 1/true/yes
  ${BRAND.env.telemetry.padEnd(32)} - Override install telemetry when set to ` +
			`1/true/yes or 0/false/no
  ${BRAND.env.shareViewerUrl.padEnd(32)} - Base URL for session previews

Provider credentials are configured per provider with /model connect (stored in
~/${CONFIG_DIR_NAME}/agent/auth.json) or with the "apiKey" field in models.json.

${chalk.bold("Built-in Tool Names:")}
  read       - Read file contents
  bash       - Execute bash commands
  powershell - Execute PowerShell commands on Windows
  edit       - Edit files with find/replace
  write      - Write files (creates/overwrites)
  grep       - Search file contents (read-only, off by default)
  find       - Find files by glob pattern (read-only, off by default)
  ls         - List directory contents (read-only, off by default)
`,
	);
}

// parse args

export function parseArgs(args: string[]): Args {
	const result: Args = {
		messages: [],
		fileArgs: [],
		unknownFlags: new Map(),
		unknownFlagValueArgs: [],
		diagnostics: [],
	};

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];

		if (
			VALUE_FLAGS.has(arg) &&
			(args[i + 1] === undefined ||
				args[i + 1] === "--" ||
				args[i + 1]?.startsWith("-"))
		) {
			result.diagnostics.push({
				type: "error",
				message: `Value required: ${arg}`,
			});
			continue;
		}

		if (arg === "--") {
			for (const positionalArg of args.slice(i + 1)) {
				if (positionalArg.startsWith("@")) {
					result.fileArgs.push(positionalArg.slice(1));
					continue;
				}

				result.messages.push(positionalArg);
			}

			break;
		}

		if (arg === "--help" || arg === "-h") {
			result.help = true;
		} else if (arg === "--version" || arg === "-v") {
			result.version = true;
		} else if (arg === "--mode") {
			const mode = args[i + 1];
			if (mode === undefined || mode.startsWith("-")) {
				result.diagnostics.push({
					type: "error",
					message: "Mode required",
				});
				continue;
			}
			i++;
			if (mode !== "text" && mode !== "json" && mode !== "rpc") {
				result.diagnostics.push({
					type: "error",
					message: `Invalid mode: ${mode}`,
				});
				continue;
			}
			result.mode = mode;
		} else if (arg === "--continue" || arg === "-c") {
			result.continue = true;
		} else if (arg === "--resume" || arg === "-r") {
			result.resume = true;
		} else if (arg === "--print" || arg === "-p") {
			result.print = true;
			const next = args[i + 1];
			if (
				next !== undefined &&
				!next.startsWith("@") &&
				(!next.startsWith("-") || next.startsWith("---"))
			) {
				result.messages.push(next);
				i++;
			}
		} else if (arg === "--verbose") {
			result.verbose = true;
		} else if (arg === "--offline") {
			result.offline = true;
		} else if (arg === "--first-run") {
			result.firstRun = true;
		} else if (arg === "--provider" && i + 1 < args.length) {
			result.provider = args[++i];
		} else if (arg === "--model" && i + 1 < args.length) {
			result.model = args[++i];
		} else if (arg === "--api-key" && i + 1 < args.length) {
			result.apiKey = args[++i];
		} else if (arg === "--system-prompt" && i + 1 < args.length) {
			result.systemPrompt = args[++i];
		} else if (arg === "--append-system-prompt" && i + 1 < args.length) {
			result.appendSystemPrompt = result.appendSystemPrompt ?? [];
			result.appendSystemPrompt.push(args[++i]);
		} else if (arg === "--thinking") {
			const raw = args[i + 1];
			if (raw === undefined || raw.startsWith("-") || raw === "--") {
				result.diagnostics.push({
					type: "error",
					message: "Level required",
				});
			} else {
				i++;
				const level = parseThinkingLevel(raw);
				if (level !== undefined) {
					result.thinking = level;
				} else {
					result.diagnostics.push({
						type: "warning",
						message: `Invalid level: ${raw}`,
					});
				}
			}
		} else if (arg === "--tui-mode") {
			const mode = args[i + 1];
			if (mode === "regular" || mode === "fullscreen") {
				result.tuiMode = mode;
				i++;
			} else if (mode === undefined || mode.startsWith("-")) {
				result.diagnostics.push({
					type: "error",
					message: "TUI mode required",
				});
			} else {
				i++;
				result.diagnostics.push({
					type: "error",
					message: `Invalid TUI mode: ${mode}`,
				});
			}
		} else if (arg === "--name" || arg === "-n") {
			const name = args[i + 1];
			if (name !== undefined && !name.startsWith("-")) {
				result.name = name;
				i++;
			} else {
				result.diagnostics.push({
					type: "error",
					message: "Name required",
				});
			}
		} else if (arg === "--session" && i + 1 < args.length) {
			result.session = args[++i];
		} else if (arg === "--session-id" && i + 1 < args.length) {
			result.sessionId = args[++i];
		} else if (arg === "--fork" && i + 1 < args.length) {
			result.fork = args[++i];
		} else if (arg === "--session-dir" && i + 1 < args.length) {
			result.sessionDir = args[++i];
		} else if (arg === "--no-session") {
			result.noSession = true;
		} else if (arg === "--export" && i + 1 < args.length) {
			result.export = args[++i];
		} else if (arg === "--list-models") {
			const next = args[i + 1];
			const hasValue =
				next !== undefined &&
				!next.startsWith("-") &&
				!next.startsWith("@");
			if (hasValue) {
				result.listModels = args[++i];
			} else {
				result.listModels = true;
			}
		} else if (arg === "--models" && i + 1 < args.length) {
			result.models = splitList(args[++i]);
		} else if (arg === "--no-tools" || arg === "-nt") {
			result.noTools = true;
		} else if (arg === "--no-builtin-tools" || arg === "-nbt") {
			result.noBuiltinTools = true;
		} else if ((arg === "--tools" || arg === "-t") && i + 1 < args.length) {
			result.tools = splitList(args[++i]);
		} else if (
			(arg === "--exclude-tools" || arg === "-xt") &&
			i + 1 < args.length
		) {
			result.excludeTools = splitList(args[++i]);
		} else if (
			(arg === "--extension" || arg === "-e") &&
			i + 1 < args.length
		) {
			result.extensions = result.extensions ?? [];
			result.extensions.push(args[++i]);
		} else if (arg === "--no-extensions" || arg === "-ne") {
			result.noExtensions = true;
		} else if (arg === "--skill" && i + 1 < args.length) {
			result.skills = result.skills ?? [];
			result.skills.push(args[++i]);
		} else if (arg === "--no-skills" || arg === "-ns") {
			result.noSkills = true;
		} else if (arg === "--prompt-template" && i + 1 < args.length) {
			result.promptTemplates = result.promptTemplates ?? [];
			result.promptTemplates.push(args[++i]);
		} else if (arg === "--no-prompt-templates" || arg === "-np") {
			result.noPromptTemplates = true;
		} else if (arg === "--theme" && i + 1 < args.length) {
			result.themes = result.themes ?? [];
			result.themes.push(args[++i]);
		} else if (arg === "--use-theme") {
			const themeName = args[i + 1];
			if (themeName === undefined || themeName.startsWith("-")) {
				result.diagnostics.push({
					type: "error",
					message: "Theme required",
				});
			} else {
				result.useTheme = themeName;
				i++;
			}
		} else if (arg === "--no-themes") {
			result.noThemes = true;
		} else if (arg === "--no-context-files" || arg === "-nc") {
			result.noContextFiles = true;
		} else if (arg.startsWith("@")) {
			result.fileArgs.push(arg.slice(1));
		} else if (arg.startsWith("--")) {
			const eqIndex = arg.indexOf("=");
			if (eqIndex !== -1) {
				result.unknownFlags.set(
					arg.slice(FLAG_PREFIX_LENGTH, eqIndex),
					arg.slice(eqIndex + 1),
				);
			} else {
				const flagName = arg.slice(FLAG_PREFIX_LENGTH);
				const next = args[i + 1];
				if (
					next !== undefined &&
					!next.startsWith("-") &&
					!next.startsWith("@")
				) {
					result.unknownFlags.set(flagName, next);
					result.unknownFlagValueArgs.push({
						name: flagName,
						value: next,
						messageIndex: result.messages.length,
					});
					i++;
				} else {
					result.unknownFlags.set(flagName, true);
				}
			}
		} else if (arg.startsWith("-") && !arg.startsWith("--")) {
			result.diagnostics.push({
				type: "error",
				message: `Unknown option: ${arg}`,
			});
		} else if (!arg.startsWith("-")) {
			result.messages.push(arg);
		}
	}

	return result;
}
