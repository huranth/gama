// STORAGE ---------------------------------------------------------------------

import type { Context, JsonValue } from "@huranth/gama-bus";
import { apply, type Op } from "@huranth/gama-bus/delta";
import {
	asStorageRejected,
	duplicateDocument,
	entryIdRequired,
	errorMessage,
	invalidStorageCursor,
	StorageRejected,
	unknownConversation,
} from "../../errors.ts";
import { idFromNumber, seqFromNumber } from "../../ids.ts";
import type {
	ConversationId,
	ConversationQuery,
	ConversationRecord,
	Cursor,
	DocumentAddress,
	DocumentContent,
	DocumentCreate,
	DocumentId,
	DocumentPoint,
	DocumentQuery,
	DocumentRecord,
	EntryId,
	EntryQuery,
	EntryRecord,
	Id,
	JsonObject,
	Page,
	Seq,
	Storage,
	StorageWrite,
	StoredDocument,
	SubmissionId,
	SubmissionQuery,
	SubmissionRecord,
	TaskId,
	TaskQuery,
	TaskRecord,
} from "../../types.ts";
import { isAliveAt, isCurrentOnly, mintId } from "../record-state.ts";
import type {
	SqliteDatabase,
	SqliteExecutor,
	SqliteValue,
} from "./database.ts";
import { applySqliteMigrations } from "./migrations.ts";

// TYPES -----------------------------------------------------------------------

type StoredTask = TaskRecord<JsonValue, JsonValue, JsonValue>;

// table name

type TableName = "conversation" | "entry" | "task" | "submission" | "document";

// id row

type RecordIdRow = { readonly record_type: TableName };

// json row

type JsonRow = { readonly record: string };

// entry row

type EntryJsonRow = { readonly record: string; readonly commit_seq: number };

// revision row

type RevisionRow = {
	readonly seq: number;
	readonly kind: DocumentContent["kind"];
	readonly version: number;
	readonly content: string;
};

// key row

type IdRow = { readonly id: number };

// metadata row

type MetadataRow = { readonly next_id: string; readonly next_seq: number };

// IMPLEMENTATION --------------------------------------------------------------

type DocumentAction = {
	create?: DocumentCreate;
	copy?: Extract<StorageWrite, { readonly type: "document.copy" }>["source"];
	content?: DocumentContent;
	retire: boolean;
};

// scope columns

type ScopeColumns = {
	readonly scopeKind: DocumentRecord["scope"]["kind"];
	readonly ownerId: number;
};

// CONSTANTS -------------------------------------------------------------------

const parseJson = <T>(value: string): T => {
	try {
		return JSON.parse(value) as T;
	} catch (error) {
		throw new StorageRejected(errorMessage(error), { cause: error });
	}
};

const encodeJson = (value: unknown): string => JSON.stringify(value) as string;

const cursorId = <I extends Id<string>>(
	cursor: Cursor | undefined,
): I | undefined => {
	const after = cursor?.after;
	if (after === undefined) return undefined;
	if (typeof after !== "number" || !Number.isSafeInteger(after))
		throw invalidStorageCursor();
	return idFromNumber<I>(after);
};

// INTERNALS -------------------------------------------------------------------

const page = <T extends { readonly id: Id<string> }>(
	values: readonly T[],
	limit: number,
): Page<T, Cursor> => {
	const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
	if (safeLimit === 0) return { items: [] };
	const items = values.slice(0, safeLimit);
	if (values.length <= safeLimit) return { items };
	return { items, next: { after: items.at(-1)!.id } };
};

const encodeIndexedString = (value: string): string => JSON.stringify(value);

// record queries

const recordSql = {
	conversations: "SELECT record FROM conversations WHERE id = ?",
	tasks: "SELECT record FROM tasks WHERE id = ?",
	submissions: "SELECT record FROM submissions WHERE id = ?",
	documents: "SELECT record FROM documents WHERE id = ?",
} as const;

// record table

type RecordTable = keyof typeof recordSql;

// scan queries

const scanSql = {
	conversations: "SELECT record FROM conversations",
	tasks: "SELECT record FROM tasks",
	submissions: "SELECT record FROM submissions",
} as const;

// scan filter

type ScanFilter = { clause: string; value: SqliteValue | undefined };

