// MSG -------------------------------------------------------------------------

import type { AgentMessage } from "@huranth/gama-agent-core";
import type {
	AssistantMessage,
	ImageContent,
	Message,
	TextContent,
} from "@huranth/gama-ai";
import { frameSteeringContent, frameSteeringText } from "./steering.ts";
import { formatCommandFailure } from "./tools/command-failure.ts";

// MESSAGES --------------------------------------------------------------------

export interface BashExecutionMessage {
	role: "bashExecution";
	command: string;
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	truncated: boolean;
	fullOutputPath?: string;
	timestamp: number;
	excludeFromContext?: boolean;
}

// custom message

export interface CustomMessage<T = unknown> {
	role: "custom";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	display: boolean;
	details?: T;
	timestamp: number;
}

// summary message

export interface BranchSummaryMessage {
	role: "branchSummary";
	summary: string;
	fromId: string | null;
	timestamp: number;
}

// summary message

export interface CompactionSummaryMessage {
	role: "compactionSummary";
	summary: string;
	tokensBefore: number;
	timestamp: number;
}

// CONSTANTS -------------------------------------------------------------------

export const COMPACTION_SUMMARY_PREFIX =
	`<conversation_summary>\n` +
	`This is a summary of the conversation so far. The original messages ` +
	`have been condensed to save context space.\n\n<historical_memory>\n`;

export const COMPACTION_SUMMARY_SUFFIX =
	`\n</historical_memory>\n</conversation_summary>\n\n` +
	`Historical memory only: it replaces the earlier conversation. Messages ` +
	`after it are real messages. The latest user request can appear both in ` +
	`the memory and after it: the memory then records work already done on it, ` +
	`so continue that work, do not start over. If no user message follows, ` +
	`resume the latest request in the memory. Use real tool calls when further ` +
	`action is needed or give the final response when the work is complete.`;

export const BRANCH_SUMMARY_PREFIX =
	`The following is a summary of a branch that this conversation ` +
	`came back from:

<summary>
`;

export const BRANCH_SUMMARY_SUFFIX = `</summary>`;

declare module "@huranth/gama-agent-core" {
	interface CustomAgentMessages {
		bashExecution: BashExecutionMessage;
		custom: CustomMessage;
		branchSummary: BranchSummaryMessage;
		compactionSummary: CompactionSummaryMessage;
	}
}

// SETUP -----------------------------------------------------------------------

function parseMessageTimestamp(value: string): number {
	const time = Date.parse(value);
	return Number.isFinite(time) ? time : Date.now();
}

// HELPERS ---------------------------------------------------------------------

export function createBranchSummaryMessage(
	summary: string,
	fromId: string,
	timestamp: string,
): BranchSummaryMessage {
	return {
		role: "branchSummary",
		summary,
		fromId,
		timestamp: parseMessageTimestamp(timestamp),
	};
}

// summary message

export function createCompactionSummaryMessage(
	summary: string,
	tokensBefore: number,
	timestamp: string,
): CompactionSummaryMessage {
	return {
		role: "compactionSummary",
		summary: summary,
		tokensBefore,
		timestamp: parseMessageTimestamp(timestamp),
	};
}

// custom message

export function createCustomMessage(
	customType: string,
	content: string | (TextContent | ImageContent)[],
	display: boolean,
	details: unknown,
	timestamp: string,
): CustomMessage {
	return {
		role: "custom",
		customType,
		content,
		display,
		details,
		timestamp: parseMessageTimestamp(timestamp),
	};
}

// HELPERS ---------------------------------------------------------------------

export function bashExecutionToText(msg: BashExecutionMessage): string {
	let text = `Ran \`${msg.command}\`\n`;
	text += msg.output ? `\`\`\`\n${msg.output}\n\`\`\`` : "No output";

	if (msg.cancelled) {
		text += "\n\nCommand cancelled";
	} else if (msg.exitCode !== undefined && msg.exitCode !== 0) {
		text += `\n\n${formatCommandFailure(msg.output, msg.exitCode, msg.command)}`;
	}

	if (msg.truncated && msg.fullOutputPath) {
		text += `\n\nOutput truncated, full output at ${msg.fullOutputPath}`;
	}

	return text;
}

// text content

function toTextContent(
	content: string | (TextContent | ImageContent)[],
): (TextContent | ImageContent)[] {
	if (typeof content === "string") return [{ type: "text", text: content }];

	return content;
}

// assistant message

export function lastAssistantMessage(
	messages: readonly AgentMessage[],
): AssistantMessage | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role === "assistant") return message;
	}
	return undefined;
}

// convert llm

export function convertToLlm(messages: AgentMessage[]): Message[] {
	const converted: Message[] = [];

	for (const message of messages) {
		const result = toLlmMessage(message);
		if (result) converted.push(result);
	}

	return converted;
}

// llm message

function toLlmMessage(message: AgentMessage): Message | undefined {
	switch (message.role) {
		case "bashExecution":
			if (message.excludeFromContext) return undefined;

			return {
				role: "user",
				content: [{ type: "text", text: bashExecutionToText(message) }],
				timestamp: message.timestamp,
			};
		case "custom":
			return {
				role: "user",
				content: toTextContent(message.content),
				timestamp: message.timestamp,
			};
		case "branchSummary":
			return {
				role: "user",
				content: [
					{
						type: "text",
						text:
							BRANCH_SUMMARY_PREFIX +
							message.summary +
							BRANCH_SUMMARY_SUFFIX,
					},
				],
				timestamp: message.timestamp,
			};
		case "compactionSummary":
			return {
				role: "user",
				content: [
					{
						type: "text",
						text:
							COMPACTION_SUMMARY_PREFIX +
							message.summary +
							COMPACTION_SUMMARY_SUFFIX,
					},
				],
				timestamp: message.timestamp,
			};
		case "user": {
			if (!message.steering) return message;

			const content =
				typeof message.content === "string"
					? frameSteeringText(message.content)
					: frameSteeringContent(message.content);

			return { ...message, content };
		}
		case "system":
		case "assistant":
		case "toolResult":
			return message;
		default:
			return undefined;
	}
}
