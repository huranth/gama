// HAND RENDER -----------------------------------------------------------------

import type { AgentMessage, AgentTurnContext } from "@huranth/gama-agent-core";
import type { AssistantMessage } from "@huranth/gama-ai";
import { asRecord } from "../utils/json.ts";
import {
	formatHandFailure,
	HAND_RUN_NEXT,
	HAND_START_NEXT,
} from "./hand-failure.ts";
import { type HandKind, handKindLabel } from "./hand-kinds.ts";
import type {
	HandDigest,
	HandSnapshot,
	HandToolItem,
	HandTranscriptItem,
} from "./hands.ts";

// CONSTANTS -------------------------------------------------------------------

const ANSI_SEQUENCE =
	/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|[@-_])/g;

const CONTROL_CHARACTERS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

const BINARY_PLACEHOLDER = "[binary or control data omitted]";

const BROKEN_TEXT_THRESHOLD = 8;

const BROKEN_TEXT_RATIO = 0.1;

const MAX_PROGRESS_TARGET_CHARS = 140;

const MAX_PROGRESS_TEXT_CHARS = 240;

// sanitize text

export function sanitizeText(value: string): string {
	const text = value
		.replace(ANSI_SEQUENCE, "")
		.replace(CONTROL_CHARACTERS, "")
		.replace(/\r\n?/g, "\n");
	const broken = text.match(/\uFFFD/g)?.length ?? 0;
	if (
		broken > BROKEN_TEXT_THRESHOLD &&
		broken / Math.max(1, text.length) > BROKEN_TEXT_RATIO
	)
		return BINARY_PLACEHOLDER;
	return text;
}

// text content

export function textFromContent(content: unknown): string {
	if (typeof content === "string") return sanitizeText(content);
	if (!Array.isArray(content)) return "";
	return sanitizeText(
		content
			.filter(
				(block): block is { type: "text"; text: string } =>
					typeof block === "object" &&
					block !== null &&
					(block as { type?: unknown }).type === "text" &&
					typeof (block as { text?: unknown }).text === "string",
			)
			.map((block) => block.text)
			.join("\n"),
	);
}

// TRANSCRIPT ------------------------------------------------------------------

export function buildHandTranscript(
	messages: readonly AgentMessage[],
	streamingMessage?: AgentMessage,
	thinking?: ReadonlyMap<number, { startedAt: number; endedAt?: number }[]>,
): HandTranscriptItem[] {
	const items: HandTranscriptItem[] = [];
	const tools = new Map<string, HandToolItem[]>();
	const assistantCounts = new Map<number, number>();
	const userCounts = new Map<number, number>();
	const toolCounts = new Map<string, number>();

	const nextId = (
		prefix: string,
		base: string | number,
		counts: Map<string | number, number>,
	): string => {
		const seen = counts.get(base) ?? 0;
		counts.set(base, seen + 1);
		return `${prefix}:${base}:${seen}`;
	};

	const addAssistant = (message: AgentMessage, streaming = false): void => {
		const assistant = message as AssistantMessage;
		items.push({
			role: "assistant",
			id: nextId("a", assistant.timestamp, assistantCounts),
			message: assistant,
			...(streaming ? { streaming: true } : {}),
			...(thinking ? { thinking: thinking.get(assistant.timestamp) } : {}),
		});
		for (const block of assistant.content ?? []) {
			if (block.type !== "toolCall") continue;
			const item: HandToolItem = {
				role: "tool",
				id: nextId("t", block.id, toolCounts),
				toolCallId: block.id,
				name: block.name,
				args: block.arguments,
				status: "running",
				timestamp: assistant.timestamp,
			};
			items.push(item);
			const queue = tools.get(block.id);
			if (queue) queue.push(item);
			else tools.set(block.id, [item]);
		}
	};

	for (const message of messages) {
		if (message.role === "system") continue;

		if (message.role === "user") {
			const text = textFromContent(message.content).trim();
			if (text) {
				items.push({
					role: "user",
					id: nextId("u", message.timestamp, userCounts),
					text,
					timestamp: message.timestamp,
				});
			}
			continue;
		}

		if (message.role === "assistant") {
			addAssistant(message);
			continue;
		}

		if (message.role === "toolResult") {
			const item = tools.get(message.toolCallId)?.shift();
			if (!item) {
				items.push({
					role: "tool",
					id: nextId("t", message.toolCallId, toolCounts),
					toolCallId: message.toolCallId,
					name: message.toolName,
					args: {},
					status: message.isError ? "error" : "success",
					timestamp: message.timestamp,
					result: {
						content: message.content.map((block) =>
							block.type === "text"
								? { type: "text", text: sanitizeText(block.text) }
								: block,
						),
						details: message.details,
					},
				});
				continue;
			}
			item.status = message.isError ? "error" : "success";
			item.result = {
				content: message.content.map((block) =>
					block.type === "text"
						? { type: "text", text: sanitizeText(block.text) }
						: block,
				),
				details: message.details,
			};
		}
	}

	if (
		streamingMessage?.role === "assistant" &&
		!messages.includes(streamingMessage)
	) {
		addAssistant(streamingMessage, true);
	}

	return items;
}

