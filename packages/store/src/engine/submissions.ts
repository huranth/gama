// SUBMISSIONS -----------------------------------------------------------------

import {
	type Context,
	copyJson,
	type JsonRepresentation,
} from "@huranth/gama-bus";
import { ConversationBusy, unknownSubmission } from "../errors.ts";
import { UserEntry } from "../messages.ts";
import type { SessionImpl } from "../records/session.ts";
import type {
	CommitPublication,
	ConversationId,
	JsonObject,
	Storage,
	SubmissionId,
	SubmissionRecord,
	Tx,
} from "../types.ts";
import { startRun } from "./generation.ts";
import {
	applyBoundary,
	InboxDoc,
	isStale,
	prepareBoundary,
	type QueueModes,
	removeInboxItem,
} from "./inbox.ts";
import { LiveDoc } from "./live.ts";
import type {
	SettledSubmissionRecord,
	Submission,
	SubmissionDraft,
	UserInput,
} from "./types.ts";
import { closedError, Waiters } from "./util.ts";

// HELPERS ---------------------------------------------------------------------

function isSettled(
	record: SubmissionRecord,
): record is SettledSubmissionRecord {
	return record.status === "done" || record.status === "unanswered";
}

// TYPES -----------------------------------------------------------------------

// abort result

type AbortResult = "aborted" | "already_placed" | "settled";

// admit submission

export async function admitSubmission(
	tx: Tx,
	conversationId: ConversationId,
	draft: SubmissionDraft,
	now: number,
	queueModes: QueueModes,
): Promise<SubmissionId> {
	if (draft.requestId !== undefined) {
		const existing = await tx.submissionByRequest(
			conversationId,
			draft.requestId,
		);
		if (existing !== undefined) {
			if (existing.type !== draft.type) {
				throw new Error(`Duplicate request: ${draft.requestId}`);
			}
			return existing.id;
		}
	}

	const live = await tx.doc(LiveDoc, conversationId);
	const busy = live.run !== undefined;
	if (busy && draft.type === "input" && draft.whenBusy === "reject") {
		throw new ConversationBusy(conversationId);
	}

	const requestId =
		draft.requestId === undefined ? {} : { requestId: draft.requestId };
	const boundary = busy
		? undefined
		: await prepareBoundary(tx, conversationId, queueModes);

	if (boundary === undefined || boundary.inbox.items.length > 0) {
		const { id } = await tx.createSubmission({
			conversationId,
			...requestId,
			type: draft.type,
			status: "queued",
		});
		const value = copyJson(
			draft.type === "write" ? draft.entry : draft.content,
			{
				omitUndefinedProperties: true,
			},
		);
		const items = (
			boundary?.inbox ?? (await tx.doc(InboxDoc, conversationId))
		).items;

		if (draft.type === "write") {
			items.push({ id, mode: "write", entry: value as JsonObject });
		} else {
			const mode = draft.whenBusy === "steer" ? "steer" : "followUp";
			items.push({
				id,
				mode,
				content: value as JsonRepresentation<UserInput>,
			});
		}

		if (boundary === undefined) return id;

		// boundary

		const { users } = await applyBoundary(tx, boundary, "final", now);
		if (users.length > 0) await startRun(tx, conversationId, live, users);
		return id;
	}

	if (draft.type === "write") {
		if (isStale(boundary, draft.entry)) {
			const stale = { status: "unanswered", reason: "stale" } as const;
			return (
				await tx.createSubmission({
					conversationId,
					...requestId,
					type: "write",
					...stale,
				})
			).id;
		}

		const entry = await tx.appendEntry(conversationId, draft.entry);
		const write = {
			conversationId,
			...requestId,
			type: "write",
			status: "done",
			entry: entry.id,
		} as const;
		return (await tx.createSubmission(write)).id;
	}

	const message = {
		role: "user",
		content: draft.content,
		timestamp: now,
	} as const;
	const entry = await tx.appendEntry(UserEntry, conversationId, {
		model: [message],
	});
	const input = {
		conversationId,
		...requestId,
		type: "input",
		status: "placed",
		entry: entry.id,
	} as const;
	const { id } = await tx.createSubmission(input);
	await startRun(tx, conversationId, live, [id]);
	return id;
}

