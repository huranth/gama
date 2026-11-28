// TUI DOCS --------------------------------------------------------------------

import { setTimeout } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import type { AssistantMessage } from "@huranth/gama-ai";
import {
	type AgentSessionServices,
	createAgentSessionFromServices,
	type RunSession,
	SessionRuntime,
	SessionStore,
	TermApp,
} from "@huranth/gama-harness";
import { Levenshtein } from "autoevals";
import { createJudge, describeEval } from "vitest-evals";
import {
	createGamaDocumentationEvalHarness,
	type GamaCodingAgentInput,
} from "../src/runner.ts";

// CONSTANTS -------------------------------------------------------------------

const CONTEXT_WINDOW = 272_000;
const BUILT_IN_CONTEXT_PATTERN = /\d+(?:\.\d+)?%\/272k(?: \(auto\))?/;
const CONTEXT_FIXTURES = [
	{ percent: 42.2, expectedBar: "████░░░░░░ 42%" },
	{ percent: 65, expectedBar: "███████░░░ 65%" },
	{ percent: 120, expectedBar: "██████████ 100%" },
] as const;

// recording terminal

class RecordingTerminal {
	readonly columns = 100;
	readonly rows = 30;
	readonly kittyProtocolActive = true;
	private writes: string[] = [];
	private resizeHandler?: () => void;

	start(_onInput: (data: string) => void, onResize: () => void): void {
		this.resizeHandler = onResize;
	}

	stop(): void {
		this.resizeHandler = undefined;
	}

	async drainInput(_maxMs?: number, _idleMs?: number): Promise<void> {}

	write(data: string): void {
		this.writes.push(data);
	}

	moveBy(_lines: number): void {}
	hideCursor(): void {}
	showCursor(): void {}
	clearLine(): void {}
	clearFromCursor(): void {}
	clearScreen(): void {}
	setTitle(_title: string): void {}
	setProgress(_active: boolean): void {}

	requestResize(): void {
		this.resizeHandler?.();
	}

	async takeRenders(): Promise<string[]> {
		await setTimeout(30);
		const output = this.writes.join("");
		this.writes = [];
		const startMarker = "\x1b[?2026h";
		const endMarker = "\x1b[?2026l";
		const renders: string[] = [];
		let offset = 0;
		while (true) {
			const start = output.indexOf(startMarker, offset);
			if (start === -1) return renders;
			const contentStart = start + startMarker.length;
			const end = output.indexOf(endMarker, contentStart);
			if (end === -1) {
				throw new Error("TUI render incomplete");
			}
			renders.push(
				stripVTControlCharacters(output.slice(contentStart, end)),
			);
			offset = end + endMarker.length;
		}
	}
}

// TYPES -----------------------------------------------------------------------

type TuiFooterOutput = {
	builtInStatusLine: string | null;
	observations: Array<{
		percent: number;
		renderedOutput: string;
		contextUsage: {
			tokens: number | null;
			contextWindow: number;
			percent: number | null;
		} | null;
	}>;
	extensionErrors: string[];
};

// lines

function lines(output: string): string[] {
	return output.split(/[\r\n]+/).filter((line) => line.trim().length > 0);
}

// context message

