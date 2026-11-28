// CONSTRAINED SAMPLING --------------------------------------------------------

import type { Tool } from "../types.ts";
import { isRecord } from "../utils/record.ts";

// TYPES -----------------------------------------------------------------------

interface JsonSchemaObject {
	[key: string]: unknown;
	type?: unknown;
	properties?: Record<string, JsonSchemaObject | undefined>;
	required?: unknown;
}

// schema keyword

export type UnsupportedStrictSchemaKeywordCheck = (
	key: string,
	value: unknown,
) => boolean;

// constrained sampling

export interface GrammarConstrainedSampling {
	format: "lark" | "regex";
	definition: string;
	inputProperty: string;
}

// json buffer

export interface GrammarToolInputJsonBuffer {
	input: string;
	started: boolean;
	closed: boolean;
}

// CONSTANTS -------------------------------------------------------------------

const ROOT_OBJECT_ERROR = "root schema must have type object";

const UNSUPPORTED_STRICT_SCHEMA_KEYS = [
	"$ref",
	"$defs",
	"definitions",
	"allOf",
	"oneOf",
	"patternProperties",
	"dependentSchemas",
	"dependencies",
	"unevaluatedProperties",
	"propertyNames",
	"contains",
	"prefixItems",
	"not",
	"if",
	"then",
	"else",
] as const;

// CLASSES ---------------------------------------------------------------------

class UnsupportedStrictJsonSchemaError extends Error {}

// INTERNALS -------------------------------------------------------------------

function isJsonSchemaObject(value: unknown): value is JsonSchemaObject {
	return isRecord(value);
}

// schema types

function schemaTypes(schema: JsonSchemaObject): unknown[] {
	if (typeof schema.type === "string") return [schema.type];
	if (Array.isArray(schema.type)) return schema.type;

	return [];
}

// allows null

function schemaAllowsNull(schema: unknown): boolean {
	if (!isJsonSchemaObject(schema)) return false;

	const types = schemaTypes(schema);
	if (types.includes("null")) return true;
	if (schema.const === null) return true;

	const values = Array.isArray(schema.enum) ? schema.enum : [];
	if (values.includes(null)) return true;

	const variants = Array.isArray(schema.anyOf) ? schema.anyOf : [];

	return variants.some((variant) => schemaAllowsNull(variant));
}

// structured schema

function isStructuredSchema(schema: unknown): boolean {
	if (!isJsonSchemaObject(schema)) return false;

	const types = schemaTypes(schema);

	return (
		types.includes("object") ||
		types.includes("array") ||
		schema.properties !== undefined ||
		schema.items !== undefined
	);
}

// API -------------------------------------------------------------------------

export function getJsonSchemaToolParameters(
	tool: Tool,
	strict: boolean | undefined,
): Tool["parameters"] {
	if (strict !== true) return tool.parameters;

	return makeStrictJsonSchema(tool.parameters) as Tool["parameters"];
}

// GRAMMAR STREAMING -----------------------------------------------------------

export function getGrammarToolInput(
	toolName: string,
	arguments_: Record<string, unknown>,
	inputProperty: string,
): string {
	const input = arguments_[inputProperty];
	if (typeof input !== "string") {
		throw new Error(`Grammar argument: ${inputProperty} (${toolName})`);
	}

	return input;
}

// input properties

export function createGrammarToolInputProperties(
	tools: Tool[] | undefined,
	supportsOpenAIGrammarTools: boolean,
): ReadonlyMap<string, string> {
	const properties = new Map<string, string>();

	for (const tool of tools ?? []) {
		const grammar = resolveGrammarConstrainedSampling(
			tool,
			supportsOpenAIGrammarTools,
		);
		if (grammar) properties.set(tool.name, grammar.inputProperty);
	}

	return properties;
}

// RESOLUTION ------------------------------------------------------------------

