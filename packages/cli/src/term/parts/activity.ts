// ACTIVITY --------------------------------------------------------------------

import { existsSync } from "node:fs";
import type {
	Component,
	TUI,
	TuiMouseEvent,
	TuiMouseEventResult,
} from "@huranth/gama-tui";
import {
	sliceByColumn,
	visibleWidth,
	wrapTextWithAnsi,
} from "@huranth/gama-tui";
import { diffLines } from "diff";
import { formatHandErrorBody } from "../../core/hand-failure.ts";
import {
	getToolMeta,
	type ToolKind,
	targetArg,
} from "../../core/tools/meta.ts";
import { resolveToCwd } from "../../core/tools/path-utils.ts";
import { getTextOutput } from "../../core/tools/render-utils.ts";
import { stripAnsi } from "../../utils/ansi.ts";
import { asRecord } from "../../utils/json.ts";
import { formatPathRelativeToCwdOrAbsolute } from "../../utils/paths.ts";
import { sanitizeBinaryOutput } from "../../utils/shell.ts";
import { capitalize } from "../../utils/text.ts";
import { ANSI_RESET, theme } from "../theme/theme.ts";
import { handKindColor, handStatusPaint } from "./hand-colors.ts";
import {
	type CardBody,
	clipToWidth,
	renderCardBodyRows,
} from "./read-content.ts";

// RECORDS ---------------------------------------------------------------------

export interface ActivityRecord {
	toolCallId: string;
	name: string;
	args: unknown;
	status: "pending" | "running" | "success" | "error";
	result?: {
		content: Array<{ type: string; text?: string }>;
		details?: unknown;
	};
	timestamp: number;
	aborted?: boolean;
}

// activity kind

export type ActivityKind = ToolKind;

// live counts

interface LiveCounts {
	added: number;
	removed: number;
}

// activity details

interface ActivityDetails {
	created?: boolean;
	diff?: string;
	matchCount?: number;
	matchLimitReached?: number;
	resultCount?: number;
	results?: number;
}

// card bg

type CardBg = "toolErrorBg" | "toolSuccessBg" | "toolPendingBg" | "handBg";

// CONSTANTS -------------------------------------------------------------------

const HANDS_CARD_WIDTH = 64;

const HANDS_MAX_NAMES = 3;

const HANDS_START_MAX_ROLES = 6;

const INDENT = "  ";

const BODY_INDENT = "    ";

const EXPANDED_LINE_LIMIT = 200;

const MINIMUM_READ_MS = 650;

const LIVE_ROW_WINDOW_MS = 2000;

const HIGHLIGHT_FRAME_MS = 110;

const HIGHLIGHT_WIDTH = 2;

const HIGHLIGHT_HOLD_MS = 220;

const MINIMUM_COMMAND_WIDTH = 16;

const SENTENCE_GAP = 5;

const MINIMUM_SENTENCE_WIDTH = 28;

const CARD_PAD = 2;

const MINIMUM_WRAP_WIDTH = 1;

const WRAP_PAD = 2;

const SHORT_NAME_WIDTH = 24;

// HELPERS ---------------------------------------------------------------------

function cleanText(value: string): string {
	return sanitizeBinaryOutput(stripAnsi(value)).replace(
		/[\x00-\x1f\x7f-\x9f]/g,
		" ",
	);
}

// card bg

function keepCardBg(bg: CardBg, text: string): string {
	const ansi = theme.getBgAnsi(bg);
	return text.split(ANSI_RESET).join(`${ANSI_RESET}${ansi}`);
}

// is running

function isRunning(record: ActivityRecord): boolean {
	return record.status === "pending" || record.status === "running";
}

// args of

function argsOf(record: ActivityRecord): Record<string, unknown> {
	const args = record.args;
	if (!args || typeof args !== "object" || Array.isArray(args)) return {};
	return args as Record<string, unknown>;
}

// details of

function detailsOf(record: ActivityRecord): ActivityDetails {
	const details = record.result?.details;
	if (!details || typeof details !== "object" || Array.isArray(details))
		return {};
	return details as ActivityDetails;
}

// running target

function runningTarget(
	record: ActivityRecord,
	cwd: string,
	maxWidth: number,
): string {
	return targetText(record, cwd, true, maxWidth);
}

// result lines

