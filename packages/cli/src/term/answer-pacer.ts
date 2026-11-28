// ANSWER PACER ----------------------------------------------------------------

export interface AnswerPacer {
	push(fullText: string): void;
	tick(): boolean;
	flush(): string;
	reset(): void;
	readonly sourceText: string;
	readonly revealed: string;
	readonly done: boolean;
}

export const ANSWER_PACER_TICK_MS = 40;

export const INSTANT_REVEAL_CHARS = 48;

const DRAIN_TICKS = 4;

const MIN_CHARS_PER_TICK = 1;

const MAX_CHARS_PER_TICK = INSTANT_REVEAL_CHARS;

const FLUSH_REMAINDER_CHARS = 8;

let graphemeSegmenter: Intl.Segmenter | undefined;

// grapheme clusters

function graphemeClusters(text: string): string[] | undefined {
	try {
		graphemeSegmenter ??= new Intl.Segmenter(undefined, {
			granularity: "grapheme",
		});
		return [...graphemeSegmenter.segment(text)].map((part) => part.segment);
	} catch {
		// no segmenter
		return undefined;
	}
}

// advance graphemes

function advanceByGraphemes(
	source: string,
	shown: number,
	count: number,
): number {
	const clusters = graphemeClusters(source.slice(shown));
	if (!clusters) return Math.min(shown + count, source.length);
	let next = shown;
	for (let i = 0; i < count && i < clusters.length; i++)
		next += clusters[i]!.length;
	return next;
}

// answer pacer

export function createAnswerPacer(): AnswerPacer {
	let source = "";
	let shown = 0;

	return {
		push(fullText: string): void {
			source = fullText;
			if (shown > source.length) shown = source.length;
		},
		tick(): boolean {
			const remaining = source.length - shown;
			if (remaining <= 0) return false;
			if (remaining <= FLUSH_REMAINDER_CHARS) {
				shown = source.length;
				return true;
			}
			const slice = Math.min(
				MAX_CHARS_PER_TICK,
				Math.max(MIN_CHARS_PER_TICK, Math.ceil(remaining / DRAIN_TICKS)),
			);
			shown = advanceByGraphemes(source, shown, slice);
			return true;
		},
		flush(): string {
			shown = source.length;
			return source;
		},
		reset(): void {
			source = "";
			shown = 0;
		},
		get sourceText(): string {
			return source;
		},
		get revealed(): string {
			return source.slice(0, shown);
		},
		get done(): boolean {
			return shown >= source.length;
		},
	};
}