export function resolveJsonSchemaStrictSampling(
	tool: Tool,
	supportsStrictMode: boolean,
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck,
): boolean | undefined {
	const config = tool.constrainedSampling;
	if (!config || config.type !== "json_schema") return undefined;

	if (!supportsStrictMode) {
		if (config.strict === "require") {
			throw new Error(`Strict unsupported: ${tool.name}`);
		}

		return undefined;
	}

	try {
		makeStrictJsonSchema(tool.parameters, isUnsupportedKeyword);

		return true;
	} catch (error) {
		if (!(error instanceof UnsupportedStrictJsonSchemaError)) throw error;
		if (config.strict !== "require") return undefined;

		throw new Error(`Invalid schema: ${error.message}`);
	}
}

// constrained sampling

export function resolveGrammarConstrainedSampling(
	tool: Tool,
	supportsOpenAIGrammarTools: boolean,
): GrammarConstrainedSampling | undefined {
	const config = tool.constrainedSampling;
	if (!config || config.type !== "grammar") return undefined;
	if (!supportsOpenAIGrammarTools) return undefined;

	const lark = config.variants.openai_lark;
	const regex = config.variants.openai_regex;
	const hasLark = typeof lark === "string" && lark.trim().length > 0;
	const hasRegex = typeof regex === "string" && regex.trim().length > 0;

	if (!hasLark && !hasRegex) {
		throw new Error(`Missing grammar: ${tool.name}`);
	}

	if (hasLark) {
		return {
			format: "lark",
			definition: lark,
			inputProperty: inferGrammarInputProperty(tool),
		};
	}

	if (!regex) {
		throw new Error(`Missing regex: ${tool.name}`);
	}

	return {
		format: "regex",
		definition: regex,
		inputProperty: inferGrammarInputProperty(tool),
	};
}

// input property

function inferGrammarInputProperty(tool: Tool): string {
	const schema = tool.parameters as JsonSchemaObject;
	if (schema.type !== "object") {
		throw new Error("Object schema required");
	}

	const required = schema.required;
	if (
		!Array.isArray(required) ||
		required.length !== 1 ||
		typeof required[0] !== "string"
	) {
		throw new Error("Single property required");
	}

	const inputProperty = required[0];
	const property = schema.properties?.[inputProperty];
	if (!property) {
		throw new Error(`Missing property: ${inputProperty}`);
	}

	if (property.type !== "string") {
		throw new Error(`Invalid property type: ${inputProperty}`);
	}

	return inputProperty;
}

// json delta

export function appendGrammarToolInputJsonDelta(
	buffer: GrammarToolInputJsonBuffer,
	inputProperty: string,
	nextInput: string,
	close: boolean,
): string | undefined {
	if (buffer.closed) {
		if (close && nextInput === buffer.input) return undefined;

		throw new Error(`Late input change: ${inputProperty}`);
	}

	if (!nextInput.startsWith(buffer.input)) {
		throw new Error(`Input went backwards: ${inputProperty}`);
	}

	const inputDelta = nextInput.slice(buffer.input.length);
	if (!close && inputDelta.length === 0) return undefined;

	let delta = "";
	if (!buffer.started) {
		delta += `{${JSON.stringify(inputProperty)}:"`;
		buffer.started = true;
	}

	delta += JSON.stringify(inputDelta).slice(1, -1);
	buffer.input = nextInput;

	if (close) {
		delta += '"}';
		buffer.closed = true;
	}

	return delta;
}

// SCHEMA REWRITE --------------------------------------------------------------

export function makeStrictJsonSchema(
	schema: Tool["parameters"],
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck,
): Record<string, unknown> {
	const cloned: unknown = structuredClone(schema);
	if (!isJsonSchemaObject(cloned)) {
		throw new UnsupportedStrictJsonSchemaError(ROOT_OBJECT_ERROR);
	}

	makeJsonSchemaNodeStrict(cloned, isUnsupportedKeyword);

	if (cloned.type !== "object") {
		throw new UnsupportedStrictJsonSchemaError(ROOT_OBJECT_ERROR);
	}

	return cloned;
}

// GUARDS ----------------------------------------------------------------------

