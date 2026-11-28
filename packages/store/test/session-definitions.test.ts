// SESSION DEFINITIONS ---------------------------------------------------------

import type { Draft } from "@huranth/gama-bus";
import {
	type ConversationId,
	createSession,
	type DocumentState,
	type DocumentWatch,
	defineDoc,
	defineDocFamily,
	defineEntry,
	type EntryId,
	type EntryRecord,
	MemoryStorage,
	ROOT_CONVERSATION_ID,
	type Session,
	type TaskId,
	type Tx,
	type TypedEntry,
} from "@huranth/gama-durable";
import { describe, expect, expectTypeOf, it } from "vitest";
import { idFromNumber } from "../src/ids.ts";
import { context } from "./session-support.ts";

// TYPES -----------------------------------------------------------------------

type State = { value: number };

// CONSTANTS -------------------------------------------------------------------

const initial = (): State => ({ value: 0 });

const SessionDoc = defineDoc<State>({
	kind: "t.session",
	version: 1,
	scope: "session",
	initial,
});
const LatestDoc = defineDoc<State>({
	kind: "t.latest",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial,
});
const RewindableDoc = defineDoc<State>({
	kind: "t.rewindable",
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial,
});
const TaskDoc = defineDoc<State>({
	kind: "t.task",
	version: 1,
	scope: "task",
	initial,
});
const SessionFamily = defineDocFamily<State, number>({
	kind: "t.session-family",
	version: 1,
	family: true,
	scope: "session",
	initial: (seed) => ({ value: seed }),
});
const ConversationFamily = defineDocFamily<State, number>({
	kind: "t.conversation-family",
	version: 1,
	family: true,
	scope: "conversation",
	history: "rewindable",
	fork: "initial",
	initial: (seed) => ({ value: seed }),
});
const TaskFamily = defineDocFamily<State, number>({
	kind: "t.task-family",
	version: 1,
	family: true,
	scope: "task",
	initial: (seed) => ({ value: seed }),
});