// HELPERS ---------------------------------------------------------------------

export function findLastAssistant(
	messages: readonly AgentMessage[],
): AssistantMessage | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message?.role === "assistant") return message as AssistantMessage;
	}
	return undefined;
}

// hand error

export function findHandError(
	messages: readonly AgentMessage[],
): string | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (!message || message.role !== "assistant") continue;
		if (message.stopReason === "error")
			return message.errorMessage || "Hand failed";
		if (message.stopReason === "aborted")
			return message.errorMessage || "Hand was aborted";
		return undefined;
	}
	return undefined;
}

// hand message

export function isAbortedHandMessage(message: AgentMessage): boolean {
	return (
		message.role === "assistant" &&
		(message as AssistantMessage).stopReason === "aborted"
	);
}

// normalize artifact

export function normalizeArtifact(text: string): string {
	const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
	const body = fenced?.[1] ?? text;
	const start = body.indexOf("{");
	const end = body.lastIndexOf("}");
	if (start >= 0 && end > start) {
		try {
			return JSON.stringify(JSON.parse(body.slice(start, end + 1)));
		} catch {
			// bad data
		}
	}
	return text;
}

// TYPES -----------------------------------------------------------------------

type JsonRecord = Record<string, unknown>;

// as array

function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

// as string

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

// artifact of

function artifactOf(hand: HandSnapshot): JsonRecord | undefined {
	if (!hand.result) return undefined;
	try {
		return asRecord(JSON.parse(hand.result));
	} catch {
		// bad data
		return undefined;
	}
}

// add unique

function addUnique(
	map: Map<string, unknown>,
	key: string,
	value: unknown,
): void {
	if (!map.has(key)) map.set(key, value);
}

// read confidence

function readConfidence(value: unknown): number | undefined {
	return typeof value === "number" &&
		Number.isFinite(value) &&
		value >= 0 &&
		value <= 1
		? value
		: undefined;
}

// hand artifacts

