// CONVERSATION SUMMARY --------------------------------------------------------

// CONSTANTS -------------------------------------------------------------------

const FIRST_SUMMARY_SHARE = 0.2;
const FIRST_SUMMARY_MAX_TOKENS = 40_000;
const SUMMARY_GROWTH_SHARE = 0.15;
const SUMMARY_GROWTH_MAX_TOKENS = 30_000;
const SUMMARY_TARGET_SHARE = 0.1;
const SUMMARY_IDLE_MS = 5 * 60 * 1000;
const MIN_TRANSLATED_SECTIONS = 6;
const MIN_SUMMARY_CHARS = 200;

export const COMPACTION_SUMMARY_MAX_TOKENS = 16_384;

// THRESHOLDS ------------------------------------------------------------------

export function summaryIdleMs(): number {
	return SUMMARY_IDLE_MS;
}

// THRESHOLDS ------------------------------------------------------------------

export function summaryThresholds(contextBudget: number): {
	first: number;
	growth: number;
} {
	return {
		first: Math.min(
			FIRST_SUMMARY_MAX_TOKENS,
			Math.floor(contextBudget * FIRST_SUMMARY_SHARE),
		),
		growth: Math.min(
			SUMMARY_GROWTH_MAX_TOKENS,
			Math.floor(contextBudget * SUMMARY_GROWTH_SHARE),
		),
	};
}

// target tokens

export function summaryTargetTokens(contextBudget: number): number {
	return Math.min(
		COMPACTION_SUMMARY_MAX_TOKENS,
		Math.floor(contextBudget * SUMMARY_TARGET_SHARE),
	);
}

// summary due

export function summaryIsDue(params: {
	contextTokens: number;
	contextBudget: number;
	latestContextTokens: number | undefined;
}): boolean {
	const { first, growth } = summaryThresholds(params.contextBudget);
	if (params.latestContextTokens === undefined) {
		return params.contextTokens >= first;
	}
	return params.contextTokens - params.latestContextTokens >= growth;
}

// PROMPT AND REPLY ------------------------------------------------------------

export function buildConversationSummaryPrompt(targetTokens: number): string {
	return `Stop working on the task. Write a structured summary of this whole conversation.
The summary replaces the conversation history. Another agent continues the work from it, with the same system prompt and tools, so it must be able to continue without the original messages.

Summarize what the user and the assistant said and did. Do not restate the system prompt, repository instructions or environment details: the next agent gets them separately. If the conversation starts with an earlier summary, merge it into this one. Newer messages take precedence over it.

Use exactly this format. Write "(none)" for an empty section.

## Objective
- [one or two sentences: what the user wants to accomplish]

## Requirements
- [constraints, preferences and scope limits the user stated; keep their exact wording when it matters]

## Decisions
- [decisions made and why]

## Work State
### Completed
- [finished items relevant to the objective, including from earlier summaries. Name each outcome and any check that confirmed it]
### Active
- [for each unfinished item, say what has already changed and what remains to do or verify]
### Blocked
- [what blocks progress, and why]

## Next Move
1. [the next actions, in order]

## Relevant Files
- \`path\`: [why it matters, what changed in it]

## Important Context
- [facts the next agent cannot easily find again: exact commands, error messages, values, identifiers, URLs, and test or build results]

## Latest Exchange
- [the user's latest message, and what the assistant last did or answered]

Rules:
- Use short single-line bullets, not paragraphs.
- Prefer short references over restating details. Leave out what the next agent can get again from the code or files.
- Keep exact file paths, symbols, commands, error text and identifiers.
- Keep user requests that are still open, with their exact wording. Drop the ones newer messages resolved.
- Keep the state of changes: uncommitted, committed, pushed, in review or merged.
- Name each image the user attached or a tool showed, by file name when it has one, with what it showed. The next agent cannot see any of them and must open the file again to look.
- Keep every heading exactly as written here, in English. Write the text under the headings in the language the user writes in.
- Keep the summary under about ${targetTokens} tokens.
- Do not call tools. Do not continue the task. Return only the summary, with no preamble.`;
}

// PARSE -----------------------------------------------------------------------

export function conversationSummaryFromReply(reply: string): string {
	const text = reply.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
	const english = text.indexOf("## Objective");
	if (english >= 0) return text.slice(english).trim();
	const sections = [...text.matchAll(/^## /gm)];
	if (sections.length >= MIN_TRANSLATED_SECTIONS) {
		return text.slice(sections[0].index).trim();
	}
	return "";
}

// GUARDS ----------------------------------------------------------------------

export function isUsableConversationSummary(text: string): boolean {
	return text.trim().length >= MIN_SUMMARY_CHARS;
}
