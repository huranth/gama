// TOOL ------------------------------------------------------------------------

import { Type } from "typebox";
import type {
	ExtensionAPI,
	ToolDefinition,
	ToolExposure,
	ToolInfo,
	ToolNamespace,
} from "../../core/ext/types.ts";
import { isRecord } from "../../utils/json.ts";

// CONSTANTS -------------------------------------------------------------------

const STOP_WORDS: ReadonlySet<string> = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"by",
	"for",
	"from",
	"in",
	"is",
	"it",
	"of",
	"on",
	"or",
	"that",
	"the",
	"this",
	"to",
	"with",
]);

// TYPES AND CONSTANTS ---------------------------------------------------------

export interface ToolSearchDocument {
	name: string;
	text: string;
}

// search match

export interface ToolSearchMatch {
	name: string;
	score: number;
}

// tool ranker

export interface ToolRanker {
	rank(
		query: string,
		documents: readonly ToolSearchDocument[],
		limit: number,
	): ToolSearchMatch[];
}

// result tool

export interface ToolSearchResultTool {
	name: string;
	description: string;
}

// tool details

export interface ToolSearchToolDetails {
	loaded: string[];
}

// tool options

export interface ToolSearchToolOptions {
	tools?: Pick<
		ExtensionAPI,
		"getAllTools" | "getActiveTools" | "setActiveTools"
	>;
}

export const DEFAULT_TOOL_SEARCH_LIMIT = 8;

export const toolSearchSchema = Type.Object({
	query: Type.String({ description: "Search query for deferred tools" }),
	limit: Type.Optional(
		Type.Number({
			description: `Max tools to return, ${DEFAULT_TOOL_SEARCH_LIMIT} if omitted`,
		}),
	),
});

export const TOOL_SEARCH_TOOL_NAME = "tool_search";

export const TOOL_SEARCH_DESCRIPTION =
	"# Tool discovery\n\nSearches deferred tool metadata with BM25 and exposes " +
	"the " +
	"matches for the next model call.\n\nSome tools, such as MCP server tools, " +
	"are not " +
	`loaded upfront and need this tool (\`${TOOL_SEARCH_TOOL_NAME}\`) to be ` +
	`found. ` +
	`For MCP tool discovery, always use \`${TOOL_SEARCH_TOOL_NAME}\``;

// RANKING ---------------------------------------------------------------------

function stem(term: string): string {
	if (term.length > 4 && term.endsWith("ies")) return `${term.slice(0, -3)}y`;
	if (term.length > 4 && /(ches|shes|sses|xes|zes)$/.test(term))
		return term.slice(0, -2);
	if (term.length > 3 && term.endsWith("s") && !term.endsWith("ss"))
		return term.slice(0, -1);
	return term;
}

// tokenize

export function tokenize(text: string): string[] {
	return text
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((term) => term.length > 0 && !STOP_WORDS.has(term))
		.map(stem);
}

// GUARDS ----------------------------------------------------------------------

function isSearchable(exposure: ToolExposure): boolean {
	return exposure === "deferred";
}

// schema text

function schemaText(schema: unknown, parts: string[]): void {
	if (!isRecord(schema)) return;
	if (typeof schema.description === "string") parts.push(schema.description);
	if (isRecord(schema.properties)) {
		for (const [name, property] of Object.entries(schema.properties)) {
			parts.push(name);
			schemaText(property, parts);
		}
	}
	schemaText(schema.items, parts);
	for (const key of ["anyOf", "oneOf", "allOf"]) {
		const variants = schema[key];
		if (!Array.isArray(variants)) {
			continue;
		}

		for (const variant of variants) {
			schemaText(variant, parts);
		}
	}
}

// SETUP -----------------------------------------------------------------------

export function createToolSearchDocument(
	tool: Pick<ToolInfo, "name" | "description" | "parameters">,
	namespace?: ToolNamespace,
): ToolSearchDocument {
	const parts = [tool.name, tool.name.replaceAll("_", " "), tool.description];
	schemaText(tool.parameters, parts);
	if (namespace) {
		parts.push(
			namespace.name,
			namespace.description ?? "",
			namespace.instructions ?? "",
		);
	}

	return {
		name: tool.name,
		text: parts.filter((part) => part.trim()).join(" "),
	};
}

// API -------------------------------------------------------------------------

