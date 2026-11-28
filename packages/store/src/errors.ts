// ERRORS ----------------------------------------------------------------------

import type {
	ConversationId,
	DocumentId,
	EntryId,
	SubmissionId,
	TaskId,
} from "./types.ts";

// operation aborted

export function operationAborted(): Error {
	return new Error("Operation aborted");
}

// unknown conversation

export function unknownConversation(id: ConversationId): Error {
	return new Error(`Unknown conversation: ${id}`);
}

// duplicate document

export function duplicateDocument(id: DocumentId): Error {
	return new Error(`Duplicate document: ${id}`);
}

// hidden entry

export function hiddenEntry(id: EntryId): Error {
	return new Error(`Hidden entry: ${id}`);
}

// unreadable document

export function unreadableDocument(id: DocumentId): Error {
	return new Error(`Unreadable document: ${id}`);
}

// unknown task

export function unknownTask(id: TaskId): Error {
	return new Error(`Unknown task: ${id}`);
}

// unknown submission

export function unknownSubmission(id: SubmissionId): Error {
	return new Error(`Unknown submission: ${id}`);
}

// invalid cursor

export function invalidStorageCursor(): TypeError {
	return new TypeError("Invalid storage cursor");
}

// entry id

export function entryIdRequired(): TypeError {
	return new TypeError("Storage.entry() requires an entry ID");
}

// error message

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// storage rejected

export function asStorageRejected(error: unknown): Error {
	if (error instanceof StorageRejected) return error;

	return new StorageRejected(errorMessage(error), { cause: error });
}

// after

export class ReadAfterWrite extends Error {
	constructor(method: string) {
		super(`Tx.${method}() cannot read tables after the first table write`);
		this.name = "ReadAfterWrite";
	}
}

// storage rejected

export class StorageRejected extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "StorageRejected";
	}
}

// conversation busy

export class ConversationBusy extends Error {
	readonly conversationId: ConversationId;

	constructor(conversationId: ConversationId) {
		super(`Conversation ${conversationId} is busy`);
		this.name = "ConversationBusy";
		this.conversationId = conversationId;
	}
}