describe("document definitions", () => {
	it("validates persisted version semantics", () => {
		expect(() =>
			defineDoc<State>({ kind: "k", version: 0, scope: "session", initial }),
		).toThrow("positive integer");
		expect(() =>
			defineDoc<State>({
				kind: "k",
				version: 1.5,
				scope: "session",
				initial,
			}),
		).toThrow("positive integer");
		expect(
			defineDoc<State>({ kind: "", version: 1, scope: "session", initial })
				.definition.kind,
		).toBe("");
		expect(SessionDoc.definition.kind).toBe("t.session");
	});

	it("rejects a family document without a string key", async () => {
		const session = createSession(new MemoryStorage());
		await expect(
			session.commit(async (tx) => {
				await tx.doc(SessionFamily, undefined as never, 1);
			}, context),
		).rejects.toThrow("requires a string family key");
		await expect(
			session.commit(async (tx) => {
				await tx.doc(SessionFamily, 1 as never, 1);
			}, context),
		).rejects.toThrow("requires a string family key");
		await session.close(context);
	});

	it("types every owner, key, and seed overload", async () => {
		const session: Session = createSession(new MemoryStorage());
		const check = async (
			tx: Tx,
			conversationId: ConversationId,
			taskId: TaskId,
		): Promise<void> => {
			expectTypeOf(await tx.doc(SessionDoc)).toEqualTypeOf<Draft<State>>();
			expectTypeOf(await tx.doc(LatestDoc, conversationId)).toEqualTypeOf<
				Draft<State>
			>();
			expectTypeOf(
				await tx.doc(RewindableDoc, conversationId),
			).toEqualTypeOf<Draft<State>>();
			expectTypeOf(await tx.doc(TaskDoc, taskId)).toEqualTypeOf<
				Draft<State>
			>();
			expectTypeOf(await tx.doc(SessionFamily, "k", 1)).toEqualTypeOf<
				Draft<State>
			>();
			expectTypeOf(
				await tx.doc(ConversationFamily, conversationId, "k", 1),
			).toEqualTypeOf<Draft<State>>();
			expectTypeOf(await tx.doc(TaskFamily, taskId, "k", 1)).toEqualTypeOf<
				Draft<State>
			>();
			await tx.retireDoc(SessionDoc);
			await tx.retireDoc(LatestDoc, conversationId);
			await tx.retireDoc(TaskDoc, taskId);
			await tx.retireDoc(SessionFamily, "k");
			await tx.retireDoc(ConversationFamily, conversationId, "k");
			await tx.retireDoc(TaskFamily, taskId, "k");

			// @ts-expect-error
			await tx.doc(SessionDoc, conversationId);
			// @ts-expect-error
			await tx.doc(LatestDoc);
			// @ts-expect-error
			await tx.doc(SessionFamily, "k");
			// @ts-expect-error
			await tx.doc(SessionFamily, "k", "seed");
			// @ts-expect-error
			await tx.retireDoc(TaskFamily, taskId, "k", 1);
		};
		expect(check).toBeTypeOf("function");

		expectTypeOf(await session.snapshot(SessionDoc, context)).toEqualTypeOf<
			Readonly<State> | undefined
		>();
		const taskId = idFromNumber<TaskId>(1);
		expectTypeOf(
			await session.snapshot(LatestDoc, ROOT_CONVERSATION_ID, context),
		).toEqualTypeOf<Readonly<State> | undefined>();
		expectTypeOf(
			await session.snapshot(TaskDoc, taskId, context),
		).toEqualTypeOf<Readonly<State> | undefined>();
		expectTypeOf(
			await session.snapshot(SessionFamily, "k", context),
		).toEqualTypeOf<Readonly<State> | undefined>();
		expectTypeOf(
			await session.snapshot(
				ConversationFamily,
				ROOT_CONVERSATION_ID,
				"k",
				context,
			),
		).toEqualTypeOf<Readonly<State> | undefined>();
		expectTypeOf(
			await session.snapshot(TaskFamily, taskId, "k", context),
		).toEqualTypeOf<Readonly<State> | undefined>();
		await session
			// @ts-expect-error
			.snapshot(SessionFamily, "k", 1, context)
			.catch(() => undefined);
		await session.close(context);
	});

	it("types historical reads, states, watches, and typed entries", () => {
		const Note = defineEntry<{ text: string }>("t.note");
		const Marker = defineEntry("t.marker");
		type Rewound = Promise<Readonly<State> | undefined>;
		type StateOf = Promise<DocumentState<State> | undefined>;
		type WatchOf = Promise<DocumentWatch<State> | undefined>;
		const check = async (
			session: Session,
			tx: Tx,
			conversationId: ConversationId,
			taskId: TaskId,
			at: EntryId,
		) => {
			expectTypeOf(
				session.snapshotAsOf(RewindableDoc, conversationId, at, context),
			).toEqualTypeOf<Rewound>();
			expectTypeOf(
				session.snapshotAsOf(
					ConversationFamily,
					conversationId,
					"k",
					at,
					context,
				),
			).toEqualTypeOf<Rewound>();
			// @ts-expect-error
			void session.snapshotAsOf(LatestDoc, conversationId, at, context);
			// @ts-expect-error
			void session.snapshotAsOf(SessionDoc, conversationId, at, context);
			// @ts-expect-error
			void session.snapshotAsOf(TaskDoc, taskId, at, context);

			expectTypeOf(
				session.documentState(SessionDoc, context),
			).toEqualTypeOf<StateOf>();
			expectTypeOf(
				session.documentState(LatestDoc, conversationId, context),
			).toEqualTypeOf<StateOf>();
			expectTypeOf(
				session.documentState(TaskDoc, taskId, context),
			).toEqualTypeOf<StateOf>();
			expectTypeOf(
				session.documentState(SessionFamily, "k", context),
			).toEqualTypeOf<StateOf>();
			expectTypeOf(
				session.documentState(
					ConversationFamily,
					conversationId,
					"k",
					context,
				),
			).toEqualTypeOf<StateOf>();
			expectTypeOf(
				session.documentState(TaskFamily, taskId, "k", context),
			).toEqualTypeOf<StateOf>();
			expectTypeOf(
				session.watchDoc(SessionDoc, context),
			).toEqualTypeOf<WatchOf>();
			expectTypeOf(
				session.watchDoc(LatestDoc, conversationId, context),
			).toEqualTypeOf<WatchOf>();
			expectTypeOf(
				session.watchDoc(TaskDoc, taskId, context),
			).toEqualTypeOf<WatchOf>();
			expectTypeOf(
				session.watchDoc(SessionFamily, "k", context),
			).toEqualTypeOf<WatchOf>();
			expectTypeOf(
				session.watchDoc(ConversationFamily, conversationId, "k", context),
			).toEqualTypeOf<WatchOf>();
			expectTypeOf(
				session.watchDoc(TaskFamily, taskId, "k", context),
			).toEqualTypeOf<WatchOf>();
			// @ts-expect-error
			void session.watchDoc(SessionDoc, conversationId, context);

			expectTypeOf(await tx.entry(at)).toEqualTypeOf<
				EntryRecord | undefined
			>();
			expectTypeOf(await tx.entry(Note, at)).toEqualTypeOf<
				TypedEntry<{ text: string }> | undefined
			>();
			expectTypeOf(
				await tx.appendEntry(conversationId, { kind: "t.raw" }),
			).toEqualTypeOf<EntryRecord>();
			const note = await tx.appendEntry(Note, conversationId, {
				data: { text: "x" },
			});
			expectTypeOf(note).toEqualTypeOf<TypedEntry<{ text: string }>>();
			expectTypeOf(note.data.text).toEqualTypeOf<string>();
			expectTypeOf(
				await tx.appendEntry(Marker, conversationId, {}),
			).toEqualTypeOf<TypedEntry<never>>();
			// @ts-expect-error
			await tx.appendEntry(Note, conversationId, {});
			// @ts-expect-error
			await tx.appendEntry(Note, conversationId, { data: { text: 1 } });
			await tx.appendEntry(Note, conversationId, {
				// @ts-expect-error
				kind: "t.note",
				data: { text: "x" },
			});
			// @ts-expect-error
			await tx.appendEntry(Marker, conversationId, { data: 1 });
		};
		expect(check).toBeTypeOf("function");
	});
});
