// STATE CODEC -----------------------------------------------------------------

import {
	type Decoder,
	decoder,
	type Encoder,
	encoder,
} from "../patch/index.ts";
import type {
	ServiceInstanceAddress,
	ServiceInstanceSnapshot,
	ServiceProviderUpdate,
	ServiceSubscriptionSnapshot,
} from "../types.ts";
import {
	sameAddress,
	type WireServiceProviderUpdate,
	type WireServiceSubscriptionSnapshot,
} from "./wire.ts";

// TYPES -----------------------------------------------------------------------

export interface ServiceStateEncoder {
	encodeSnapshot(
		snapshot: ServiceSubscriptionSnapshot,
	): WireServiceSubscriptionSnapshot;
	encodeUpdate(update: ServiceProviderUpdate): WireServiceProviderUpdate;
}

// state decoder

export interface ServiceStateDecoder {
	decodeSnapshot(
		snapshot: WireServiceSubscriptionSnapshot,
	): ServiceSubscriptionSnapshot;
	decodeUpdate(update: WireServiceProviderUpdate): ServiceProviderUpdate;
}

// ENTRIES ---------------------------------------------------------------------

interface CodecEntry<C> {
	readonly instance: ServiceInstanceAddress | undefined;
	readonly codec: C;
}

// KEYS ------------------------------------------------------------------------

function stateKey(
	instance: ServiceInstanceAddress | undefined,
	member: string,
): string {
	return JSON.stringify([
		instance?.key ?? null,
		instance?.generation ?? null,
		member,
	]);
}

// snapshot member

type SnapshotMember<TOp> =
	| { readonly name: string; readonly kind: "method" }
	| {
			readonly name: string;
			readonly kind: "state";
			readonly sequence: number;
			readonly ops: readonly TOp[];
	  };

// snapshot instance

type SnapshotInstance<TOp> = {
	readonly instance?: ServiceInstanceAddress;
	readonly members: readonly SnapshotMember<TOp>[];
};

// map instance

function mapInstance<TInput, TOutput, TCodec>(
	instance: SnapshotInstance<TInput>,
	codecs: StateCodecRegistry<TCodec>,
	apply: (codec: TCodec, ops: readonly TInput[]) => readonly TOutput[],
): SnapshotInstance<TOutput> {
	const members = instance.members.map((member) => {
		if (member.kind !== "state") return member;

		const codec = codecs.add(instance.instance, member.name);
		return { ...member, ops: apply(codec, member.ops) };
	});

	return { ...instance, members };
}

// snapshot subscription

type SnapshotSubscription<TOp> = Omit<
	ServiceSubscriptionSnapshot,
	"instances"
> & {
	readonly instances: readonly SnapshotInstance<TOp>[];
};

// snapshot update

type SnapshotUpdate<TOp> =
	| {
			readonly type: "state";
			readonly instance?: ServiceInstanceAddress;
			readonly member: string;
			readonly sequence: number;
			readonly ops: readonly TOp[];
	  }
	| { readonly type: "reset"; readonly snapshot: SnapshotSubscription<TOp> }
	| { readonly type: "unavailable" }
	| { readonly type: "replaced"; readonly snapshot: SnapshotInstance<TOp> }
	| { readonly type: "spawned"; readonly instance: SnapshotInstance<TOp> }
	| { readonly type: "closed"; readonly instance: ServiceInstanceAddress };

// map update

function mapUpdate<TInput, TOutput, TCodec>(
	update: SnapshotUpdate<TInput>,
	codecs: StateCodecRegistry<TCodec>,
	mapOne: (
		instance: SnapshotInstance<TInput>,
		codecs: StateCodecRegistry<TCodec>,
	) => SnapshotInstance<TOutput>,
	apply: (codec: TCodec, ops: readonly TInput[]) => readonly TOutput[],
): SnapshotUpdate<TOutput> {
	switch (update.type) {
		case "reset":
			codecs.reset();
			return {
				...update,
				snapshot: {
					...update.snapshot,
					instances: update.snapshot.instances.map((instance) =>
						mapOne(instance, codecs),
					),
				},
			};
		case "state":
			return {
				...update,
				ops: apply(codecs.get(update.instance, update.member), update.ops),
			};
		case "replaced":
			codecs.reset();
			return {
				...update,
				snapshot: mapOne(update.snapshot, codecs),
			};
		case "spawned":
			return {
				...update,
				instance: mapOne(update.instance, codecs),
			};
		case "unavailable":
			codecs.reset();
			return update;
		case "closed":
			codecs.removeInstance(update.instance);
			return update;
	}
}

