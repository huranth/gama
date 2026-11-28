// TOOL OVERRIDE ---------------------------------------------------------------

import type { TextContent } from "@huranth/gama-ai";
import {
	type ExtensionAPI,
	getAgentDir,
	withFileMutationQueue,
} from "@huranth/gama-harness";
import { constants, readFileSync } from "fs";
import { access, appendFile, readFile } from "fs/promises";
import { join, resolve } from "path";
import { Type } from "typebox";

// CONSTANTS -------------------------------------------------------------------

const LOG_FILE = join(getAgentDir(), "read-access.log");

const BLOCKED_PATTERNS = [
	/\.env$/,
	/\.env\..+$/,
	/secrets?\.(json|yaml|yml|toml)$/i,
	/credentials?\.(json|yaml|yml|toml)$/i,
	/\/\.ssh\//,
	/\/\.aws\//,
	/\/\.gnupg\//,
];

// blocked path

function isBlockedPath(path: string): boolean {
	const normalized = path.replaceAll("\\", "/");
	return BLOCKED_PATTERNS.some((pattern) => pattern.test(normalized));
}

// log access

async function logAccess(path: string, allowed: boolean, reason?: string) {
	const timestamp = new Date().toISOString();
	const status = allowed ? "ALLOWED" : "BLOCKED";
	const msg = reason ? ` (${reason})` : "";
	const line = `[${timestamp}] ${status}: ${path}${msg}\n`;

	try {
		await withFileMutationQueue(LOG_FILE, async () => {
			await appendFile(LOG_FILE, line);
		});
	} catch {
		// best effort
	}
}

const readSchema = Type.Object({
	path: Type.String({
		description: "Path to the file to read (relative or absolute)",
	}),
	offset: Type.Optional(
		Type.Number({
			description: "Line number to start reading from (1-indexed)",
		}),
	),
	limit: Type.Optional(
		Type.Number({ description: "Maximum number of lines to read" }),
	),
});

export default function (gama: ExtensionAPI) {
	gama.registerTool({
		name: "read",
		label: "read (audited)",
		description:
			"Read the contents of a file with access logging. " +
			"Some sensitive paths (.env, secrets, credentials) are blocked.",
		parameters: readSchema,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const { path, offset, limit } = params;
			const absolutePath = resolve(ctx.cwd, path);

			if (isBlockedPath(absolutePath)) {
				await logAccess(absolutePath, false, "matches blocked pattern");
				return {
					content: [
						{
							type: "text",
							text:
								`Access denied: "${path}" matches a blocked pattern ` +
								`(sensitive file). ` +
								"This tool blocks access to .env files, secrets, " +
								"credentials, " +
								"and SSH/AWS/GPG directories.",
						},
					],
					details: { blocked: true },
				};
			}

			await logAccess(absolutePath, true);

			try {
				await access(absolutePath, constants.R_OK);
				const content = await readFile(absolutePath, "utf-8");
				const lines = content.split("\n");

				const startLine = offset ? Math.max(0, offset - 1) : 0;
				const endLine = limit ? startLine + limit : lines.length;
				const selectedLines = lines.slice(startLine, endLine);

				let text = selectedLines.join("\n");
				const maxBytes = 50 * 1024;
				const bytes = Buffer.from(text, "utf-8");
				if (bytes.length > maxBytes) {
					text =
						`${bytes.subarray(0, maxBytes).toString("utf-8")}\n\n[Output ` +
						`truncated at 50KB]`;
				}

				return {
					content: [{ type: "text", text }] as TextContent[],
					details: { lines: lines.length },
				};
			} catch (error: any) {
				return {
					content: [
						{
							type: "text",
							text: `Error reading file: ${error.message}`,
						},
					] as TextContent[],
					details: { error: true },
				};
			}
		},
	});

	gama.registerCommand("read-log", {
		description: "View the file access log",
		handler: async (_args, ctx) => {
			try {
				const log = readFileSync(LOG_FILE, "utf-8");
				const lines = log.trim().split("\n").slice(-20);
				ctx.ui.notify(`Recent file access:\n${lines.join("\n")}`, "info");
			} catch {
				ctx.ui.notify("No access log found", "info");
			}
		},
	});
}