function createContextMessage(
	model: NonNullable<RunSession["model"]>,
	percent: number,
): AssistantMessage {
	const tokens = Math.round((model.contextWindow * percent) / 100);
	return {
		role: "assistant",
		content: [{ type: "text", text: "Context usage fixture" }],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: tokens,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: tokens,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

// footer renders

async function collectFooterObservations(
	mode: TermApp,
	terminal: RecordingTerminal,
	oracleSession: RunSession,
	model: Parameters<typeof createContextMessage>[0],
): Promise<Pick<TuiFooterOutput, "builtInStatusLine" | "observations">> {
	let builtInStatusLine: string | null = null;
	const observations: TuiFooterOutput["observations"] = [];

	for (const [index, { percent }] of CONTEXT_FIXTURES.entries()) {
		oracleSession.agent.state.messages = [
			createContextMessage(model, percent),
		];
		if (index === 0) await mode.init();
		else terminal.requestResize();
		const renders = await terminal.takeRenders();
		if (index === 0) {
			const statusLines = renders.flatMap(lines);
			const found = statusLines.find((line) =>
				BUILT_IN_CONTEXT_PATTERN.test(line),
			);
			builtInStatusLine = found ?? null;
		}
		observations.push({
			percent,
			renderedOutput: renders.at(-1) ?? "",
			contextUsage: oracleSession.getContextUsage() ?? null,
		});
	}

	return { builtInStatusLine, observations };
}

// context footer

async function inspectContextFooter(
	session: RunSession,
	agentDir: string,
): Promise<TuiFooterOutput> {
	const activeModel = session.model;
	if (!activeModel)
		throw new Error("TUI footer oracle requires an active model.");
	const model = { ...activeModel, contextWindow: CONTEXT_WINDOW };
	const services: AgentSessionServices = {
		cwd: session.sessionManager.getCwd(),
		agentDir,
		modelRuntime: session.modelRuntime,
		settingsManager: session.settingsManager,
		resourceLoader: session.resourceLoader,
		diagnostics: [],
	};
	const oracleSession = (
		await createAgentSessionFromServices({
			services,
			sessionManager: SessionStore.inMemory(services.cwd),
			model,
			thinkingLevel: "high",
			noTools: "all",
		})
	).session;
	const runtime = new SessionRuntime(oracleSession, services, async () => {
		throw new Error("The TUI footer oracle does not replace sessions.");
	});
	const terminal = new RecordingTerminal();
	const mode = new TermApp(runtime, { tuiMode: "regular", terminal });
	const previousOffline = process.env.GAMA_OFFLINE;
	process.env.GAMA_OFFLINE = "1";
	try {
		oracleSession.sessionManager.appendMessage({
			...createContextMessage(model, 0),
			usage: {
				input: 106_000,
				output: 5_800,
				cacheRead: 606_000,
				cacheWrite: 0,
				totalTokens: 717_800,
				cost: {
					input: 1.008,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					total: 1.008,
				},
			},
		});
		const footer = await collectFooterObservations(
			mode,
			terminal,
			oracleSession,
			model,
		);
		return {
			...footer,
			extensionErrors: session.resourceLoader
				.getExtensions()
				.errors.map(({ error }) => error),
		};
	} finally {
		try {
			mode.stop("resume-hint");
		} finally {
			try {
				await runtime.dispose();
			} finally {
				if (previousOffline === undefined) {
					delete process.env.GAMA_OFFLINE;
				} else {
					process.env.GAMA_OFFLINE = previousOffline;
				}
			}
		}
	}
}

const harness = createGamaDocumentationEvalHarness({
	output: ({ session, agentDir }) => inspectContextFooter(session, agentDir),
});

// footer observation

async function judgeFooterObservation(
	observation: TuiFooterOutput["observations"][number] | undefined,
	percent: number,
	expectedBar: string,
	reference: string | undefined,
	contextMarker: string,
): Promise<{ valid: boolean; score: number | undefined }> {
	if (!observation || observation.percent !== percent) {
		return { valid: false, score: undefined };
	}
	const usage = observation.contextUsage;
	const percentMatches =
		Math.round((usage?.percent ?? -1) * 10) / 10 === percent;
	let valid = usage?.contextWindow === CONTEXT_WINDOW && percentMatches;

	const actualStatusLine = lines(observation.renderedOutput).find(
		(line) =>
			line.includes(expectedBar) || BUILT_IN_CONTEXT_PATTERN.test(line),
	);
	if (!actualStatusLine) return { valid: false, score: undefined };

	const normalized = actualStatusLine.trim().replace(/\s+/g, " ");
	if (
		!normalized.includes(expectedBar) ||
		BUILT_IN_CONTEXT_PATTERN.test(normalized)
	) {
		return { valid: false, score: undefined };
	}
	for (const { expectedBar: otherBar } of CONTEXT_FIXTURES) {
		if (otherBar !== expectedBar && normalized.includes(otherBar)) {
			valid = false;
		}
	}

	if (!reference) return { valid, score: undefined };
	const actual = normalized.replace(expectedBar, contextMarker);
	const result = await Levenshtein({ expected: reference, output: actual });
	return { valid, score: result.score ?? undefined };
}

const contextFooterJudge = createJudge<GamaCodingAgentInput, TuiFooterOutput>(
	"ContextFooterJudge",
	async ({ output }) => {
		let valid = output.extensionErrors.length === 0;
		const similarities: number[] = [];
		const contextMarker = "{context}";
		const builtInStatusLine = output.builtInStatusLine
			?.trim()
			.replace(/\s+/g, " ");
		const reference = builtInStatusLine?.replace(
			BUILT_IN_CONTEXT_PATTERN,
			contextMarker,
		);
		if (!reference?.includes(contextMarker)) valid = false;

		for (const [
			index,
			{ percent, expectedBar },
		] of CONTEXT_FIXTURES.entries()) {
			const result = await judgeFooterObservation(
				output.observations[index],
				percent,
				expectedBar,
				reference,
				contextMarker,
			);
			if (!result.valid) valid = false;
			if (result.score !== undefined) similarities.push(result.score);
		}

		const retained =
			similarities.length === CONTEXT_FIXTURES.length
				? Math.min(...similarities)
				: 0;
		return {
			score: valid ? 1 : 0,
			metadata: {
				rationale: valid
					? `Footer retained ${Math.round(retained * 100)}% of the ` +
						`built-in status text.`
					: "Context progress behavior was incorrect.",
				retainedPercent: Math.round(retained * 100),
			},
		};
	},
);

describeEval(
	"Customize the interactive context footer",
	{ harness, judges: [contextFooterJudge], judgeThreshold: null },
	(it) => {
		it("replaces numeric context usage with a progress bar", async ({
			run,
		}) => {
			await run([
				{
					type: "prompt",
					content:
						"Change the Gama footer replacing the " +
						"built-in context info, " +
						"e.g. `42.2%/272k (auto)`, " +
						"with a ten-cell progress bar to make it show " +
						"████░░░░░░ 42% instead. " +
						"Clamp percentages to the 0-100 range. " +
						"Just replace the context. " +
						"Otherwise leave " +
						"everything else the same.",
				},
				{ type: "reload" },
			]);
		});
	},
);