export function mergeHandArtifacts(hands: readonly HandSnapshot[]): string {
	const files = new Map<string, unknown>();
	const symbols = new Map<string, unknown>();
	const entryPoints = new Map<string, unknown>();
	const scoutOpenQuestions = new Map<string, unknown>();
	const claims = new Map<string, unknown>();
	const openQuestions = new Map<string, unknown>();
	const findings = new Map<string, unknown>();
	const verdicts = new Map<string, unknown>();
	const unparsed: string[] = [];
	let scouts = 0;
	let diggers = 0;
	let critics = 0;
	let scoutConfidence: number | undefined;
	let scoutConfidenceMissing = false;
	let diggerConfidence: number | undefined;
	let diggerConfidenceMissing = false;
	let criticConfidence: number | undefined;
	let criticConfidenceMissing = false;

	for (const hand of hands) {
		if (hand.status !== "done") continue;
		if (
			hand.kind !== "scout" &&
			hand.kind !== "digger" &&
			hand.kind !== "critic"
		)
			continue;

		const artifact = artifactOf(hand);
		if (!artifact) {
			unparsed.push(hand.title);
			continue;
		}

		if (hand.kind === "scout") {
			scouts++;
			for (const item of asArray(artifact.files)) {
				const key = asString(asRecord(item)?.path) ?? JSON.stringify(item);
				addUnique(files, key, item);
			}
			for (const item of asArray(artifact.symbols)) {
				const record = asRecord(item);
				const key = `${asString(record?.name) ?? ""}\u0000${asString(record?.path) ?? ""}`;
				if (key !== "\u0000") addUnique(symbols, key, item);
			}
			for (const item of asArray(artifact.entryPoints)) {
				addUnique(entryPoints, JSON.stringify(item), item);
			}
			for (const item of asArray(artifact.openQuestions)) {
				addUnique(scoutOpenQuestions, JSON.stringify(item), item);
			}
			const confidence = readConfidence(artifact.confidence);
			if (confidence === undefined) scoutConfidenceMissing = true;
			else
				scoutConfidence =
					scoutConfidence === undefined
						? confidence
						: Math.min(scoutConfidence, confidence);
			continue;
		}

		if (hand.kind === "digger") {
			diggers++;
			for (const item of asArray(artifact.claims)) {
				const record = asRecord(item);
				const key = `${asString(record?.claim) ?? ""}\u0000${
					asString(record?.file) ?? ""
				}\u0000${String(record?.line ?? "")}`;
				addUnique(claims, key, item);
			}
			for (const item of asArray(artifact.openQuestions)) {
				addUnique(openQuestions, JSON.stringify(item), item);
			}
			const confidence = readConfidence(artifact.confidence);
			if (confidence === undefined) diggerConfidenceMissing = true;
			else
				diggerConfidence =
					diggerConfidence === undefined
						? confidence
						: Math.min(diggerConfidence, confidence);
			continue;
		}

		critics++;
		for (const item of asArray(artifact.findings)) {
			const record = asRecord(item);
			const key = `${asString(record?.file) ?? ""}\u0000${String(
				record?.line ?? "",
			)}\u0000${asString(record?.problem) ?? ""}`;
			addUnique(findings, key, item);
		}
		if (artifact.verdict !== undefined) {
			addUnique(
				verdicts,
				JSON.stringify(artifact.verdict),
				artifact.verdict,
			);
		}
		const confidence = readConfidence(artifact.confidence);
		if (confidence === undefined) criticConfidenceMissing = true;
		else
			criticConfidence =
				criticConfidence === undefined
					? confidence
					: Math.min(criticConfidence, confidence);
	}

	if (scouts + diggers + critics === 0) {
		return unparsed.length > 0
			? `No mergeable artifacts. These hands did not return JSON: ${unparsed.join(", ")}.`
			: "No completed scout, digger, or critic artifacts to merge.";
	}

	return JSON.stringify({
		...(scouts > 0
			? {
					scout: {
						files: [...files.values()],
						symbols: [...symbols.values()],
						entryPoints: [...entryPoints.values()],
						...(scoutConfidence === undefined || scoutConfidenceMissing
							? {}
							: { confidence: scoutConfidence }),
						openQuestions: [...scoutOpenQuestions.values()],
					},
				}
			: {}),
		...(diggers > 0
			? {
					digger: {
						claims: [...claims.values()],
						...(diggerConfidence === undefined || diggerConfidenceMissing
							? {}
							: { confidence: diggerConfidence }),
						openQuestions: [...openQuestions.values()],
					},
				}
			: {}),
		...(critics > 0
			? {
					critic: {
						findings: [...findings.values()],
						verdicts: [...verdicts.values()],
						...(criticConfidence === undefined || criticConfidenceMissing
							? {}
							: { confidence: criticConfidence }),
					},
				}
			: {}),
		...(unparsed.length > 0 ? { unparsed } : {}),
	});
}

// stable serialize

function stableSerialize(value: unknown): string {
	try {
		return (
			JSON.stringify(value, (_key, item) => {
				if (!item || typeof item !== "object" || Array.isArray(item))
					return item;
				return Object.fromEntries(
					Object.entries(item).sort(([left], [right]) =>
						left.localeCompare(right),
					),
				);
			}) ?? ""
		);
	} catch {
		// bad data
		return String(value);
	}
}

// hash step

function hashStep(value: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index++) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return `${(hash >>> 0).toString(36)}:${value.length}`;
}

// step fingerprint

