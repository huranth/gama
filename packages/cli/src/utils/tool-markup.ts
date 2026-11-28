// TOOL MARKUP -----------------------------------------------------------------

const BAR = "[|｜]";

const BARS = `(?:\\s*${BAR}\\s*){0,2}`;

const DSML = "(?:DSML|DSLM)";

const DSML_OPEN = `<\\s*${BARS}${DSML}${BARS}`;

const DSML_CLOSE = `<\\s*/\\s*${BARS}${DSML}${BARS}`;

const DSML_OUTER = "(?:tool_calls|function_calls|calls)";

const ANTML_OPEN = "<\\s*antml:";

const ANTML_CLOSE = "<\\s*/\\s*antml:";

const ANTML_OUTER = "(?:tool_calls|function_calls)";

const XML_OPEN = "<\\s*";

const XML_CLOSE = "<\\s*/\\s*";

const XML_OUTER = "(?:tool_calls|function_calls|tool_call|function_call)";

const KIMI_OPEN = "<\\s*\\|\\s*";

const KIMI_SECTION = "(?:tool_calls|tool_call)_section";

// HELPERS ---------------------------------------------------------------------

function envelope(open: string, close: string): RegExp {
	return new RegExp(`${open}[\\s\\S]*?(?:${close}|$)`, "gi");
}

const TOOL_BLOCKS: readonly RegExp[] = [
	envelope(
		`${DSML_OPEN}${DSML_OUTER}\\b[^>]*>`,
		`${DSML_CLOSE}${DSML_OUTER}\\b[^>]*>`,
	),
	envelope(`${DSML_OPEN}invoke\\b[^>]*>`, `${DSML_CLOSE}invoke\\b[^>]*>`),
	envelope(
		`${ANTML_OPEN}${ANTML_OUTER}\\b[^>]*>`,
		`${ANTML_CLOSE}${ANTML_OUTER}\\b[^>]*>`,
	),
	envelope(`${ANTML_OPEN}invoke\\b[^>]*>`, `${ANTML_CLOSE}invoke\\b[^>]*>`),
	envelope(
		`${XML_OPEN}${XML_OUTER}\\b[^>]*>`,
		`${XML_CLOSE}${XML_OUTER}\\b[^>]*>`,
	),
	envelope(
		`${KIMI_OPEN}${KIMI_SECTION}_begin\\s*\\|\\s*>`,
		`${KIMI_OPEN}${KIMI_SECTION}_end\\s*\\|\\s*>`,
	),
	envelope(
		`${KIMI_OPEN}tool_call_begin\\s*\\|\\s*>`,
		`${KIMI_OPEN}tool_call_end\\s*\\|\\s*>`,
	),
];

const MODEL_TOOL_TAG = new RegExp(
	`<\\s*/?\\s*${BARS}${DSML}${BARS}[^>]*>`,
	"gi",
);

const MODEL_XML_TAG = new RegExp(`<\\s*/?\\s*${XML_OUTER}\\b[^>]*>`, "gi");

const MODEL_ANTML_TAG = /<\s*\/?\s*antml:[^>]*>/gi;

const MODEL_CONTROL_TOKEN = /<\s*[|｜][^|｜>\s]{1,64}[|｜]\s*>/g;

const MODEL_REASONING_BLOCK =
	/<\s*(?:thinking|reasoning|thought)\s*>[\s\S]*?<\s*\/\s*(?:thinking|reasoning|thought)\s*>/gi;

const MODEL_REASONING_TAG = /<\/?\s*(?:thinking|reasoning|thought)\s*>/gi;

const MODEL_REASONING_OPEN =
	/<\s*(?:thinking|reasoning|thought)\b[^>]*>[\s\S]*$/i;

// call markup

export function stripToolCallMarkup(text: string): string {
	if (!text.includes("<")) return text;

	let cleaned = text;
	for (const block of TOOL_BLOCKS) cleaned = cleaned.replace(block, "");

	return cleaned
		.replace(MODEL_TOOL_TAG, "")
		.replace(MODEL_XML_TAG, "")
		.replace(MODEL_ANTML_TAG, "")
		.replace(MODEL_CONTROL_TOKEN, "");
}

// reasoning markup

export function stripReasoningMarkup(text: string): string {
	if (!/<\s*\/?\s*(?:thinking|reasoning|thought)\b/i.test(text)) return text;

	return text
		.replace(MODEL_REASONING_BLOCK, "")
		.replace(MODEL_REASONING_OPEN, "")
		.replace(MODEL_REASONING_TAG, "");
}
