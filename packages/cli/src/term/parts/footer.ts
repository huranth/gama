// FOOTER ----------------------------------------------------------------------

import { createEmptyUsage } from "@huranth/gama-ai";
import type { Usage } from "@huranth/gama-ai/compat";
import {
	type Component,
	padLine,
	truncateToWidth,
	visibleWidth,
} from "@huranth/gama-tui";
import type { CacheSnapshot } from "../../core/cache/index.ts";
import { formatMoney, formatPercent, hitTone } from "../../core/cache/view.ts";
import { reasoningLevelName } from "../../core/defaults.ts";
import { areExperimentalFeaturesEnabled } from "../../core/experimental.ts";
import type { ReadonlyFooterDataProvider } from "../../core/footer-data-provider.ts";
import type { RunSession } from "../../core/session/session.ts";
import {
	addUsageToTotals,
	createUsageTotals,
	type UsageTotals,
} from "../../core/usage.ts";
import { theme } from "../theme/theme.ts";
import { chip } from "./chip.ts";

// CONSTANTS -------------------------------------------------------------------

const MIN_PADDING = 2;

const CHIP_BG = "userMessageBg";

// TYPES -----------------------------------------------------------------------

interface StreamingUsage {
	usage?: Usage;
	estimatedOutputTokens: number;
	baseEntryCount: number;
	seed: Usage;
}

// session stats

interface SessionStats {
	session: RunSession;
	sessionId: string;
	leafId: string | null;
	entryCount: number;
	limitsModel: unknown;
	streaming?: StreamingUsage;
	usageTotals: UsageTotals;
	cache: CacheSnapshot;
}

// HELPERS ---------------------------------------------------------------------