const scopeColumns = (scope: DocumentRecord["scope"]): ScopeColumns => {
	switch (scope.kind) {
		case "session":
			return { scopeKind: "session", ownerId: 0 };
		case "conversation":
			return { scopeKind: "conversation", ownerId: scope.conversationId };
		case "task":
			return { scopeKind: "task", ownerId: scope.taskId };
	}
};

// address parts

const addressParts = (
	address: DocumentAddress | DocumentCreate | DocumentRecord,
) => {
	const scope = scopeColumns(address.scope);
	return {
		kind: encodeIndexedString(address.kind),
		...scope,
		family: address.key === undefined ? 0 : 1,
		keyValue: encodeIndexedString(address.key ?? ""),
	};
};

const addressKey = (
	address: DocumentAddress | DocumentCreate | DocumentRecord,
): string => {
	const parts = addressParts(address);
	return JSON.stringify([
		parts.kind,
		parts.scopeKind,
		parts.ownerId,
		parts.family,
		parts.keyValue,
	]);
};

const writeId = (write: StorageWrite): Id<string> | undefined => {
	switch (write.type) {
		case "conversation":
		case "entry":
		case "task":
		case "submission":
			return write.value.id;
		case "document.create":
		case "document.copy":
			return write.record.id;
		case "document.change":
		case "document.retire":
			return undefined;
	}
};

// sqlite storage

export class SqliteStorage implements Storage {
	private readonly db: SqliteDatabase;
	private nextId: number;
	private closed = false;
	private closing: Promise<void> | undefined;
	private admittedReads = 0;
	private readsDrained: (() => void) | undefined;

	private constructor(db: SqliteDatabase, nextId: number) {
		this.db = db;
		this.nextId = nextId;
	}

	static async open(db: SqliteDatabase): Promise<SqliteStorage> {
		try {
			await applySqliteMigrations(db);
			const metadata = await db.get<MetadataRow>(
				"SELECT next_id, next_seq FROM durable_metadata WHERE singleton = " +
					"1",
			);
			if (metadata === undefined) throw new Error("Missing metadata");
			return new SqliteStorage(db, Number(metadata.next_id));
		} catch (error) {
			try {
				await db.close();
			} catch {
				// cleanup
			}
			throw error;
		}
	}

	async commit(
		writes: readonly StorageWrite[],
		_context: Context,
	): Promise<Seq> {
		this.assertOpen();
		let candidateNextId: number;
		let seq: Seq;
		try {
			const documentActions = this.prepareDocumentActions(writes);
			candidateNextId = this.candidateNextId(writes);
			seq = await this.db.transaction(async (transaction) => {
				const metadata = await transaction.get<MetadataRow>(
					"SELECT next_id, next_seq FROM durable_metadata WHERE " +
						"singleton = 1",
				);
				if (metadata === undefined) throw new Error("Missing metadata");
				const committedSeq = seqFromNumber(metadata.next_seq);
				await this.checkGlobalIds(transaction, writes);
				await this.checkDocumentActions(transaction, documentActions);
				for (const write of writes)
					await this.applyTableWrite(transaction, write, committedSeq);
				await this.applyDocumentActions(
					transaction,
					documentActions,
					committedSeq,
				);
				await transaction.run(
					"UPDATE durable_metadata SET next_id = ?, next_seq = ? WHERE " +
						"singleton = 1",
					String(Math.max(Number(metadata.next_id), candidateNextId)),
					committedSeq + 1,
				);
				return committedSeq;
			});
		} catch (error) {
			throw asStorageRejected(error);
		}

		this.nextId = Math.max(this.nextId, candidateNextId);
		return seq;
	}

	async mintId<I extends Id<string>>(): Promise<I> {
		this.assertOpen();
		return mintId<I>(this.nextId++);
	}

	async conversation(
		id: ConversationId,
		_context: Context,
	): Promise<ConversationRecord | undefined> {
		return this.admitRead(() =>
			this.readRecord<ConversationRecord>("conversations", id),
		);
	}