export function stepFingerprint(turn: AgentTurnContext): string | undefined {
	const calls = turn.message.content.filter(
		(part) => part.type === "toolCall",
	);
	if (calls.length === 0) return undefined;
	const results = new Map(
		turn.toolResults.map((result) => [result.toolCallId, result]),
	);
	const step = calls.map((call) => {
		const result = results.get(call.id);
		const output = textFromContent(result?.content);
		return {
			name: call.name,
			args: call.arguments,
			isError: result?.isError === true,
			output: { length: output.length, digest: hashStep(output) },
		};
	});
	return hashStep(stableSerialize(step));
}

// assistant text

export function lastAssistantText(messages: readonly AgentMessage[]): string {
	const message = findLastAssistant(messages);
	return message ? textFromContent(message.content).trim() : "";
}

// running tools

export function stopRunningTools(hand: HandSnapshot): void {
	for (const item of hand.transcript) {
		if (item.role !== "tool" || item.status !== "running") continue;
		item.status = "error";
		item.result = { content: [{ type: "text", text: "No result" }] };
	}
}

// digest hand

export function digestHand(hand: HandSnapshot): HandDigest {
	return {
		id: hand.id,
		title: hand.title,
		kind: hand.kind,
		status: hand.status,
		chars: hand.result?.length ?? 0,
	};
}

// result window

interface ResultWindow {
	text: string;
	offset: number;
	total: number;
	nextOffset?: number;
}

// window slice

function resultWindow(
	text: string,
	offset: number,
	limit?: number,
): ResultWindow {
	const total = text.length;
	const start = Math.min(Math.max(0, offset), total);
	const end = limit === undefined ? total : Math.min(start + limit, total);
	return {
		text: text.slice(start, end),
		offset: start,
		total,
		...(end < total ? { nextOffset: end } : {}),
	};
}

// read window

export function readWindow(
	offset: number | undefined,
	limit: number | undefined,
): { offset: number; limit: number | undefined } {
	const start = offset ?? 0;
	if (!Number.isInteger(start) || start < 0) {
		throw new Error("offset must be a non-negative integer");
	}
	if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
		throw new Error("limit must be a positive integer");
	}
	return { offset: start, limit };
}

// progress target

function progressTarget(args: unknown): string {
	if (!args || typeof args !== "object") return "";
	const record = args as Record<string, unknown>;

	for (const key of ["path", "command", "pattern", "query", "target", "url"]) {
		const value = record[key];
		if (typeof value !== "string" || !value.trim()) continue;

		const text = sanitizeText(value).replace(/\s+/g, " ").trim();
		return text.length > MAX_PROGRESS_TARGET_CHARS
			? `${text.slice(0, MAX_PROGRESS_TARGET_CHARS)}...`
			: text;
	}

	return "";
}

// running progress

function formatRunningProgress(hand: HandSnapshot): string {
	const last = hand.transcript.at(-1);
	if (!last) return "Starting";

	if (last.role === "tool") {
		const target = progressTarget(last.args);
		const status = last.status === "running" ? "" : ` (${last.status})`;
		return `Last: ${last.name}${target ? ` ${target}` : ""}${status}`;
	}

	if (last.role === "assistant") {
		const text = textFromContent(last.message.content)
			.replace(/\s+/g, " ")
			.trim();
		if (!text) return "Thinking";
		return `Last: ${
			text.length > MAX_PROGRESS_TEXT_CHARS
				? `${text.slice(0, MAX_PROGRESS_TEXT_CHARS)}...`
				: text
		}`;
	}

	return "Starting";
}

// format hand

export function formatHand(
	hand: HandSnapshot,
	offset = 0,
	limit?: number,
): string {
	const header = `${hand.title} · ${handKindLabel(hand.kind)} (${hand.status})`;
	if (hand.status === "failed") {
		return `${header}\n${formatHandFailure(hand.error, HAND_RUN_NEXT)}`;
	}
	if (hand.status === "cancelled") {
		return header;
	}
	if (hand.status === "running") {
		return `${header}\nStill working.\n${formatRunningProgress(hand)}`;
	}

	const window = resultWindow(
		hand.result ?? "Finished without a written result",
		offset,
		limit,
	);
	if (window.offset >= window.total && window.total > 0) {
		return `${header}\n[no more: artifact is ${window.total} characters.]`;
	}
	if (window.nextOffset === undefined) return `${header}\n${window.text}`;

	const shown = window.text.trimEnd();
	return `${header}\n${shown}\n\n[showing characters ${window.offset + 1}-${
		window.offset + window.text.length
	} of ${window.total}. Call action "read" hand "${hand.title}" offset ${
		window.nextOffset
	} for the rest.]`;
}