// ENCODE HELPER ---------------------------------------------------------------

function encodeInstance(
	instance: ServiceInstanceSnapshot,
	codecs: StateCodecRegistry<Encoder>,
): WireServiceSubscriptionSnapshot["instances"][number] {
	return mapInstance(instance, codecs, (codec, ops) => codec.encode(ops));
}

// DECODE HELPER ---------------------------------------------------------------

function decodeInstance(
	instance: WireServiceSubscriptionSnapshot["instances"][number],
	codecs: StateCodecRegistry<Decoder>,
): ServiceInstanceSnapshot {
	return mapInstance(instance, codecs, (codec, ops) => codec.decode(ops));
}

// encode snapshot

function encodeSnapshot(
	snapshot: ServiceSubscriptionSnapshot,
	codecs: StateCodecRegistry<Encoder>,
): WireServiceSubscriptionSnapshot {
	return {
		...snapshot,
		instances: snapshot.instances.map((instance) =>
			encodeInstance(instance, codecs),
		),
	};
}

// decode snapshot

function decodeSnapshot(
	snapshot: WireServiceSubscriptionSnapshot,
	codecs: StateCodecRegistry<Decoder>,
): ServiceSubscriptionSnapshot {
	return {
		...snapshot,
		instances: snapshot.instances.map((instance) =>
			decodeInstance(instance, codecs),
		),
	};
}

// encode update

function encodeUpdate(
	update: ServiceProviderUpdate,
	codecs: StateCodecRegistry<Encoder>,
): WireServiceProviderUpdate {
	return mapUpdate(update, codecs, encodeInstance, (codec, ops) =>
		codec.encode(ops),
	);
}

// decode update

function decodeUpdate(
	update: WireServiceProviderUpdate,
	codecs: StateCodecRegistry<Decoder>,
): ServiceProviderUpdate {
	return mapUpdate(update, codecs, decodeInstance, (codec, ops) =>
		codec.decode(ops),
	);
}

// create codec

function createServiceCodec<
	TCodec,
	TSnapshot,
	TUpdate,
	TWireSnapshot,
	TWireUpdate,
>(
	create: () => TCodec,
	mapSnapshot: (
		snapshot: TSnapshot,
		codecs: StateCodecRegistry<TCodec>,
	) => TWireSnapshot,
	mapUpdate: (
		update: TUpdate,
		codecs: StateCodecRegistry<TCodec>,
	) => TWireUpdate,
): {
	snapshot(snapshot: TSnapshot): TWireSnapshot;
	update(update: TUpdate): TWireUpdate;
} {
	const codecs = new StateCodecRegistry<TCodec>(create);
	return {
		snapshot(snapshot) {
			codecs.reset();
			return mapSnapshot(snapshot, codecs);
		},
		update(update) {
			return mapUpdate(update, codecs);
		},
	};
}

// ENCODER ---------------------------------------------------------------------

export function createServiceStateEncoder(): ServiceStateEncoder {
	const codec = createServiceCodec(encoder, encodeSnapshot, encodeUpdate);
	return {
		encodeSnapshot: codec.snapshot,
		encodeUpdate: codec.update,
	};
}

// DECODER ---------------------------------------------------------------------

export function createServiceStateDecoder(): ServiceStateDecoder {
	const codec = createServiceCodec(decoder, decodeSnapshot, decodeUpdate);
	return {
		decodeSnapshot: codec.snapshot,
		decodeUpdate: codec.update,
	};
}

// REGISTRY --------------------------------------------------------------------

class StateCodecRegistry<C> {
	readonly #create: () => C;
	readonly #entries = new Map<string, CodecEntry<C>>();

	constructor(create: () => C) {
		this.#create = create;
	}

	reset(): void {
		this.#entries.clear();
	}

	add(instance: ServiceInstanceAddress | undefined, member: string): C {
		const key = stateKey(instance, member);
		if (this.#entries.has(key)) {
			throw new Error("Duplicate state");
		}

		const codec = this.#create();
		this.#entries.set(key, { instance, codec });

		return codec;
	}

	get(instance: ServiceInstanceAddress | undefined, member: string): C {
		const codec = this.#entries.get(stateKey(instance, member))?.codec;
		if (codec === undefined) {
			throw new Error("Unknown state");
		}

		return codec;
	}

	removeInstance(instance: ServiceInstanceAddress): void {
		for (const [key, entry] of this.#entries) {
			if (sameAddress(entry.instance, instance)) {
				this.#entries.delete(key);
			}
		}
	}
}