function resultLines(record: ActivityRecord): string[] {
	return getTextOutput(record.result, false)
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

// plural

function plural(count: number, one: string, many = `${one}s`): string {
	return `${count} ${count === 1 ? one : many}`;
}

// hands action

function handsActionOf(record: ActivityRecord): string {
	const action = argsOf(record).action;
	return typeof action === "string" ? action : "";
}

// hand summary

interface HandSummary {
	id?: string;
	title: string;
	kind?: string;
	status?: string;
	chars: number;
}

// hands info

interface HandsInfo {
	action: string;
	hand?: string;
	total: number;
	collected: number;
	deliveredHands: HandSummary[];
	collectedHands: HandSummary[];
	kinds: string[];
	chars: number;
}

// hand summary

function handSummaryOf(value: unknown): HandSummary | undefined {
	const snapshot = asRecord(value);
	if (!snapshot) return undefined;

	let chars = 0;
	if (typeof snapshot.result === "string") {
		chars = snapshot.result.length;
	} else if (typeof snapshot.chars === "number") {
		chars = snapshot.chars;
	}

	return {
		id: typeof snapshot.id === "string" ? snapshot.id : undefined,
		title: typeof snapshot.title === "string" ? snapshot.title : "hand",
		kind: typeof snapshot.kind === "string" ? snapshot.kind : undefined,
		status: typeof snapshot.status === "string" ? snapshot.status : undefined,
		chars,
	};
}

// hands info

function handsInfoOf(record: ActivityRecord): HandsInfo {
	const args = argsOf(record);
	const details = asRecord(record.result?.details);
	const snapshots = Array.isArray(details?.hands) ? details.hands : [];
	const rawTotal = details?.total;
	const rawCollectedCount = details?.collectedCount;
	const detailTotal =
		typeof rawTotal === "number" && Number.isFinite(rawTotal)
			? rawTotal
			: undefined;
	const detailCollected =
		typeof rawCollectedCount === "number" &&
		Number.isFinite(rawCollectedCount)
			? rawCollectedCount
			: undefined;
	const argsHands = Array.isArray(args.hands) ? args.hands : [];
	const action = handsActionOf(record);
	const hand = typeof args.hand === "string" ? args.hand.trim() : undefined;
	const deliveredIds = new Set(
		Array.isArray(details?.delivered)
			? details.delivered.filter(
					(id): id is string => typeof id === "string",
				)
			: [],
	);
	const rawCollected = Array.isArray(details?.collected)
		? details.collected
		: details?.delivered;
	const collectedIds = new Set(
		Array.isArray(rawCollected)
			? rawCollected.filter((id): id is string => typeof id === "string")
			: [],
	);
	const allHands: HandSummary[] = [];

	for (const value of snapshots) {
		const summary = handSummaryOf(value);
		if (!summary) continue;
		allHands.push(summary);
	}

	const kinds = allHands
		.map((snapshot) => snapshot.kind)
		.filter((kind): kind is string => Boolean(kind));
	if (kinds.length === 0) {
		for (const value of argsHands) {
			const kind = asRecord(value)?.kind;
			if (typeof kind === "string") kinds.push(kind);
		}
	}

	const collectedHistory = Array.isArray(details?.collectedHands)
		? details.collectedHands
				.map(handSummaryOf)
				.filter((summary): summary is HandSummary => summary !== undefined)
		: [];
	const collectedHands =
		collectedHistory.length > 0
			? collectedHistory
			: allHands.filter(
					(snapshot) => snapshot.id && collectedIds.has(snapshot.id),
				);
	const deliveredHands = allHands.filter(
		(snapshot) => snapshot.id && deliveredIds.has(snapshot.id),
	);
	if (action === "read" && deliveredHands.length === 0) {
		const match =
			allHands.find((snapshot) => snapshot.title === hand) ?? allHands[0];
		if (match) {
			deliveredHands.push(match);
			if (match.id && !collectedIds.has(match.id)) {
				collectedIds.add(match.id);
				collectedHands.push(match);
			}
		}
	}

	const total =
		detailTotal ??
		(snapshots.length ||
			argsHands.length ||
			(action === "read" || (action === "wait" && hand) ? 1 : 0));

	return {
		action,
		hand,
		total,
		collected: detailCollected ?? collectedIds.size,
		deliveredHands,
		collectedHands,
		kinds,
		chars: deliveredHands[0]?.chars ?? collectedHands[0]?.chars ?? 0,
	};
}

// hands count

export function handsCountOf(record: ActivityRecord): number {
	if (handsActionOf(record) !== "start") return 0;

	return handsInfoOf(record).total;
}

// failure rows

function handFailureRows(record: ActivityRecord): string[] {
	return formatHandErrorBody(
		stripAnsi(getTextOutput(record.result, false)),
	).split("\n");
}

// hands target

function handsTarget(record: ActivityRecord, maxWidth: number): string {
	const info = handsInfoOf(record);
	if (info.hand) return clipPlain(cleanText(info.hand), maxWidth);

	if (info.action === "wait") {
		if (isRunning(record)) {
			return info.total > 1
				? `the first of ${plural(info.total, "hand")}`
				: "a hand";
		}
		if (info.collected > 0) {
			return info.collected === info.total
				? plural(info.total, "hand")
				: `${info.collected} of ${plural(info.total, "hand")}`;
		}
		return info.total > 0 ? "all hands" : "hands";
	}

	return info.total > 0 ? plural(info.total, "hand") : "hands";
}

// hand names

function handNames(info: HandsInfo): string {
	const names = info.collectedHands
		.slice(0, HANDS_MAX_NAMES)
		.map((hand) => hand.title);
	const rest = info.collectedHands.length - names.length;
	if (rest > 0) names.push(`+${rest}`);
	return names.join(", ");
}

// line count

function lineCount(text: string): number {
	const trimmed = text.replace(/\s+$/, "");
	return trimmed ? trimmed.split("\n").length : 0;
}

// text length

function textLength(value: unknown): number {
	return typeof value === "string" ? value.length : 0;
}

// running text

function runningText(
	record: ActivityRecord,
	cwd: string,
	counts: LiveCounts | undefined,
	maxWidth: number,
): string {
	const target = runningTarget(record, cwd, maxWidth);
	const counter = counts ? counterText(record, counts) : "";
	return [target, counter].filter(Boolean).join("  ");
}

// INTERNAL HELPERS ------------------------------------------------------------

function shortName(value: string): string {
	const text = cleanText(value).trim();
	const first = text.split(/\s+/, 1)[0] ?? text;
	return clipToWidth(first || text, SHORT_NAME_WIDTH);
}

// activity kind

export function activityKind(toolName: string): ActivityKind {
	return getToolMeta(toolName)?.kind ?? "working";
}

// write exists

function writeExists(record: ActivityRecord, cwd: string): boolean {
	const path = activityTargetPath(record);
	if (!path) return false;

	try {
		return existsSync(resolveToCwd(path, cwd));
	} catch {
		// bad path
		return false;
	}
}

// target path

export function activityTargetPath(record: ActivityRecord): string {
	const args = argsOf(record);
	const target =
		args.path ??
		args.file_path ??
		args.filePath ??
		args.url ??
		args.query ??
		args.pattern;
	return typeof target === "string" ? cleanText(target) : "";
}

// FORMATTING ------------------------------------------------------------------

export function formatActivityLine(
	record: ActivityRecord,
	cwd: string,
	maxWidth = Number.POSITIVE_INFINITY,
): string {
	if (isRunning(record)) {
		if (!runningTarget(record, cwd, maxWidth)) return "";

		const detail = runningText(record, cwd, getCounts(record), maxWidth);
		const head = theme.fg("muted", verbsOf(record, cwd).running);
		const tone = isShellTool(record) ? "toolCommand" : "dim";

		return `${INDENT}${head} ${theme.fg(tone, detail)}`;
	}

	return settledSentence(record, cwd, false, maxWidth);
}

// settled sentence

function settledSentence(
	record: ActivityRecord,
	cwd: string,
	highlighted: boolean,
	maxWidth: number,
): string {
	const { done } = verbsOf(record, cwd);
	const target = targetText(record, cwd, false, maxWidth);

	if (record.status === "error") {
		const invocation =
			record.name === "hands"
				? `hands${handsActionOf(record) ? ` ${handsActionOf(record)}` : ""}`
				: shortName(record.name);
		const head = theme.fg("error", invocation);
		const detail = target ? ` ${theme.fg("error", target)}` : "";

		return `${INDENT}${head}${detail}`;
	}

	const rest = [target, tailText(record)].filter(Boolean).join("  ");
	const command = isShellTool(record);
	const detail = command
		? theme.fg("toolCommand", rest)
		: theme.fg("dim", rest);
	const head = highlighted
		? theme.fg("text", theme.bold(done))
		: theme.fg("dim", done);

	return rest ? `${INDENT}${head} ${detail}` : `${INDENT}${head}`;
}

// get counts

function getCounts(record: ActivityRecord): LiveCounts | undefined {
	const fileOp = getToolMeta(record.name)?.fileOp;

	if (fileOp === "write") {
		const content = argsOf(record).content;
		return typeof content === "string"
			? { added: lineCount(content), removed: 0 }
			: undefined;
	}

	if (fileOp === "edit") return diffCounts(record) ?? streamedCounts(record);

	return undefined;
}

// counter text

function counterText(record: ActivityRecord, counts: LiveCounts): string {
	if (getToolMeta(record.name)?.fileOp === "write") {
		return counts.added > 0 ? `+${counts.added}` : "";
	}

	if (counts.added === 0 && counts.removed === 0) return "";

	return `+${counts.added} -${counts.removed}`;
}

// result lines

function visibleResultLines(record: ActivityRecord): string[] {
	return resultLines(record).filter((line) => {
		const text = line.trim();
		if (!text) return false;
		return !/^\[(?:Showing lines |\d+ more lines|Line \d+ is )/.test(text);
	});
}

// tail text

function tailText(record: ActivityRecord): string {
	switch (record.name) {
		case "read": {
			const lines = visibleResultLines(record).length;
			return lines > 0 ? plural(lines, "line") : "";
		}
		case "edit": {
			const counts = diffCounts(record);
			return counts ? `+${counts.added} -${counts.removed}` : "";
		}
		case "write": {
			const created = detailsOf(record).created;
			if (created === true) return "";

			const counts = getCounts(record);
			return counts && counts.added > 0 ? `+${counts.added}` : "";
		}
		case "grep": {
			const details = detailsOf(record);
			const count = details.matchCount ?? visibleResultLines(record).length;
			if (count <= 0) return "";

			const capped =
				typeof details.matchLimitReached === "number" ? "+" : "";
			return `${count}${capped} ${count === 1 ? "match" : "matches"}`;
		}
		case "find":
		case "glob": {
			const count =
				detailsOf(record).resultCount ?? visibleResultLines(record).length;
			return count > 0 ? plural(count, "file") : "";
		}
		default:
			return "";
	}
}

// highlight

function highlight(word: string, phase: number): string {
	const period = word.length + HIGHLIGHT_WIDTH * 2;
	const head = (phase % period) - HIGHLIGHT_WIDTH;
	let out = "";

	for (let index = 0; index < word.length; index++) {
		const letter = word[index] ?? "";
		const distance = Math.abs(index - head);

		if (distance === 0) out += theme.fg("text", letter);
		else if (distance === 1) out += theme.fg("accent", letter);
		else out += theme.fg("muted", letter);
	}

	return out;
}

// add diff

function addDiff(oldText: string, newText: string, totals: LiveCounts): void {
	for (const part of diffLines(oldText, newText)) {
		if (!part.added && !part.removed) continue;

		const lines = part.value.split("\n");
		if (lines[lines.length - 1] === "") lines.pop();

		if (part.added) totals.added += lines.length;
		else totals.removed += lines.length;
	}
}

// shell tool

function isShellTool(record: ActivityRecord): boolean {
	return getToolMeta(record.name)?.shell === true;
}

// verbs of

function verbsOf(
	record: ActivityRecord,
	cwd?: string,
): { running: string; done: string } {
	if (record.name === "hands") {
		switch (handsActionOf(record)) {
			case "read":
				return { running: "reading", done: "read" };
			case "wait":
				return { running: "waiting for", done: "collected" };
			case "note":
				return { running: "noting", done: "noted" };
			case "talk":
				return { running: "talking to", done: "talked to" };
			case "merge":
				return { running: "merging", done: "merged" };
			case "start":
				return { running: "starting", done: "started" };
			default:
				return { running: "working on", done: "used" };
		}
	}

	const meta = getToolMeta(record.name);
	if (!meta) return { running: "working", done: shortName(record.name) };

	if (record.name === "write") {
		const created = detailsOf(record).created;
		if (created === true) return meta.createdVerbs ?? meta.verbs;
		if (created === false) return meta.overwriteVerbs ?? meta.verbs;
		if (isRunning(record) && cwd && writeExists(record, cwd)) {
			return meta.overwriteVerbs ?? meta.verbs;
		}
	}

	return meta.verbs;
}

// target text

function targetText(
	record: ActivityRecord,
	cwd: string,
	withName = false,
	maxWidth = Number.POSITIVE_INFINITY,
): string {
	if (record.name === "hands") return handsTarget(record, maxWidth);

	const meta = getToolMeta(record.name);
	if (!meta?.target) {
		if (record.name === "ls") return ".";
		return withName ? shortName(record.name) : "";
	}

	const args = argsOf(record);
	const raw = targetArg(args, meta.target);
	if (!raw) return record.name === "ls" ? "." : "";

	switch (meta.target.kind) {
		case "command":
			return clipPlain(cleanText(raw).trim(), maxWidth);
		case "query": {
			const text = cleanText(raw);
			const searchPath =
				typeof args.path === "string" ? args.path.trim() : "";
			if (
				record.name === "grep" &&
				text === "^" &&
				searchPath &&
				searchPath !== "."
			) {
				return clipPlain(
					`${text} in ` +
						`${formatPathRelativeToCwdOrAbsolute(searchPath, cwd)}`,
					maxWidth,
				);
			}

			return clipPlain(text, maxWidth);
		}
		case "url":
			return clipPlain(cleanText(raw), maxWidth);
		case "path":
			return formatPathRelativeToCwdOrAbsolute(raw, cwd);
	}
}

// diff counts

function diffCounts(record: ActivityRecord): LiveCounts | undefined {
	const diff = detailsOf(record).diff;
	if (typeof diff !== "string" || !diff.trim()) return undefined;

	let added = 0;
	let removed = 0;

	for (const line of diff.split("\n")) {
		if (line.startsWith("+++") || line.startsWith("---")) continue;

		if (line.startsWith("+")) added++;
		else if (line.startsWith("-")) removed++;
	}

	return { added, removed };
}

// streamed counts

function streamedCounts(record: ActivityRecord): LiveCounts {
	const totals: LiveCounts = { added: 0, removed: 0 };

	const addEdit = (oldText: unknown, newText: unknown) => {
		if (typeof oldText !== "string") return;

		if (typeof newText === "string") addDiff(oldText, newText, totals);
		else totals.removed += lineCount(oldText);
	};

	const args = argsOf(record);

	if (Array.isArray(args.edits)) {
		for (const entry of args.edits) {
			if (!entry || typeof entry !== "object" || Array.isArray(entry))
				continue;

			const { oldText, newText } = entry as Record<string, unknown>;

			addEdit(oldText, newText);
		}
	} else {
		addEdit(args.oldText, args.newText);
	}

	return totals;
}

// clip plain

function clipPlain(value: string, width: number): string {
	if (visibleWidth(value) <= width) return value;
	if (width <= 1) return "...";

	return `${sliceByColumn(value, 0, width - 1)}...`;
}

// edit length

function editLength(entry: unknown): string {
	if (!entry || typeof entry !== "object" || Array.isArray(entry)) return "";

	const edit = entry as Record<string, unknown>;

	return `${textLength(edit.oldText)}:${textLength(edit.newText)}`;
}

// count key

function countKey(args: unknown): string {
	if (!args || typeof args !== "object" || Array.isArray(args)) return "";

	const values = args as Record<string, unknown>;
	const edits = Array.isArray(values.edits)
		? values.edits.map(editLength).join(",")
		: "";

	const contentLength = textLength(values.content);
	const oldLength = textLength(values.oldText);
	const newLength = textLength(values.newText);

	return `${contentLength}|${edits}|${oldLength}:${newLength}`;
}

// line component

export class ActivityLineComponent implements Component {
	record: ActivityRecord;

	private expanded = false;
	private readonly getCwd: () => string;
	private readonly ui?: TUI;

	private highlightTimer?: ReturnType<typeof setTimeout>;
	private settleUntil = 0;

	private cache?: {
		args: unknown;
		key: string;
		status: string;
		counts?: LiveCounts;
	};

	private bodyCache?: {
		record: ActivityRecord;
		body: CardBody;
	};

	private blockCache?: {
		body: CardBody;
		width: number;
		rows: string[];
	};

	private visibleAt = 0;
	private settleSeen = false;
	private holdUntil = 0;
	private holdCounts?: LiveCounts;

	constructor(options: {
		record: ActivityRecord;
		cwd?: () => string;
		ui?: TUI;
	}) {
		this.record = options.record;
		this.getCwd = options.cwd ?? (() => process.cwd());
		this.ui = options.ui;
	}

	// ----------------------------------------------------------------------------
	// GUARDS
	// ----------------------------------------------------------------------------

	get isExpanded(): boolean {
		return this.expanded;
	}

	setRecord(record: ActivityRecord): void {
		this.record = record;
		this.cache = undefined;
		this.bodyCache = undefined;
		this.blockCache = undefined;
	}

	refresh(): void {}

	invalidate(): void {
		this.bodyCache = undefined;
		this.blockCache = undefined;
	}

	dispose(): void {
		if (this.highlightTimer !== undefined) clearTimeout(this.highlightTimer);
		this.highlightTimer = undefined;
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
	}

	toggleExpanded(): void {
		this.expanded = !this.expanded;
	}

	render(width: number): string[] {
		if (this.record.aborted) return [];
		const maxWidth = Math.max(0, Math.floor(width));
		const now = Date.now();

		if (isRunning(this.record)) {
			if (!runningTarget(this.record, this.getCwd(), maxWidth)) {
				return [];
			}
			if (!this.visibleAt) {
				this.visibleAt = now;
			}

			const verb = verbsOf(this.record, this.getCwd()).running;
			const clip = this.commandClip(maxWidth, verb);
			const sentence = this.runningSentence(this.liveCounts(), clip);

			this.armHighlight();

			return this.withBody(sentence, maxWidth);
		}

		this.startHold(now);

		if (this.holdUntil > now) {
			const verb = verbsOf(this.record, this.getCwd()).running;
			const clip = this.commandClip(maxWidth, verb);
			const sentence = this.runningSentence(this.holdCounts, clip);

			this.armHighlight();

			return this.withBody(sentence, maxWidth);
		}

		if (this.holdUntil) {
			this.holdUntil = 0;
			this.settleUntil = now + HIGHLIGHT_HOLD_MS;
		}

		const highlighted = this.isHighlighted();
		const verb = verbsOf(this.record, this.getCwd()).done;
		const clip = this.commandClip(maxWidth, verb);
		const sentence = settledSentence(
			this.record,
			this.getCwd(),
			highlighted,
			clip,
		);

		if (highlighted) this.armHighlight(Math.max(0, this.settleUntil - now));

		return this.withBody(sentence, maxWidth);
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left") return undefined;
		if (event.y < 0) return undefined;
		if (this.record.name === "hands" && this.record.status !== "error")
			return undefined;

		this.toggleExpanded();

		return { handled: true, render: true };
	}

	private commandClip(width: number, verb: string): number {
		if (this.expanded) return Number.POSITIVE_INFINITY;

		return Math.max(
			MINIMUM_COMMAND_WIDTH,
			width - INDENT.length - verb.length - SENTENCE_GAP,
		);
	}

	private isHighlighted(): boolean {
		return this.settleUntil > Date.now();
	}

	private isVisuallyRunning(): boolean {
		return isRunning(this.record) || this.holdUntil > Date.now();
	}

	private armHighlight(delay = HIGHLIGHT_FRAME_MS): void {
		if (this.highlightTimer !== undefined || !this.ui) return;

		this.highlightTimer = setTimeout(() => {
			this.highlightTimer = undefined;
			this.ui?.requestRender();

			if (this.isVisuallyRunning()) {
				this.armHighlight();
			} else if (this.isHighlighted()) {
				this.armHighlight(Math.max(0, this.settleUntil - Date.now()));
			}
		}, delay);

		this.highlightTimer.unref?.();
	}

	private startHold(now: number): void {
		if (this.settleSeen) return;
		this.settleSeen = true;

		const counts = getCounts(this.record);

		if (!this.canHold(now, counts)) {
			if (this.visibleAt) {
				this.settleUntil = now + HIGHLIGHT_HOLD_MS;
			}
			return;
		}

		const start = this.visibleAt > 0 ? this.visibleAt : now;
		this.holdUntil = start + MINIMUM_READ_MS;
		this.holdCounts = counts;
	}

	private canHold(now: number, counts: LiveCounts | undefined): boolean {
		if (!counts || this.record.status === "error" || this.expanded)
			return false;
		if (counts.added === 0 && counts.removed === 0) return false;

		const seenFor =
			this.visibleAt > 0
				? now - this.visibleAt
				: now - this.record.timestamp;

		return (
			seenFor < (this.visibleAt > 0 ? MINIMUM_READ_MS : LIVE_ROW_WINDOW_MS)
		);
	}

	private runningSentence(
		counts: LiveCounts | undefined,
		maxWidth: number,
	): string {
		const phase = Math.floor(Date.now() / HIGHLIGHT_FRAME_MS);
		const head = highlight(
			verbsOf(this.record, this.getCwd()).running,
			phase,
		);
		const detail = runningText(this.record, this.getCwd(), counts, maxWidth);
		const tone = isShellTool(this.record) ? "toolCommand" : "dim";

		return detail
			? `${INDENT}${head} ${theme.fg(tone, detail)}`
			: `${INDENT}${head}`;
	}

	private withBody(sentence: string, width: number): string[] {
		if (this.record.name === "hands" && this.record.status !== "error") {
			const action = handsActionOf(this.record);
			if (action === "wait" || action === "read")
				return this.handsBlock(width);
			if (action === "start") return this.startBlock(width);
		}

		const body = this.bodyRows();
		const cardWidth = this.expanded
			? width
			: Math.min(width, this.sentenceWidth(sentence, width));
		const lines = this.cardBlock(sentence, cardWidth);

		if (body.rows.length > 0) lines.push(...this.bodyBlock(body, cardWidth));

		return lines;
	}

	private bodyRows(): CardBody {
		if (!this.expanded) return { rows: [], total: 0 };
		const done =
			this.record.status === "success" || this.record.status === "error";
		if (done && this.bodyCache?.record === this.record)
			return this.bodyCache.body;

		const body = this.renderBody();
		if (done) this.bodyCache = { record: this.record, body };

		return body;
	}

	private renderBody(): CardBody {
		if (this.record.name !== "hands")
			return renderCardBodyRows(this.record, EXPANDED_LINE_LIMIT);
		if (this.record.status !== "error") return { rows: [], total: 0 };

		const rows = handFailureRows(this.record);

		return { rows, total: rows.length };
	}

	private handsBlock(width: number): string[] {
		const info = handsInfoOf(this.record);
		const cardWidth = Math.min(width, HANDS_CARD_WIDTH);
		if (cardWidth < 1) return [];

		const rows: string[] = [];

		if (info.action === "wait") {
			const total = info.total || info.collected;
			const names = handNames(info);
			if (isRunning(this.record)) {
				rows.push(`${INDENT}${theme.fg("text", theme.bold("Waiting"))}`);
				if (info.collected > 0 && total > 0) {
					rows.push(
						`${INDENT}${theme.fg("muted", `${info.collected} of ${total}`)}${
							names ? `  ${theme.fg("muted", names)}` : ""
						}`,
					);
				}
			} else {
				rows.push(
					`${INDENT}${theme.fg(
						"success",
						theme.bold(
							total > 0
								? `${info.collected} of ${total} collected`
								: "Collected",
						),
					)}`,
				);
				if (names) rows.push(`${INDENT}${theme.fg("muted", names)}`);
			}
		} else {
			const hand = info.deliveredHands[0];
			const title =
				info.hand ??
				hand?.title ??
				(info.total > 0 ? plural(info.total, "hand") : "Hand");
			const status = isRunning(this.record) ? "Reading" : "Done";
			const chars =
				info.chars > 0 ? `${info.chars.toLocaleString()} chars` : "";
			rows.push(`${INDENT}${theme.fg("accent", theme.bold("Reading"))}`);
			rows.push(`${INDENT}${theme.fg(handKindColor(hand?.kind), title)}`);
			rows.push(
				`${INDENT}${handStatusPaint(hand?.status, status)}${
					chars ? `   ${theme.fg("muted", chars)}` : ""
				}`,
			);
		}

		return this.cardRows(rows, cardWidth);
	}

	private startBlock(width: number): string[] {
		const info = handsInfoOf(this.record);
		const cardWidth = Math.min(width, HANDS_CARD_WIDTH);
		if (cardWidth < 1) return [];

		const total = info.total || info.kinds.length;
		const rows = [
			`${INDENT}${theme.fg("text", theme.bold(`${plural(total, "hand")} started`))}`,
		];
		const roles = info.kinds
			.slice(0, HANDS_START_MAX_ROLES)
			.map((kind) => theme.fg(handKindColor(kind), capitalize(kind)));
		const rest = Math.max(0, total - roles.length);
		if (rest > 0) roles.push(theme.fg("muted", `+${rest}`));
		if (roles.length > 0) rows.push(`${INDENT}${roles.join(", ")}`);

		return this.cardRows(rows, cardWidth);
	}

	private paintRows(rows: string[], cardWidth: number, bg: CardBg): string[] {
		return rows.map((row) => {
			const clipped = clipToWidth(row, cardWidth);
			const fill = " ".repeat(
				Math.max(0, cardWidth - visibleWidth(clipped)),
			);

			return theme.bg(
				bg,
				`${keepCardBg(bg, `${clipped}${ANSI_RESET}`)}${fill}`,
			);
		});
	}

	private cardRows(rows: string[], cardWidth: number): string[] {
		const bg = this.cardBg();
		const padding = theme.bg(bg, " ".repeat(cardWidth));
		const text = this.paintRows(rows, cardWidth, bg);

		return [padding, ...text, padding];
	}

	private bodyBlock(body: CardBody, cardWidth: number): string[] {
		if (this.blockCache?.body === body && this.blockCache.width === cardWidth)
			return this.blockCache.rows;

		const bg = this.cardBg();
		const blank = theme.bg(bg, " ".repeat(cardWidth));
		const contentWidth = Math.max(1, cardWidth - 2 - BODY_INDENT.length);

		const wrapped = body.rows.flatMap((row) => {
			const content = row.startsWith(BODY_INDENT)
				? row.slice(BODY_INDENT.length)
				: row;
			return wrapTextWithAnsi(content, contentWidth).map(
				(line) => `${BODY_INDENT}${line}`,
			);
		});
		const shown = wrapped.slice(0, EXPANDED_LINE_LIMIT);
		const hidden =
			body.total - body.rows.length + (wrapped.length - shown.length);
		if (hidden > 0) shown.push(`${BODY_INDENT}... +${hidden} more lines`);

		const painted = this.paintRows(
			shown.map((row) => ` ${row} `),
			cardWidth,
			bg,
		);

		const rows = [blank, ...painted, blank];
		this.blockCache = { body, width: cardWidth, rows };

		return rows;
	}

	private cardBg(): CardBg {
		if (this.record.name === "hands" && this.record.status !== "error")
			return "handBg";
		if (this.record.status === "error") return "toolErrorBg";
		if (this.record.status === "success") return "toolSuccessBg";

		return "toolPendingBg";
	}

	private sentenceWidth(sentence: string, width: number): number {
		const clipped = visibleWidth(clipToWidth(sentence, width)) + CARD_PAD;

		return Math.min(width, Math.max(MINIMUM_SENTENCE_WIDTH, clipped));
	}

	private cardBlock(sentence: string, cardWidth: number): string[] {
		const rows = this.expanded
			? this.wrappedRows(sentence, cardWidth)
			: [clipToWidth(sentence, cardWidth)];
		const bg = this.cardBg();

		const text = this.paintRows(rows, cardWidth, bg);

		const padding = theme.bg(bg, " ".repeat(cardWidth));

		return [padding, ...text, padding];
	}

	private wrappedRows(body: string, cardWidth: number): string[] {
		const indent = /^\s*/.exec(stripAnsi(body))?.[0] ?? "";
		const content = body.slice(indent.length);
		const width = Math.max(
			MINIMUM_WRAP_WIDTH,
			cardWidth - indent.length - WRAP_PAD,
		);

		return wrapTextWithAnsi(content, width).map((row) => `${indent}${row}`);
	}

	private liveCounts(): LiveCounts | undefined {
		const key = countKey(this.record.args);
		const cached = this.cache;

		if (
			cached &&
			cached.args === this.record.args &&
			cached.key === key &&
			cached.status === this.record.status
		) {
			return cached.counts;
		}

		const counts = getCounts(this.record);
		this.cache = {
			args: this.record.args,
			key,
			status: this.record.status,
			counts,
		};

		return counts;
	}
}