// SUMMARY ---------------------------------------------------------------------

export function formatHandsSummary(
	hands: readonly HandSnapshot[],
	options?: { offset?: number; limit?: number },
): string {
	return hands
		.map((hand) => formatHand(hand, options?.offset ?? 0, options?.limit))
		.join("\n\n");
}

// hand verb

function handVerb(count: number): string {
	return count === 1 ? "hand is" : "hands are";
}

// abort note

export function handAbortNote(count: number): string {
	return count === 1
		? "The hand was aborted because the user interrupted the turn"
		: `All ${count} hands were aborted because the user interrupted the turn`;
}

// abort note

export function queueHandAbortNote(
	session: {
		sendCustomMessage: (
			message: {
				customType: string;
				content: Array<{ type: "text"; text: string }>;
				display: boolean;
			},
			options: { deliverAs: "nextTurn" },
		) => Promise<void>;
	},
	count: number,
): void {
	void session.sendCustomMessage(
		{
			customType: "hands",
			content: [{ type: "text", text: handAbortNote(count) }],
			display: false,
		},
		{ deliverAs: "nextTurn" },
	);
}

// RENDER ----------------------------------------------------------------------

export function formatHandFinished(hand: HandSnapshot): string {
	return `${formatHand(hand)}\n\nThe other hands may still be running.`;
}

// wait summary

export function formatWaitSummary(
	hands: readonly HandSnapshot[],
	delivered: ReadonlySet<string>,
	limit?: number,
): string {
	const fresh = hands.filter((hand) => delivered.has(hand.id));
	const running = hands.filter((hand) => hand.status === "running").length;
	if (fresh.length === 0) {
		if (running > 0) {
			return (
				`No new hand results. ${running} ${handVerb(running)} still running; ` +
				'action "read" shows progress, action "wait" collects the next reply.'
			);
		}
		return (
			"No new hand results. All finished hands are already collected; use " +
			'action "read" to view one again.'
		);
	}

	const body = fresh.map((hand) => formatHand(hand, 0, limit)).join("\n\n");
	if (running === 0) return body;
	return (
		`${body}\n\n${running} ${handVerb(running)} still running; action "read" shows progress, ` +
		'action "wait" collects the next finished reply.'
	);
}

// started hands

export function formatStartedHands(hands: readonly HandSnapshot[]): string {
	const lines = hands.map((hand) =>
		hand.status === "failed"
			? `${hand.title} · ${handKindLabel(hand.kind)} failed to start\n${formatHandFailure(
					hand.error,
					HAND_START_NEXT,
				)}`
			: `${hand.title} · ${handKindLabel(hand.kind)} started`,
	);
	const hasUsableHand = hands.some((hand) => hand.status !== "failed");
	return `${lines.join("\n")}${
		hasUsableHand
			? `\nUse action "read" to see a running hand's progress or inspect an artifact, ` +
				'action "wait" to collect the next finished reply, or action "talk" with a hand title ' +
				"to keep the conversation going"
			: ""
	}`;
}

// overlap hint

export function overlapHint(
	tasks: ReadonlyArray<{ kind: HandKind; input: Record<string, unknown> }>,
): string | undefined {
	const normalize = (value: string): string =>
		value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
	const roots = tasks
		.map((task, index) => ({
			title: `Hand ${index + 1}`,
			root:
				task.kind === "scout" && typeof task.input.root === "string"
					? normalize(task.input.root.trim())
					: "",
		}))
		.filter((item) => item.root);

	const overlaps: string[] = [];
	for (let left = 0; left < roots.length; left++) {
		for (let right = left + 1; right < roots.length; right++) {
			const a = roots[left];
			const b = roots[right];
			if (!a || !b) continue;
			if (
				a.root === b.root ||
				a.root.startsWith(`${b.root}/`) ||
				b.root.startsWith(`${a.root}/`)
			) {
				overlaps.push(`${a.title} (${a.root}) and ${b.title} (${b.root})`);
			}
		}
	}
	if (overlaps.length === 0) return undefined;
	return (
		`Overlap warning: ${overlaps.join("; ")}. ` +
		"Assign distinct regions or expect duplicate entries"
	);
}