function makeJsonSchemaNodeStrict(
	schema: unknown,
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck,
): void {
	if (!isJsonSchemaObject(schema)) {
		throw new UnsupportedStrictJsonSchemaError(
			"boolean schemas are unsupported",
		);
	}

	assertSupportedKeywords(schema, isUnsupportedKeyword);
	applyStrictAnyOf(schema, isUnsupportedKeyword);
	applyStrictItems(schema, isUnsupportedKeyword);
	applyStrictObject(schema, isUnsupportedKeyword);
}

// supported keywords

function assertSupportedKeywords(
	schema: JsonSchemaObject,
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck,
): void {
	for (const key of UNSUPPORTED_STRICT_SCHEMA_KEYS) {
		if (schema[key] !== undefined) {
			throw new UnsupportedStrictJsonSchemaError(
				`${key} schemas are unsupported`,
			);
		}
	}

	if (!isUnsupportedKeyword) return;

	for (const [key, value] of Object.entries(schema)) {
		if (!isUnsupportedKeyword(key, value)) continue;

		throw new UnsupportedStrictJsonSchemaError(
			`${key}: ${JSON.stringify(value)} is unsupported`,
		);
	}
}

// strict any

function applyStrictAnyOf(
	schema: JsonSchemaObject,
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck,
): void {
	if (schema.anyOf === undefined) return;

	const variants = schema.anyOf;
	if (!Array.isArray(variants) || variants.length === 0) {
		throw new UnsupportedStrictJsonSchemaError(
			"anyOf must contain at least one schema",
		);
	}

	for (const variant of variants) {
		if (isStructuredSchema(variant)) {
			throw new UnsupportedStrictJsonSchemaError(
				"object and array unions are unsupported",
			);
		}

		makeJsonSchemaNodeStrict(variant, isUnsupportedKeyword);
	}
}

// PUBLIC API ------------------------------------------------------------------

function applyStrictItems(
	schema: JsonSchemaObject,
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck,
): void {
	if (schema.items === undefined) return;
	if (Array.isArray(schema.items)) {
		throw new UnsupportedStrictJsonSchemaError(
			"tuple schemas are unsupported",
		);
	}

	makeJsonSchemaNodeStrict(schema.items, isUnsupportedKeyword);
}

// strict object

function applyStrictObject(
	schema: JsonSchemaObject,
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck,
): void {
	const isObjectSchema = schema.type === "object";

	if (schema.properties !== undefined && !isObjectSchema) {
		throw new UnsupportedStrictJsonSchemaError(
			"properties require type object",
		);
	}

	if (!isObjectSchema) return;

	if (
		schema.additionalProperties !== undefined &&
		schema.additionalProperties !== false
	) {
		throw new UnsupportedStrictJsonSchemaError(
			"schema-valued or true additionalProperties is unsupported",
		);
	}

	if (
		schema.properties !== undefined &&
		!isJsonSchemaObject(schema.properties)
	) {
		throw new UnsupportedStrictJsonSchemaError(
			"object properties must be a schema map",
		);
	}

	assertRequiredIsStringArray(schema.required);

	const properties = schema.properties ?? {};
	const names = Object.keys(properties);
	const required = new Set(
		Array.isArray(schema.required) ? schema.required : [],
	);
	if ([...required].some((key) => !names.includes(key))) {
		throw new UnsupportedStrictJsonSchemaError(
			"required contains an unknown property",
		);
	}

	for (const [key, property] of Object.entries(properties)) {
		makeJsonSchemaNodeStrict(property, isUnsupportedKeyword);

		if (!required.has(key) && !schemaAllowsNull(property)) {
			properties[key] = { anyOf: [property, { type: "null" }] };
		}
	}

	schema.required = names;
	schema.additionalProperties = false;
}

// string array

function assertRequiredIsStringArray(required: unknown): void {
	if (required === undefined) return;

	const isValid =
		Array.isArray(required) &&
		required.every((key) => typeof key === "string");
	if (isValid) return;

	throw new UnsupportedStrictJsonSchemaError(
		"object required must be a string array",
	);
}
