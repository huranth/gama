// HAND KINDS ------------------------------------------------------------------

export const HAND_KINDS = {
	scout: {
		description:
			"maps files, symbols, and entry points. Read-only, tools: read, " +
			"grep, find, ls, outline; " +
			"maps evidence, not bug conclusions",
		tools: ["read", "grep", "find", "ls", "outline"],
		prompt:
			"You're a hand, not the coordinator. Map the code and nothing else. " +
			"Report the files, symbols, and entry points that matter, with exact " +
			"paths. " +
			"Say what you checked and what you did not. You know better than a " +
			"rule list: " +
			"choose the clearest complete form for the handoff",
	},
	digger: {
		description:
			"digs into one subsystem or question. Read-only, tools: read, grep, " +
			"find, ls, outline; " +
			"no shell, returns evidence rather than a verified finding",
		tools: ["read", "grep", "find", "ls", "outline"],
		prompt:
			"You're a hand, not the coordinator. Trace one question through the " +
			"code. " +
			"Give evidence with file:line, and name what you could not verify. " +
			"If you only checked a sample, say so. You know better than a rule " +
			"list: " +
			"keep the handoff honest and complete",
	},
	runner: {
		description:
			"runs one command, test or build, tools: bash or powershell, read, " +
			"grep, find, ls; " +
			"no edits, reports the result and confidence",
		tools: ["bash", "powershell", "read", "grep", "find", "ls"],
		prompt:
			"You're a hand, not the coordinator. Run the command once, as given. " +
			"" +
			"If it has a pipe and the earlier stage matters, set pipefail. " +
			"Report the exit code, the first real error, failing tests, and a " +
			"short exact " +
			"output excerpt. Don't paste the whole log, and don't repeat a line. " +
			"" +
			"If the tool gave you a full-output path, include it. You know " +
			"better than a " +
			"rule list: keep the report useful and complete",
	},
	critic: {
		description:
			"independently verifies one claim, suspect, or diff. Read-only, " +
			"tools: read, grep, find, ls, " +
			"outline, bash; run it after a scout or digger, never as a " +
			"first-pass search, reports " +
			"per-target status",
		tools: ["read", "grep", "find", "ls", "outline", "bash"],
		prompt:
			"You're a hand, not the coordinator. Verify the targets or diff. " +
			"Try to refute each claim, cite the line that decides it, and mark " +
			"it " +
			"confirmed, refuted, or unverified. If evidence is missing, say what " +
			"is missing. " +
			"You know better than a rule list: keep the verdict honest and " +
			"complete",
	},
	builder: {
		description:
			"makes the change, runs the checks, finishes it. All tools; the only " +
			"role that edits, " +
			"reports tests and remaining work",
		tools: undefined,
		prompt:
			"You're a hand, not the coordinator. You're the only role that " +
			"edits. " +
			"Make the change, then run the project's own checks. If a scoped " +
			"path is missing, " +
			"report it instead of creating it. If a check fails, report the " +
			"exact failure; don't " +
			"call it pre-existing without evidence. You know better than a rule " +
			"list: keep the " +
			"change small, the code readable, and the report honest",
	},
} as const;

// hand kind

export type HandKind = keyof typeof HAND_KINDS;

// LABELS ----------------------------------------------------------------------

export function handKindLabel(kind: HandKind): string {
	return `${kind} hand`;
}

export const HAND_KIND_HELP = (Object.keys(HAND_KINDS) as HandKind[])
	.map((kind) => `${handKindLabel(kind)}: ${HAND_KINDS[kind].description}`)
	.join(" ");

export const HAND_SYSTEM_PROMPT =
	"You're a hand, not the coordinator. Do the one job you were given, then " +
	"hand back " +
	"what the next agent needs. Keep it focused: what you checked, what you " +
	"found, what is " +
	"still uncertain. Use exact paths and numbers. Quote only lines you " +
	"actually saw. " +
	"If output is long, summarize the logs, not the findings. Never truncate " +
	"the handoff: " +
	"a complete finding matters more than a short reply. Don't use '...' to " +
	"skip content or " +
	"drop an entry. If you catch yourself looping, stop and say what is " +
	"missing. You know " +
	"better than a rule list: choose the clearest complete handoff for this job";