	async scanConversations(
		query: ConversationQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<ConversationRecord, Cursor>> {
		return this.admitRead(() =>
			this.scanRecords<ConversationRecord>(
				scanSql.conversations,
				[
					{
						clause: "owner_conversation_id = ?",
						value: query.ownerConversationId,
					},
					{ clause: "owner_task_id = ?", value: query.ownerTaskId },
				],
				cursor,
				limit,
			),
		);
	}

	entry(
		id: EntryId,
		context: Context,
	): Promise<
		{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined
	>;
	entry(
		conversationId: ConversationId,
		id: EntryId,
		context: Context,
	): Promise<
		{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined
	>;
	entry(
		idOrConversationId: EntryId | ConversationId,
		idOrContext: EntryId | Context,
		context?: Context,
	): Promise<
		{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined
	> {
		return this.admitRead(() =>
			this.readEntry(idOrConversationId, idOrContext, context),
		);
	}

	findLatestHeadMarker(
		conversationId: ConversationId,
		atOrBeforeEntryId: EntryId | undefined,
		_context: Context,
	): Promise<(EntryRecord & { readonly head: EntryId }) | undefined> {
		return this.admitRead(() =>
			this.readLatestHeadMarker(conversationId, atOrBeforeEntryId),
		);
	}

	scanEntries(
		query: EntryQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<EntryRecord, Cursor>> {
		return this.admitRead(() => this.readEntries(query, limit, cursor));
	}

	private async readEntry(
		idOrConversationId: EntryId | ConversationId,
		idOrContext: EntryId | Context,
		context?: Context,
	): Promise<
		{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined
	> {
		let id: EntryId | undefined;
		if (context === undefined) {
			id = idFromNumber<EntryId>(idOrConversationId);
		} else if (typeof idOrContext === "number") {
			id = idFromNumber<EntryId>(idOrContext);
		}
		if (id === undefined) throw entryIdRequired();
		let conversation: ConversationRecord | undefined;
		if (context !== undefined) {
			const conversationId =
				idFromNumber<ConversationId>(idOrConversationId);
			conversation = await this.readConversation(conversationId);
			if (conversation === undefined)
				throw unknownConversation(conversationId);
		}
		const row = await this.db.get<EntryJsonRow>(
			"SELECT record, commit_seq FROM entries WHERE id = ?",
			id,
		);
		if (row === undefined) return undefined;
		const entry = parseJson<EntryRecord>(row.record);
		if (conversation !== undefined) {
			let upperEntryId = Number.POSITIVE_INFINITY;
			while (conversation.id !== entry.conversationId) {
				if (conversation.parent === undefined) return undefined;
				upperEntryId = Math.min(upperEntryId, conversation.parent.at);
				conversation = await this.requireConversation(
					conversation.parent.conversationId,
				);
			}
			if (entry.id > upperEntryId) return undefined;
		}
		return { entry, commitSeq: seqFromNumber(row.commit_seq) };
	}

	private async readLatestHeadMarker(
		conversationId: ConversationId,
		atOrBeforeEntryId: EntryId | undefined,
	): Promise<(EntryRecord & { readonly head: EntryId }) | undefined> {
		let conversation = await this.readConversation(conversationId);
		if (conversation === undefined) throw unknownConversation(conversationId);
		let upper: number | undefined = atOrBeforeEntryId;
		while (true) {
			const row =
				upper === undefined
					? await this.db.get<JsonRow>(
							"SELECT record FROM entries WHERE conversation_id = ? " +
								"AND head IS NOT NULL " +
								"ORDER BY id DESC LIMIT 1",
							conversation.id,
						)
					: await this.db.get<JsonRow>(
							"SELECT record FROM entries WHERE conversation_id = ? " +
								"AND head IS NOT NULL " +
								"AND id <= ? ORDER BY id DESC LIMIT 1",
							conversation.id,
							upper,
						);
			if (row !== undefined)
				return parseJson<EntryRecord & { readonly head: EntryId }>(
					row.record,
				);
			if (conversation.parent === undefined) return undefined;
			upper =
				upper === undefined
					? conversation.parent.at
					: Math.min(upper, conversation.parent.at);
			conversation = await this.requireConversation(
				conversation.parent.conversationId,
			);
		}
	}

	private async readEntries(
		query: EntryQuery,
		limit: number,
		cursor: Cursor | undefined,
	): Promise<Page<EntryRecord, Cursor>> {
		let conversation = await this.readConversation(query.conversationId);
		if (conversation === undefined)
			throw unknownConversation(query.conversationId);
		const after = cursorId(cursor);
		let upper: number | undefined = query.maxEntryId;
		if (after !== undefined)
			upper = Math.min(upper ?? Number.MAX_SAFE_INTEGER, after - 1);
		const values: EntryRecord[] = [];
		while (true) {
			const clauses = ["conversation_id = ?"];
			const params: SqliteValue[] = [conversation.id];
			if (query.minEntryId !== undefined) {
				clauses.push("id >= ?");
				params.push(query.minEntryId);
			}
			if (upper !== undefined) {
				clauses.push("id <= ?");
				params.push(upper);
			}
			params.push(limit + 1 - values.length);
			const rows = await this.db.all<JsonRow>(
				`SELECT record FROM entries WHERE ${clauses.join(" AND ")} ORDER ` +
					`BY id DESC LIMIT ?`,
				...params,
			);
			values.push(...rows.map((row) => parseJson<EntryRecord>(row.record)));
			if (values.length > limit || conversation.parent === undefined) break;
			upper =
				upper === undefined
					? conversation.parent.at
					: Math.min(upper, conversation.parent.at);
			if (query.minEntryId !== undefined && upper < query.minEntryId) break;
			conversation = await this.requireConversation(
				conversation.parent.conversationId,
			);
		}
		return page(values, limit);
	}

	async task(id: TaskId, _context: Context): Promise<StoredTask | undefined> {
		return this.admitRead(() => this.readRecord<StoredTask>("tasks", id));
	}

	async scanTasks(
		query: TaskQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<StoredTask, Cursor>> {
		return this.admitRead(() =>
			this.scanRecords<StoredTask>(
				scanSql.tasks,
				[
					{ clause: "conversation_id = ?", value: query.conversationId },
					{
						clause: "kind = ?",
						value:
							query.kind === undefined
								? undefined
								: encodeIndexedString(query.kind),
					},
					{ clause: "status = ?", value: query.status },
					{
						clause: "abort_requested = ?",
						value:
							query.abortRequested === undefined
								? undefined
								: query.abortRequested
									? 1
									: 0,
					},
					{
						clause: "background = ?",
						value:
							query.background === undefined
								? undefined
								: query.background
									? 1
									: 0,
					},
				],
				cursor,
				limit,
			),
		);
	}

	async submission(
		id: SubmissionId,
		_context: Context,
	): Promise<SubmissionRecord | undefined> {
		return this.admitRead(() =>
			this.readRecord<SubmissionRecord>("submissions", id),
		);
	}

	async scanSubmissions(
		query: SubmissionQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<SubmissionRecord, Cursor>> {
		return this.admitRead(() =>
			this.scanRecords<SubmissionRecord>(
				scanSql.submissions,
				[
					{ clause: "conversation_id = ?", value: query.conversationId },
					{ clause: "status = ?", value: query.status },
				],
				cursor,
				limit,
			),
		);
	}

	async submissionByRequest(
		conversationId: ConversationId,
		requestId: string,
		_context: Context,
	): Promise<SubmissionRecord | undefined> {
		return this.admitRead(async () => {
			const row = await this.db.get<JsonRow>(
				"SELECT record FROM submissions WHERE conversation_id = ? AND " +
					"request_id = ?",
				conversationId,
				encodeIndexedString(requestId),
			);
			return row === undefined
				? undefined
				: parseJson<SubmissionRecord>(row.record);
		});
	}

	async findDocument(
		address: DocumentAddress,
		at: DocumentPoint,
		_context: Context,
	): Promise<DocumentRecord | undefined> {
		return this.admitRead(async () => {
			const parts = addressParts(address);
			const sql =
				at === "current"
					? `SELECT record FROM documents
						WHERE kind = ? AND scope_kind = ? AND owner_id = ? AND family = ? AND key_value = ?
						AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1`
					: `SELECT record FROM documents
						WHERE kind = ? AND scope_kind = ? AND owner_id = ? AND family = ? AND key_value = ?
						AND created_at <= ? AND (retired_at IS NULL OR retired_at > ?)
						ORDER BY created_at DESC LIMIT 1`;
			const params: SqliteValue[] = [
				parts.kind,
				parts.scopeKind,
				parts.ownerId,
				parts.family,
				parts.keyValue,
			];
			if (at !== "current") params.push(at, at);
			const row = await this.db.get<JsonRow>(sql, ...params);
			return row === undefined
				? undefined
				: parseJson<DocumentRecord>(row.record);
		});
	}

	async document(
		id: DocumentId,
		at: DocumentPoint,
		_context: Context,
	): Promise<StoredDocument | undefined> {
		return this.admitRead(() =>
			this.db.transaction((transaction) =>
				this.materializeDocument(transaction, id, at),
			),
		);
	}

	async scanDocuments(
		query: DocumentQuery,
		limit: number,
		cursor: Cursor | undefined,
		_context: Context,
	): Promise<Page<DocumentRecord, Cursor>> {
		return this.admitRead(async () => {
			const scope = scopeColumns(query.scope);
			const clauses = ["scope_kind = ?", "owner_id = ?", "id > ?"];
			const params: SqliteValue[] = [
				scope.scopeKind,
				scope.ownerId,
				cursorId(cursor) ?? -1,
			];
			if (query.kind !== undefined) {
				clauses.push("kind = ?");
				params.push(encodeIndexedString(query.kind));
			}
			if (query.at === "current") {
				clauses.push("retired_at IS NULL");
			} else {
				clauses.push(
					"created_at <= ?",
					"(retired_at IS NULL OR retired_at > ?)",
				);
				params.push(query.at, query.at);
			}
			params.push(limit + 1);
			const rows = await this.db.all<JsonRow>(
				`SELECT record FROM documents WHERE ${clauses.join(" AND ")} ` +
					`ORDER BY id LIMIT ?`,
				...params,
			);
			return page(
				rows.map((row) => parseJson<DocumentRecord>(row.record)),
				limit,
			);
		});
	}

	close(_context: Context): Promise<void> {
		if (this.closing === undefined) {
			this.closed = true;
			this.closing = this.closeDatabase();
		}
		return this.closing;
	}

	private async closeDatabase(): Promise<void> {
		if (this.admittedReads > 0) {
			await new Promise<void>((resolve) => {
				this.readsDrained = resolve;
			});
		}
		await this.db.close();
	}

	private async admitRead<T>(read: () => Promise<T>): Promise<T> {
		this.assertOpen();
		this.admittedReads++;
		try {
			return await read();
		} finally {
			if (--this.admittedReads === 0) this.readsDrained?.();
		}
	}

	private readConversation(
		id: ConversationId,
	): Promise<ConversationRecord | undefined> {
		return this.readRecord<ConversationRecord>("conversations", id);
	}

	private async readRecord<T>(
		table: RecordTable,
		id: number,
	): Promise<T | undefined> {
		const row = await this.db.get<JsonRow>(recordSql[table], id);
		return row === undefined ? undefined : parseJson<T>(row.record);
	}

	private async scanRecords<T extends { readonly id: Id<string> }>(
		sql: string,
		filters: ScanFilter[],
		cursor: Cursor | undefined,
		limit: number,
	): Promise<Page<T, Cursor>> {
		const clauses = ["id > ?"];
		const params: SqliteValue[] = [cursorId(cursor) ?? -1];

		for (const filter of filters) {
			if (filter.value === undefined) continue;

			clauses.push(filter.clause);
			params.push(filter.value);
		}

		params.push(limit + 1);

		return this.readPage<T>(
			`${sql} WHERE ${clauses.join(" AND ")} ORDER BY id LIMIT ?`,
			params,
			limit,
		);
	}

	private async readPage<T extends { readonly id: Id<string> }>(
		sql: string,
		params: SqliteValue[],
		limit: number,
	): Promise<Page<T, Cursor>> {
		const rows = await this.db.all<JsonRow>(sql, ...params);
		return page(
			rows.map((row) => parseJson<T>(row.record)),
			limit,
		);
	}

	private async requireConversation(
		id: ConversationId,
	): Promise<ConversationRecord> {
		const conversation = await this.readConversation(id);
		if (conversation === undefined) throw unknownConversation(id);
		return conversation;
	}

	private async materializeDocument(
		executor: SqliteExecutor,
		id: DocumentId,
		at: DocumentPoint,
	): Promise<StoredDocument | undefined> {
		const row = await executor.get<JsonRow>(recordSql.documents, id);
		if (row === undefined) return undefined;
		const record = parseJson<DocumentRecord>(row.record);
		if (at !== "current" && isCurrentOnly(record)) {
			throw new Error(`No history: ${id}`);
		}
		if (!isAliveAt(record, at)) return undefined;
		const upper = at === "current" ? Number.MAX_SAFE_INTEGER : at;
		const base = await executor.get<RevisionRow>(
			`SELECT seq, kind, version, content FROM document_revisions
				WHERE document_id = ? AND kind = 'base' AND seq <= ? ORDER BY seq DESC LIMIT 1`,
			id,
			upper,
		);
		if (base === undefined) throw new Error(`Missing base: ${id}`);
		let value = parseJson<JsonObject>(base.content);
		const tail = await executor.all<RevisionRow>(
			`SELECT seq, kind, version, content FROM document_revisions
				WHERE document_id = ? AND seq > ? AND seq <= ? ORDER BY seq`,
			id,
			base.seq,
			upper,
		);
		for (const revision of tail) {
			if (revision.kind !== "delta" || revision.version !== base.version) {
				throw new Error(`Missing base: ${id}`);
			}
			value = apply(
				value,
				parseJson<readonly Op[]>(revision.content),
			) as JsonObject;
		}
		return {
			record,
			version: base.version,
			value,
			deltasSinceBase: tail.length,
		};
	}

	private candidateNextId(writes: readonly StorageWrite[]): number {
		let nextId = this.nextId;
		for (const write of writes) {
			const id = writeId(write);
			if (id !== undefined) nextId = Math.max(nextId, id + 1);
		}
		return nextId;
	}

	private async checkGlobalIds(
		executor: SqliteExecutor,
		writes: readonly StorageWrite[],
	): Promise<void> {
		const claimed = new Map<Id<string>, TableName>();
		for (const write of writes) {
			if (
				write.type === "document.change" ||
				write.type === "document.retire"
			)
				continue;
			const document =
				write.type === "document.create" || write.type === "document.copy";
			const table: TableName = document ? "document" : write.type;
			const id = document ? write.record.id : write.value.id;
			const existing = (
				await executor.get<RecordIdRow>(
					"SELECT record_type FROM record_ids WHERE id = ?",
					id,
				)
			)?.record_type;
			const earlier = claimed.get(id);
			if (
				table === "conversation" ||
				table === "entry" ||
				table === "document"
			) {
				if (existing !== undefined) throw new Error(`Duplicate ID: ${id}`);
				if (earlier !== undefined) throw new Error(`Duplicate ID: ${id}`);
			} else {
				if (existing !== undefined && existing !== table)
					throw new Error(`Duplicate ID: ${id}`);
				if (earlier !== undefined && earlier !== table)
					throw new Error(`Conflicting ID: ${id}`);
			}
			claimed.set(id, table);
		}
	}

	private prepareDocumentActions(
		writes: readonly StorageWrite[],
	): Map<DocumentId, DocumentAction> {
		const actions = new Map<DocumentId, DocumentAction>();
		for (const write of writes) {
			if (
				write.type !== "document.create" &&
				write.type !== "document.copy" &&
				write.type !== "document.change" &&
				write.type !== "document.retire"
			) {
				continue;
			}
			const id =
				write.type === "document.create" || write.type === "document.copy"
					? write.record.id
					: write.id;
			let action = actions.get(id);
			if (action === undefined) {
				action = { retire: false };
				actions.set(id, action);
			}
			switch (write.type) {
				case "document.create":
					if (
						action.create !== undefined ||
						action.content !== undefined ||
						action.copy !== undefined
					) {
						throw new Error(`Duplicate content: ${id}`);
					}
					action.create = write.record;
					action.content = write.content;
					break;
				case "document.copy":
					if (
						action.create !== undefined ||
						action.content !== undefined ||
						action.copy !== undefined
					) {
						throw new Error(`Duplicate content: ${id}`);
					}
					action.create = write.record;
					action.copy = write.source;
					break;
				case "document.change":
					if (action.content !== undefined || action.copy !== undefined) {
						throw new Error(`Duplicate content: ${id}`);
					}
					action.content = write.content;
					break;
				case "document.retire":
					if (action.retire) throw new Error(`Duplicate retire: ${id}`);
					action.retire = true;
					break;
			}
		}
		return actions;
	}

	private async checkDocumentActions(
		executor: SqliteExecutor,
		actions: ReadonlyMap<DocumentId, DocumentAction>,
	): Promise<void> {
		const liveCounts = new Map<
			string,
			{
				base: number;
				currentId?: DocumentId;
				created: number;
				retired: number;
			}
		>();
		for (const [id, action] of actions) {
			if (action.copy !== undefined && actions.has(action.copy.id)) {
				throw new StorageRejected(
					`Document copy ${id} source is changed in the copy batch`,
				);
			}
			const row = await executor.get<JsonRow>(recordSql.documents, id);
			const existing =
				row === undefined
					? undefined
					: parseJson<DocumentRecord>(row.record);
			if (action.create === undefined && existing === undefined)
				throw new Error(`Unknown document: ${id}`);
			if (action.create !== undefined && existing !== undefined)
				throw duplicateDocument(id);
			if (existing?.retiredAt !== undefined)
				throw new Error(`Retired document: ${id}`);
			if (action.content?.kind === "delta") {
				const previous = await executor.get<{ readonly version: number }>(
					"SELECT version FROM document_revisions WHERE document_id = ? " +
						"ORDER BY seq DESC LIMIT 1",
					id,
				);
				if (previous === undefined) throw new Error(`Missing base: ${id}`);
				if (previous.version !== action.content.version) {
					throw new Error(`Missing base: ${id}`);
				}
			}
			const record = action.create ?? existing!;
			const key = addressKey(record);
			let counts = liveCounts.get(key);
			if (counts === undefined) {
				const currentId = await this.currentDocumentId(executor, record);
				counts = {
					base: currentId === undefined ? 0 : 1,
					currentId,
					created: 0,
					retired: 0,
				};
				liveCounts.set(key, counts);
			}
			if (action.create !== undefined && !action.retire) counts.created++;
			if (
				action.create === undefined &&
				action.retire &&
				counts.currentId === id
			) {
				counts.retired++;
			}
		}
		for (const counts of liveCounts.values()) {
			if (counts.base + counts.created - counts.retired > 1) {
				throw new Error("Duplicate address");
			}
		}
	}

	private async currentDocumentId(
		executor: SqliteExecutor,
		address: DocumentAddress | DocumentCreate | DocumentRecord,
	): Promise<DocumentId | undefined> {
		const parts = addressParts(address);
		const id = (
			await executor.get<IdRow>(
				`SELECT id FROM documents
				WHERE kind = ? AND scope_kind = ? AND owner_id = ?
					AND family = ? AND key_value = ? AND retired_at IS NULL
				LIMIT 1`,
				parts.kind,
				parts.scopeKind,
				parts.ownerId,
				parts.family,
				parts.keyValue,
			)
		)?.id;
		return id === undefined ? undefined : idFromNumber<DocumentId>(id);
	}

	private async applyTableWrite(
		executor: SqliteExecutor,
		write: StorageWrite,
		seq: Seq,
	): Promise<void> {
		switch (write.type) {
			case "conversation":
				await this.claimId(executor, write.value.id, "conversation");
				await executor.run(
					"INSERT INTO conversations (id, owner_conversation_id, " +
						"owner_task_id, record) " +
						"VALUES (?, ?, ?, ?)",
					write.value.id,
					write.value.owner?.conversationId ?? null,
					write.value.owner?.taskId ?? null,
					encodeJson(write.value),
				);
				break;
			case "entry":
				await this.claimId(executor, write.value.id, "entry");
				await executor.run(
					"INSERT INTO entries (id, conversation_id, head, commit_seq, " +
						"record) VALUES (?, ?, ?, ?, ?)",
					write.value.id,
					write.value.conversationId,
					write.value.head ?? null,
					seq,
					encodeJson(write.value),
				);
				break;
			case "task":
				await this.claimId(executor, write.value.id, "task");
				await executor.run(
					`INSERT INTO tasks
						(id, conversation_id, kind, status, abort_requested, background, record)
						VALUES (?, ?, ?, ?, ?, ?, ?)
						ON CONFLICT(id) DO UPDATE SET
						conversation_id = excluded.conversation_id,
						kind = excluded.kind, status = excluded.status,
						abort_requested = excluded.abort_requested,
						background = excluded.background, record = excluded.record`,
					write.value.id,
					write.value.conversationId,
					encodeIndexedString(write.value.kind),
					write.value.state.status,
					write.value.abortRequested ? 1 : 0,
					write.value.background ? 1 : 0,
					encodeJson(write.value),
				);
				break;
			case "submission":
				await this.claimId(executor, write.value.id, "submission");
				await executor.run(
					`INSERT INTO submissions
						(id, conversation_id, request_id, status, record)
						VALUES (?, ?, ?, ?, ?)
						ON CONFLICT(id) DO UPDATE SET
						conversation_id = excluded.conversation_id,
						request_id = excluded.request_id,
						status = excluded.status, record = excluded.record`,
					write.value.id,
					write.value.conversationId,
					write.value.requestId === undefined
						? null
						: encodeIndexedString(write.value.requestId),
					write.value.status,
					encodeJson(write.value),
				);
				break;
			case "document.create":
			case "document.copy":
			case "document.change":
			case "document.retire":
				break;
		}
	}

	private async claimId(
		executor: SqliteExecutor,
		id: Id<string>,
		table: TableName,
	): Promise<void> {
		await executor.run(
			"INSERT OR IGNORE INTO record_ids (id, record_type) VALUES (?, ?)",
			id,
			table,
		);
	}

	private async applyDocumentActions(
		executor: SqliteExecutor,
		actions: ReadonlyMap<DocumentId, DocumentAction>,
		seq: Seq,
	): Promise<void> {
		for (const [id, action] of actions) {
			let content = action.content;
			if (action.copy !== undefined) {
				try {
					const stored = await this.materializeDocument(
						executor,
						action.copy.id,
						action.copy.at,
					);
					if (stored === undefined)
						throw new Error(`Unreadable source: ${action.copy.id}`);
					const create = action.create!;
					if (
						stored.record.scope.kind !== "conversation" ||
						create.scope.kind !== "conversation" ||
						stored.record.kind !== create.kind ||
						stored.record.key !== create.key ||
						stored.record.history !== create.history ||
						stored.record.fork !== create.fork
					) {
						throw new Error(`Source mismatch: ${action.copy.id}`);
					}
					content = {
						kind: "base",
						version: stored.version,
						value: stored.value,
					};
				} catch (error) {
					if (error instanceof StorageRejected) throw error;
					throw new StorageRejected(`Document copy ${id} was rejected`, {
						cause: error,
					});
				}
			}
			let record: DocumentRecord;
			if (action.create !== undefined) {
				record = {
					...action.create,
					createdAt: seq,
					...(action.retire ? { retiredAt: seq } : {}),
				};
				const parts = addressParts(record);
				await this.claimId(executor, id, "document");
				await executor.run(
					`INSERT INTO documents
						(id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					id,
					parts.kind,
					parts.family,
					parts.keyValue,
					parts.scopeKind,
					parts.ownerId,
					seq,
					action.retire ? seq : null,
					encodeJson(record),
				);
			} else {
				const row = (await executor.get<JsonRow>(recordSql.documents, id))!;
				record = parseJson<DocumentRecord>(row.record);
			}

			if (content !== undefined) {
				if (content.kind === "base" && isCurrentOnly(record)) {
					await executor.run(
						"DELETE FROM document_revisions WHERE document_id = ?",
						id,
					);
				}
				const encodedContent =
					content.kind === "base"
						? encodeJson(content.value)
						: encodeJson(content.ops);
				await executor.run(
					"INSERT INTO document_revisions (document_id, seq, kind, " +
						"version, content) " +
						"VALUES (?, ?, ?, ?, ?)",
					id,
					seq,
					content.kind,
					content.version,
					encodedContent,
				);
			}

			if (action.retire) {
				if (action.create === undefined) {
					record = { ...record, retiredAt: seq };
					await executor.run(
						"UPDATE documents SET retired_at = ?, record = ? WHERE id = " +
							"?",
						seq,
						encodeJson(record),
						id,
					);
				}
				if (isCurrentOnly(record)) {
					await executor.run(
						"DELETE FROM document_revisions WHERE document_id = ?",
						id,
					);
				}
			}
		}
	}

	private assertOpen(): void {
		if (this.closed) throw new Error("SqliteStorage closed");
	}
}