export function createToolSearchToolDefinition(
	options: ToolSearchToolOptions = {},
): ToolDefinition<typeof toolSearchSchema, ToolSearchToolDetails> {
	return {
		name: TOOL_SEARCH_TOOL_NAME,
		label: TOOL_SEARCH_TOOL_NAME,
		description: TOOL_SEARCH_DESCRIPTION,
		promptSnippet:
			"Search for tools that are not loaded yet and load the matches",
		parameters: toolSearchSchema,
		exposure: "model-only",
		async execute(_toolCallId, { query, limit }) {
			if (query.trim() === "") throw new Error("Empty query");
			const max = limit ?? DEFAULT_TOOL_SEARCH_LIMIT;
			if (!Number.isInteger(max) || max <= 0) {
				throw new Error("Invalid limit");
			}

			const tools = options.tools
				? searchAndLoad(options.tools, query, max)
				: [];
			const text =
				tools.length === 0
					? "No matches"
					: `Loaded ${tools.length} ` +
						`tool${tools.length === 1 ? "" : "s"}. ` +
						"They are available from your next call:\n" +
						`${tools
							.map(
								(tool) =>
									`- ${tool.name}: ` +
									`${tool.description.trim().split(/\r?\n/)[0]}`,
							)
							.join("\n")}`;
			return {
				content: [{ type: "text", text }],
				details: { loaded: tools.map((tool) => tool.name) },
			};
		},
	};
}

// CLASSES ---------------------------------------------------------------------

export class Bm25Ranker implements ToolRanker {
	private readonly k1: number;
	private readonly b: number;

	constructor(options: { k1?: number; b?: number } = {}) {
		this.k1 = options.k1 ?? 1.2;
		this.b = options.b ?? 0.75;
	}

	rank(
		query: string,
		documents: readonly ToolSearchDocument[],
		limit: number,
	): ToolSearchMatch[] {
		const queryTerms = [...new Set(tokenize(query))];
		if (queryTerms.length === 0 || documents.length === 0 || limit <= 0)
			return [];

		const termCounts = documents.map((document) => {
			const counts = new Map<string, number>();
			for (const term of tokenize(document.text)) {
				counts.set(term, (counts.get(term) ?? 0) + 1);
			}
			return counts;
		});
		const lengths = termCounts.map((counts) =>
			[...counts.values()].reduce((sum, count) => sum + count, 0),
		);
		const averageLength =
			lengths.reduce((sum, length) => sum + length, 0) / documents.length ||
			1;

		const idf = new Map(
			queryTerms.map((term) => {
				const frequency = termCounts.filter((counts) =>
					counts.has(term),
				).length;
				return [
					term,
					Math.log(
						1 + (documents.length - frequency + 0.5) / (frequency + 0.5),
					),
				] as const;
			}),
		);

		const matches: ToolSearchMatch[] = [];

		documents.forEach((document, index) => {
			const norm =
				this.k1 * (1 - this.b + (this.b * lengths[index]) / averageLength);
			let score = 0;

			for (const term of queryTerms) {
				const count = termCounts[index].get(term);
				if (!count) continue;

				const termScore =
					(idf.get(term) ?? 0) *
					((count * (this.k1 + 1)) / (count + norm));
				score += termScore;
			}

			if (score > 0) matches.push({ name: document.name, score });
		});

		return matches.sort((a, b) => b.score - a.score).slice(0, limit);
	}
}

// HELPERS ---------------------------------------------------------------------

function searchAndLoad(
	tools: NonNullable<ToolSearchToolOptions["tools"]>,
	query: string,
	limit: number,
): ToolSearchResultTool[] {
	const active = tools.getActiveTools();
	const candidates = tools
		.getAllTools()
		.filter(
			(tool) => isSearchable(tool.exposure) && !active.includes(tool.name),
		);
	const documents = candidates.map((tool) =>
		createToolSearchDocument(tool, tool.namespace),
	);
	const matches = new Bm25Ranker().rank(query, documents, limit);
	if (matches.length > 0)
		tools.setActiveTools([...active, ...matches.map((match) => match.name)]);

	const byName = new Map(candidates.map((tool) => [tool.name, tool]));

	return matches.map((match) => ({
		name: match.name,
		description: byName.get(match.name)?.description ?? "",
	}));
}
