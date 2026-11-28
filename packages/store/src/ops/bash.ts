// BASH ------------------------------------------------------------------------

import type { Context } from "@huranth/gama-bus";
import { type Static, Type } from "typebox";
import { defineTool } from "../engine/define.ts";
import type { ToolExecutionApi, ToolRegistration } from "../engine/types.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES } from "../truncate.ts";
import { requireEnv } from "./env.ts";

// tool input

export type BashToolInput = Static<typeof bashSchema>;

// bash execution

export interface BashExecution {
	command: string;
	cwd: string;
	env: Record<string, string>;
	inheritEnv: boolean;
}

// bash prepare

export type BashPrepare = (
	execution: BashExecution,
	api: ToolExecutionApi,
	context: Context,
) => void | Promise<void>;

// tool options

export interface BashToolOptions {
	commandPrefix?: string;
	prepare?: BashPrepare;
}

// CONSTANTS -------------------------------------------------------------------

const MAX_TIMER_MS = 2_147_483_647;

const MAX_TIMEOUT_SECONDS = MAX_TIMER_MS / 1000;

// IMPLEMENTATION --------------------------------------------------------------

const bashSchema = Type.Object({
	command: Type.String({ description: "Bash command to execute" }),
	timeout: Type.Optional(
		Type.Number({
			description: "Timeout in seconds (optional, no default timeout)",
		}),
	),
});

// HELPERS ---------------------------------------------------------------------

function validateTimeout(timeout: number | undefined): void {
	if (timeout === undefined) return;
	if (!Number.isFinite(timeout) || timeout <= 0) {
		throw new Error("Invalid timeout");
	}
	if (timeout > MAX_TIMEOUT_SECONDS) {
		throw new Error(`Timeout maximum: ${MAX_TIMEOUT_SECONDS}`);
	}
}

// TOOL ------------------------------------------------------------------------

export function createBashTool(
	options?: BashToolOptions,
): ToolRegistration<typeof bashSchema> {
	return defineTool({
		name: "bash",
		description:
			"Execute a bash command in the current working directory. " +
			"Returns combined stdout and stderr. Output is truncated to last " +
			`${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB ` +
			"(whichever is hit first). If truncated, full output is saved " +
			"to a temp file. Optionally provide a timeout in seconds",
		parameters: bashSchema,
		outputLimits: { retain: "tail" },
		async execute(args, api, context) {
			const { command, timeout } = args;
			validateTimeout(timeout);

			const env = requireEnv(api);
			const execution: BashExecution = {
				command: options?.commandPrefix
					? `${options.commandPrefix}\n${command}`
					: command,
				cwd: env.cwd,
				env: {},
				inheritEnv: true,
			};
			await options?.prepare?.(execution, api, context);

			const result = await env.exec(
				execution.command,
				{
					cwd: execution.cwd,
					env: execution.env,
					inheritEnv: execution.inheritEnv,
					...(timeout === undefined ? {} : { timeout }),
					onOutput: (text) => api.output(text),
					spill: {
						afterBytes: DEFAULT_MAX_BYTES,
						afterLines: DEFAULT_MAX_LINES,
					},
				},
				context,
			);
			const spillPath = result.ok
				? result.value.spillPath
				: result.error.spillPath;
			if (spillPath !== undefined) {
				api.diagnostic({
					severity: "info",
					code: "full_output",
					message: `Full output: ${spillPath}`,
				});
			}

			if (!result.ok) {
				if (result.error.code === "aborted" && context.abortSignal?.aborted)
					throw result.error;

				if (result.error.code === "timeout") {
					throw new Error(`Command timeout: ${timeout}`);
				}

				if (result.error.code === "aborted")
					throw new Error("Command aborted");
				throw result.error;
			}

			if (result.value.exitCode !== 0) {
				throw new Error(`Exit code: ${result.value.exitCode}`);
			}
			return {};
		},
	});
}
