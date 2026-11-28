// DOCS ------------------------------------------------------------------------

import { copyJson, type JsonValue } from "@huranth/gama-bus";
import type { Op } from "@huranth/gama-bus/delta";
import { idFromNumber } from "./ids.ts";
import type {
	CheckpointInfo,
	CommonDocDefinition,
	ConversationDocFamilyToken,
	ConversationDocToken,
	ConversationId,
	DocDefinition,
	DocFamilyDefinition,
	DocFamilyToken,
	DocToken,
	DocumentAddress,
	DocumentCreate,
	DocumentId,
	DocumentRecord,
	DocumentSemantics,
	Id,
	JsonObject,
	LatestConversationSemantics,
	RewindableConversationDocFamilyToken,
	RewindableConversationDocToken,
	RewindableConversationSemantics,
	SessionDocFamilyToken,
	SessionDocToken,
	StoredDocument,
	TaskDocFamilyToken,
	TaskDocToken,
	TaskId,
} from "./types.ts";

// TYPES -----------------------------------------------------------------------

type FamilyInput<T extends JsonObject, I extends JsonValue> = Omit<
	CommonDocDefinition<T>,
	"initial"
> & {
	readonly family: true;
	initial(seed: I): T;
};

// doc definition

export type AnyDocDefinition = DocumentSemantics & {
	readonly kind: string;
	readonly version: number;
	readonly family?: true;
	initial(seed?: JsonValue): JsonObject;
	migrate?(value: JsonObject, fromVersion: number): JsonObject;
	checkpointWhen?(
		value: Readonly<JsonObject>,
		ops: readonly Op[],
		info: CheckpointInfo,
	): boolean;
};

// doc token

export type AnyDocToken = { readonly definition: AnyDocDefinition };

// resolved address

export type ResolvedAddress = {
	readonly address: DocumentAddress;
	readonly id: string;
	readonly nextArgument: number;
};

// HELPERS ---------------------------------------------------------------------

function validateDefinition(definition: AnyDocDefinition): void {
	if (!Number.isSafeInteger(definition.version) || definition.version < 1) {
		throw new TypeError(
			`Document ${definition.kind} version must be a positive integer`,
		);
	}
}

// DEFINITIONS -----------------------------------------------------------------

export function defineDoc<T extends JsonObject>(
	definition: CommonDocDefinition<T> & { readonly scope: "session" },
): SessionDocToken<T>;

export function defineDoc<T extends JsonObject>(
	definition: CommonDocDefinition<T> & LatestConversationSemantics,
): ConversationDocToken<T>;

export function defineDoc<T extends JsonObject>(
	definition: CommonDocDefinition<T> & RewindableConversationSemantics,
): RewindableConversationDocToken<T>;

export function defineDoc<T extends JsonObject>(
	definition: CommonDocDefinition<T> & { readonly scope: "task" },
): TaskDocToken<T>;

export function defineDoc<T extends JsonObject>(
	definition: DocDefinition<T>,
): DocToken<T, DocDefinition<T>> {
	validateDefinition(definition);
	return { definition };
}

// FAMILIES --------------------------------------------------------------------

export function defineDocFamily<T extends JsonObject, I extends JsonValue>(
	definition: FamilyInput<T, I> & { readonly scope: "session" },
): SessionDocFamilyToken<T, I>;

export function defineDocFamily<T extends JsonObject, I extends JsonValue>(
	definition: FamilyInput<T, I> & LatestConversationSemantics,
): ConversationDocFamilyToken<T, I>;

export function defineDocFamily<T extends JsonObject, I extends JsonValue>(
	definition: FamilyInput<T, I> & RewindableConversationSemantics,
): RewindableConversationDocFamilyToken<T, I>;

export function defineDocFamily<T extends JsonObject, I extends JsonValue>(
	definition: FamilyInput<T, I> & { readonly scope: "task" },
): TaskDocFamilyToken<T, I>;

export function defineDocFamily<T extends JsonObject, I extends JsonValue>(
	definition: DocFamilyDefinition<T, I>,
): DocFamilyToken<T, I, DocFamilyDefinition<T, I>> {
	validateDefinition(definition);
	return { definition };
}

