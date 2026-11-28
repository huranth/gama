// PROMPT FRAME ----------------------------------------------------------------

import { createHash } from "node:crypto";
import { type Tool, toToolDeclaration } from "@huranth/gama-ai";
import { isRecord } from "../../utils/json.ts";
import type { CustomMessage } from "../msg.ts";
import type { SessionEntry } from "../sessions.ts";
import type { SystemPromptSections } from "../system-prompt.ts";

// CONSTANTS -------------------------------------------------------------------

export const PROMPT_FRAME_TYPE = "prompt_frame";

export const CONTEXT_UPDATE_TYPE = "context_update";

const TOOL_SECTIONS = new Set(["tools", "rules", "delegation"]);

const UPDATE_OPEN =
	"<context-update>\nThese facts changed after the prompt was frozen. Use these values instead.\n\n";

const UPDATE_CLOSE = "\n</context-update>";

// TYPES -----------------------------------------------------------------------

export interface PromptFrameFacts {
	sections: SystemPromptSections;
	model: string;
}

export interface PromptFrame {
	version: 1;
	system: string;
	sections: SystemPromptSections;
	facts: PromptFrameFacts;
	authored: string;
	tools: Tool[];
	fingerprint: string;
}

export interface PromptFrameInput {
	system: string;
	sections: SystemPromptSections;
	tools: readonly Tool[];
	authored: string;
	model: string;
}

// HELPERS ---------------------------------------------------------------------

function isSections(value: unknown): value is Record<string, string | null> {
	return (
		isRecord(value) &&
		Object.values(value).every(
			(entry) => typeof entry === "string" || entry === null,
		)
	);
}

function isFrameSections(value: unknown): value is SystemPromptSections {
	return (
		isSections(value) &&
		Object.values(value).every((entry) => typeof entry === "string")
	);
}

function isFacts(value: unknown): value is PromptFrameFacts {
	return (
		isRecord(value) &&
		typeof value.model === "string" &&
		isFrameSections(value.sections)
	);
}

function isPromptFrame(value: unknown): value is PromptFrame {
	return (
		isRecord(value) &&
		value.version === 1 &&
		typeof value.system === "string" &&
		typeof value.authored === "string" &&
		typeof value.fingerprint === "string" &&
		isFrameSections(value.sections) &&
		isFacts(value.facts) &&
		Array.isArray(value.tools)
	);
}

function toolKey(tool: Tool): string {
	return JSON.stringify(toToolDeclaration(tool));
}

function toolsEqual(left: readonly Tool[], right: readonly Tool[]): boolean {
	return left.length === right.length && isToolPrefix(left, right);
}

export function promptFactsOf(
	sections: Readonly<Record<string, string | null>>,
): SystemPromptSections {
	const facts: SystemPromptSections = {};
	for (const [name, value] of Object.entries(sections)) {
		if (!TOOL_SECTIONS.has(name) && typeof value === "string")
			facts[name] = value;
	}
	return facts;
}

export function toolSectionsOf(
	sections: Readonly<Record<string, string | null>>,
): SystemPromptSections {
	const tools: SystemPromptSections = {};
	for (const [name, value] of Object.entries(sections)) {
		if (TOOL_SECTIONS.has(name) && typeof value === "string")
			tools[name] = value;
	}
	return tools;
}

export function factsEqual(
	left: PromptFrameFacts,
	right: PromptFrameFacts,
): boolean {
	if (left.model !== right.model) return false;
	const keys = new Set([
		...Object.keys(left.sections),
		...Object.keys(right.sections),
	]);
	for (const key of keys) {
		if (left.sections[key] !== right.sections[key]) return false;
	}
	return true;
}

// FINGERPRINT -----------------------------------------------------------------

export function toolFingerprint(
	tools: readonly Tool[],
	authored: string,
): string {
	return createHash("sha256")
		.update(JSON.stringify(tools.map(toToolDeclaration)))
		.update("\0")
		.update(authored)
		.digest("hex");
}

export function buildPromptFrame(input: PromptFrameInput): PromptFrame {
	const tools = input.tools.map(toToolDeclaration);
	const sections = { ...input.sections };
	return {
		version: 1,
		system: input.system,
		sections,
		facts: {
			sections: promptFactsOf(sections),
			model: input.model,
		},
		authored: input.authored,
		tools,
		fingerprint: toolFingerprint(tools, input.authored),
	};
}

// TOOLS -----------------------------------------------------------------------

export function isToolPrefix(
	previous: readonly Tool[],
	current: readonly Tool[],
): boolean {
	if (current.length < previous.length) return false;
	return previous.every(
		(tool, index) => toolKey(tool) === toolKey(current[index]!),
	);
}

export function toolsChanged(
	previous: readonly Tool[],
	current: readonly Tool[],
): boolean {
	return !toolsEqual(previous, current);
}

// UPDATES ---------------------------------------------------------------------

export function contextUpdateOf(
	told: PromptFrameFacts,
	now: PromptFrameFacts,
): string | undefined {
	const parts: string[] = [];

	if (told.model !== now.model && now.model) {
		parts.push(`The active model is now ${now.model}.`);
	}

	const keys = new Set([
		...Object.keys(told.sections),
		...Object.keys(now.sections),
	]);
	for (const key of keys) {
		const previous = told.sections[key];
		const next = now.sections[key];
		if (previous === next) continue;
		if (next === undefined) {
			parts.push(`\`${key}\` no longer applies.`);
		} else {
			parts.push(`Updated \`${key}\`:\n${next}`);
		}
	}

	if (parts.length === 0) return undefined;
	return `${UPDATE_OPEN}${parts.join("\n\n")}${UPDATE_CLOSE}`;
}

export function createContextUpdateMessage(
	text: string,
	facts: PromptFrameFacts,
): CustomMessage {
	return {
		role: "custom",
		customType: CONTEXT_UPDATE_TYPE,
		content: text,
		display: false,
		details: { facts },
		timestamp: Date.now(),
	};
}

// SESSION ---------------------------------------------------------------------

function promptFrameIndex(entries: readonly SessionEntry[]): number {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index]!;
		if (entry.type === "custom" && entry.customType === PROMPT_FRAME_TYPE) {
			return index;
		}
	}

	return -1;
}

export function readPromptFrame(
	entries: readonly SessionEntry[],
): PromptFrame | undefined {
	const index = promptFrameIndex(entries);
	if (index === -1) return undefined;
	const entry = entries[index]!;
	if (entry.type !== "custom") return undefined;
	return isPromptFrame(entry.data) ? entry.data : undefined;
}

export function readToldFacts(
	entries: readonly SessionEntry[],
	frame: PromptFrame,
): PromptFrameFacts {
	const frameIndex = promptFrameIndex(entries);
	const told: PromptFrameFacts = {
		sections: { ...frame.facts.sections },
		model: frame.facts.model,
	};

	for (let index = frameIndex + 1; index < entries.length; index++) {
		const entry = entries[index]!;
		if (entry.type === "message" && entry.message.role === "system") {
			for (const [name, value] of Object.entries(
				entry.message.sections ?? {},
			)) {
				if (TOOL_SECTIONS.has(name)) continue;
				if (value === null) delete told.sections[name];
				else told.sections[name] = value;
			}
			continue;
		}
		if (
			entry.type !== "custom_message" ||
			entry.customType !== CONTEXT_UPDATE_TYPE
		)
			continue;
		const details = entry.details;
		if (!isRecord(details) || !isFacts(details.facts)) continue;
		told.sections = { ...details.facts.sections };
		told.model = details.facts.model;
	}

	return told;
}