function sanitizeStatusText(text: string): string {
	return text
		.replace(/[\r\n\t]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

// FORMATTING ------------------------------------------------------------------

export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

// for footer

export function formatCwdForFooter(cwd: string): string {
	const normalized = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
	const index = normalized.lastIndexOf("/");
	if (index === -1) return normalized || cwd;
	return normalized.slice(index + 1) || normalized;
}

// blend usage

function blendUsage(streaming: StreamingUsage): Usage {
	const real = streaming.usage;
	const seed = streaming.seed;
	const estimated = streaming.estimatedOutputTokens;

	return {
		input: real?.input ?? seed.input,
		output: real?.output ?? (estimated > 0 ? estimated : seed.output),
		cacheRead: real?.cacheRead ?? seed.cacheRead,
		cacheWrite: real?.cacheWrite ?? seed.cacheWrite,
		totalTokens: real?.totalTokens ?? seed.totalTokens,
		cost: real && real.cost.total > 0 ? real.cost : seed.cost,
	};
}

// DISPLAY ---------------------------------------------------------------------

export class FooterComponent implements Component {
	private session: RunSession;
	private footerData: ReadonlyFooterDataProvider;
	private sessionStats?: SessionStats;
	private streaming?: StreamingUsage;

	constructor(session: RunSession, footerData: ReadonlyFooterDataProvider) {
		this.session = session;
		this.footerData = footerData;
	}

	// writer ---------------------------------------------------------------------

	setSession(session: RunSession): void {
		this.session = session;
	}

	setStreamingUsage(usage?: Usage, estimatedOutputTokens = 0): void {
		if (!this.streaming) {
			this.streaming = {
				usage,
				estimatedOutputTokens,
				baseEntryCount: this.session.sessionManager.getEntryCount(),
				seed: this.getLastRequestUsage(),
			};
			return;
		}

		this.streaming = { ...this.streaming, usage, estimatedOutputTokens };
	}

	clearStreamingUsage(): void {
		this.streaming = undefined;
	}

	invalidate(): void {}

	dispose(): void {}

	// reader ---------------------------------------------------------------------

	private getLastRequestUsage(): Usage {
		const entries = this.session.sessionManager.getEntries();

		for (let index = entries.length - 1; index >= 0; index -= 1) {
			const entry = entries[index];

			if (entry.type === "message" && entry.message.role === "assistant") {
				return entry.message.usage;
			}
			if (
				entry.type === "message" &&
				entry.message.role === "toolResult" &&
				entry.message.usage
			) {
				return entry.message.usage;
			}
			if (entry.type === "usage") return entry.usage;
		}

		return createEmptyUsage();
	}

	// ----------------------------------------------------------------------------
	// READERS
	// ----------------------------------------------------------------------------

	private getSessionStats(): SessionStats {
		const sessionManager = this.session.sessionManager;
		const entryCount = sessionManager.getEntryCount();
		const sessionId = sessionManager.getSessionId();
		const leafId = sessionManager.getLeafId();
		const limitsModel = this.session.routedModel?.model ?? this.session.model;
		const streaming =
			this.streaming && this.streaming.baseEntryCount < entryCount
				? undefined
				: this.streaming;
		const cached = this.sessionStats;

		if (
			cached &&
			cached.session === this.session &&
			cached.sessionId === sessionId &&
			cached.leafId === leafId &&
			cached.entryCount === entryCount &&
			cached.limitsModel === limitsModel &&
			cached.streaming === streaming
		) {
			return cached;
		}

		const usageTotals = createUsageTotals();

		for (const entry of sessionManager.getEntries()) {
			if (entry.type === "usage") {
				addUsageToTotals(usageTotals, entry.usage);
			} else if (
				entry.type === "message" &&
				entry.message.role === "assistant"
			) {
				addUsageToTotals(usageTotals, entry.message.usage);
			} else if (
				entry.type === "message" &&
				entry.message.role === "toolResult" &&
				entry.message.usage
			) {
				addUsageToTotals(usageTotals, entry.message.usage);
			} else if (
				(entry.type === "branch_summary" || entry.type === "compaction") &&
				entry.usage
			) {
				addUsageToTotals(usageTotals, entry.usage);
			}
		}

		if (streaming) addUsageToTotals(usageTotals, blendUsage(streaming));

		this.sessionStats = {
			session: this.session,
			sessionId,
			leafId,
			entryCount,
			limitsModel,
			streaming,
			usageTotals,
			cache: this.session.cacheSnapshot(),
		};
		return this.sessionStats;
	}

	render(width: number): string[] {
		const { usageTotals, cache } = this.getSessionStats();
		const dim = (text: string) => theme.fg("dim", text);

		const hitValue =
			cache.rates.length === 0
				? dim("n/a")
				: theme.fg(hitTone(cache.latest), formatPercent(cache.latest));
		const costSegment = theme.fg("muted", formatMoney(usageTotals.cost));

		const experimental = areExperimentalFeaturesEnabled()
			? theme.fg("warning", "xp")
			: undefined;
		const rightSide = this.modelLabel();

		const buildLeft = (options: { cost: boolean }) => {
			const stats = options.cost ? `${hitValue}  ${costSegment}` : hitValue;
			let left = `${dim("cache")} ${chip(stats, CHIP_BG)}`;
			if (experimental) left += `  ${experimental}`;
			return left;
		};
		const fits = (left: string) =>
			visibleWidth(left) + MIN_PADDING + visibleWidth(rightSide) <= width;

		let statsLeft = buildLeft({ cost: true });
		if (!fits(statsLeft)) statsLeft = buildLeft({ cost: false });

		let statsLeftWidth = visibleWidth(statsLeft);
		if (statsLeftWidth > width) {
			statsLeft = truncateToWidth(statsLeft, width, dim("..."));
			statsLeftWidth = visibleWidth(statsLeft);
		}

		const availableForRight = width - statsLeftWidth - MIN_PADDING;
		let statsLine = statsLeft;

		if (availableForRight > 0) {
			const visibleRight = truncateToWidth(rightSide, availableForRight, "");
			const gap = Math.max(
				0,
				width - statsLeftWidth - visibleWidth(visibleRight),
			);
			statsLine =
				padLine(statsLeft, statsLeftWidth + gap) +
				theme.fg("muted", visibleRight);
		}

		const lines = [statsLine];
		const extensionStatuses = this.footerData.getExtensionStatuses();

		if (extensionStatuses.size > 0) {
			const sortedStatuses = Array.from(extensionStatuses.entries())
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([, text]) => sanitizeStatusText(text));
			const statusLine = sortedStatuses.join(" ");
			lines.push(truncateToWidth(statusLine, width, theme.fg("dim", "...")));
		}

		return lines;
	}

	private modelLabel(): string {
		const state = this.session.state;
		const model = state.model;
		const modelName =
			model && model.api !== "unknown" ? model.id : "no-model";
		const thinkingLevel = state.thinkingLevel || "off";
		let label = `${modelName} ${chip(reasoningLevelName(thinkingLevel), CHIP_BG)}`;

		const routed = this.session.routedModel;
		if (routed) {
			const level = routed.thinkingLevel
				? ` ${chip(reasoningLevelName(routed.thinkingLevel), CHIP_BG)}`
				: "";
			label += ` on ${routed.model.id}${level}`;
		}

		return label;
	}
}