// owner id

function ownerOf(address: DocumentAddress): number | null {
	switch (address.scope.kind) {
		case "session":
			return null;
		case "conversation":
			return address.scope.conversationId;
		case "task":
			return address.scope.taskId;
	}
}

function ownerId<I extends Id<string>>(
	value: unknown,
	definition: AnyDocDefinition,
): I {
	if (typeof value !== "number" || !Number.isSafeInteger(value)) {
		throw new TypeError(
			`Document ${definition.kind} requires a ${definition.scope} ID`,
		);
	}
	return idFromNumber<I>(value);
}

// ADDRESSES AND VALUES --------------------------------------------------------

export function resolveAddress(
	definition: AnyDocDefinition,
	args: readonly unknown[],
): ResolvedAddress {
	let index = 0;
	let scope: DocumentAddress["scope"];
	switch (definition.scope) {
		case "session":
			scope = { kind: "session" };
			break;
		case "conversation":
			scope = {
				kind: "conversation",
				conversationId: ownerId<ConversationId>(args[index++], definition),
			};
			break;
		case "task":
			scope = {
				kind: "task",
				taskId: ownerId<TaskId>(args[index++], definition),
			};
			break;
	}
	let key: string | undefined;
	if (definition.family === true) {
		const value = args[index++];
		if (typeof value !== "string") {
			throw new TypeError(
				`Document ${definition.kind} requires a string family key`,
			);
		}
		key = value;
	}
	const address: DocumentAddress =
		key === undefined
			? { kind: definition.kind, scope }
			: { kind: definition.kind, scope, key };

	return { address, id: addressId(address), nextArgument: index };
}

// address id

export function addressId(address: DocumentAddress): string {
	return JSON.stringify([
		address.kind,
		address.scope.kind,
		ownerOf(address),
		address.key ?? null,
	]);
}

// document create

export function documentCreate(
	definition: AnyDocDefinition,
	address: DocumentAddress,
	id: DocumentId,
): DocumentCreate {
	const key = address.key === undefined ? {} : { key: address.key };
	switch (address.scope.kind) {
		case "session":
			return { id, kind: address.kind, ...key, scope: address.scope };
		case "task":
			return { id, kind: address.kind, ...key, scope: address.scope };
		case "conversation":
			return {
				id,
				kind: address.kind,
				...key,
				scope: address.scope,
				history: definition.history!,
				fork: definition.fork!,
			} as DocumentCreate;
	}
}

// record scope

export function checkRecordScope(
	definition: AnyDocDefinition,
	record: DocumentCreate | DocumentRecord,
): void {
	const scopeMismatch = record.scope.kind !== definition.scope;
	const semanticsMismatch =
		record.scope.kind === "conversation" &&
		(record.history !== definition.history ||
			record.fork !== definition.fork);

	if (scopeMismatch || semanticsMismatch) {
		throw new TypeError(
			`Document ${record.id} (${record.kind}) does not match the supplied ` +
				`definition semantics`,
		);
	}
}

// record version

export function checkRecordVersion(
	definition: AnyDocDefinition,
	record: DocumentCreate | DocumentRecord,
	version: number,
): void {
	if (version > definition.version) {
		throw new Error(`Newer document: ${record.id}`);
	}
	if (version < definition.version && definition.migrate === undefined) {
		throw new Error(`Migration needed: ${record.id}`);
	}
}

// materialize document

export function materializeDocument(
	definition: AnyDocDefinition,
	stored: StoredDocument,
): JsonObject {
	return materializeDocumentValue(
		definition,
		stored.record,
		stored.version,
		stored.value,
	);
}

// document value

export function materializeDocumentValue(
	definition: AnyDocDefinition,
	record: DocumentCreate | DocumentRecord,
	version: number,
	value: JsonObject,
): JsonObject {
	checkRecordScope(definition, record);
	checkRecordVersion(definition, record, version);

	if (version === definition.version) return value;
	return copyJson(definition.migrate!(value, version)) as JsonObject;
}