// CLASSES ---------------------------------------------------------------------

class SubmissionHandle implements Submission {
	readonly id: SubmissionId;
	readonly #submissions: Submissions;

	constructor(id: SubmissionId, submissions: Submissions) {
		this.id = id;
		this.#submissions = submissions;
	}

	status(context: Context): Promise<SubmissionRecord> {
		return this.#submissions.status(this.id, context);
	}

	wait(context: Context): Promise<SettledSubmissionRecord> {
		return this.#submissions.wait(this.id, context);
	}

	async abort(context: Context): Promise<AbortResult> {
		const result = await this.#submissions.abort(this.id, context);
		if (result === "not_found") throw unknownSubmission(this.id);
		return result;
	}
}

// submissions

export class Submissions {
	readonly #session: SessionImpl;
	readonly #storage: Storage;
	readonly #now: () => number;
	readonly #queueModes: () => QueueModes;
	readonly #resume: () => void;
	readonly #waiters = new Waiters<SubmissionId, SettledSubmissionRecord>();
	#closed = false;

	constructor(
		session: SessionImpl,
		storage: Storage,
		now: () => number,
		queueModes: () => QueueModes,
		resume: () => void,
	) {
		this.#session = session;
		this.#storage = storage;
		this.#now = now;
		this.#queueModes = queueModes;
		this.#resume = resume;
		session.subscribeCommits((publication) => this.#observe(publication));
		session.subscribeClose(() => {
			this.#closed = true;
			this.#waiters.rejectAll(closedError());
		});
	}

	async submit(
		conversationId: ConversationId,
		draft: SubmissionDraft,
		context: Context,
	): Promise<Submission> {
		this.#resume();
		const id = await this.#session.commitWith(
			(tx) =>
				admitSubmission(
					tx,
					conversationId,
					draft,
					this.#now(),
					this.#queueModes(),
				),
			context,
		);
		return new SubmissionHandle(id, this);
	}

	async get(
		id: SubmissionId,
		context: Context,
	): Promise<Submission | undefined> {
		const record = await this.#session.readOnLine(() =>
			this.#storage.submission(id, context),
		);
		return record === undefined
			? undefined
			: new SubmissionHandle(record.id, this);
	}

	async status(id: SubmissionId, context: Context): Promise<SubmissionRecord> {
		const record = await this.#session.readOnLine(() =>
			this.#storage.submission(id, context),
		);
		if (record === undefined) throw unknownSubmission(id);
		return record;
	}

	async wait(
		id: SubmissionId,
		context: Context,
	): Promise<SettledSubmissionRecord> {
		this.#resume();

		const found = await this.#session.readOnLine(async () => {
			const record = await this.#storage.submission(id, context);
			if (record === undefined) throw unknownSubmission(id);
			if (isSettled(record)) return { promise: Promise.resolve(record) };
			if (this.#closed) throw closedError();
			return { promise: this.#waiters.add(id, context) };
		});

		return found.promise;
	}

	abort(
		id: SubmissionId,
		context: Context,
		conversationId?: ConversationId,
	): Promise<AbortResult | "not_found"> {
		return this.#session.commitWith(async (tx) => {
			const record = await tx.submission(id);
			if (
				record === undefined ||
				(conversationId !== undefined &&
					record.conversationId !== conversationId)
			) {
				return "not_found";
			}
			if (record.status === "queued") {
				tx.settleSubmission(id, {
					status: "unanswered",
					reason: "aborted",
				});
				await removeInboxItem(tx, record.conversationId, id);
				return "aborted";
			}
			return record.status === "placed" ? "already_placed" : "settled";
		}, context);
	}

	#observe(publication: CommitPublication): void {
		for (const change of publication.changes) {
			if (change.type !== "submission" || !isSettled(change.value)) continue;
			this.#waiters.resolve(change.value.id, change.value);
		}
	}
}
