// CONSUMER LIFECYCLE ----------------------------------------------------------

import { describe, expect, it, vi } from "vitest";
import {
	type Context,
	createRemoteServiceBinding,
	defineService,
	type RemoteServiceTransport,
	type ReplicatedState,
	type ServiceInstanceAddress,
	type ServiceInstanceSnapshot,
	type ServiceMemberSnapshot,
	type ServiceProviderUpdate,
	type ServiceSubscriptionSnapshot,
} from "../src/index.ts";
import { BACKGROUND_CONTEXT } from "../src/scope/index.ts";

// TYPES -----------------------------------------------------------------------

interface Counter {
	readonly state: ReplicatedState<{ value: number }>;
	increment(by: number, context: Context): Promise<number>;
}

interface Keyed {
	readonly state: ReplicatedState<{ value: number }>;
	ping(context: Context): Promise<string>;
}

interface LocalOnly {
	ping(context: Context): Promise<void>;
}

// CONSTANTS -------------------------------------------------------------------

const Counter = defineService<Counter>("test.consumer-counter");
const Keyed = defineService<Keyed>("test.consumer-keyed");
const LocalOnly = defineService<LocalOnly>("test.consumer-local", {
	local: true,
});
const address: ServiceInstanceAddress = { key: "instance-1", generation: 1 };

// SNAPSHOTS -------------------------------------------------------------------

function stateMember(value: unknown, sequence = 0): ServiceMemberSnapshot {
	return {
		name: "state",
		kind: "state",
		sequence,
		ops: [["r", value]] as never,
	};
}

function methodMember(name: string): ServiceMemberSnapshot {
	return { name, kind: "method" };
}

function instance(members: ServiceMemberSnapshot[]): ServiceInstanceSnapshot {
	return { members };
}

function singletonSnapshot(
	members: ServiceMemberSnapshot[],
): ServiceSubscriptionSnapshot {
	return {
		serviceId: Counter.id,
		mode: "singleton",
		instances: [instance(members)],
	};
}

function keyedSnapshot(
	instances: ServiceInstanceSnapshot[] = [
		{
			instance: address,
			members: [stateMember({ value: 0 }), methodMember("ping")],
		},
	],
): ServiceSubscriptionSnapshot {
	return { serviceId: Keyed.id, mode: "keyed", instances };
}

// TRANSPORT -------------------------------------------------------------------

type Listener = (update: ServiceProviderUpdate, context: Context) => void;

function fakeTransport(
	snapshot: ServiceSubscriptionSnapshot,
	options: { closeFails?: boolean; subscribeFails?: Error } = {},
) {
	let listener: Listener | undefined;
	let activated = false;
	let closed = false;
	const invoke = vi.fn(async () => undefined);
	const transport: RemoteServiceTransport = {
		invoke,
		async subscribe(_serviceId, _mode, next) {
			if (options.subscribeFails) throw options.subscribeFails;
			listener = next;
			return {
				snapshot,
				activate() {
					activated = true;
				},
				async close() {
					if (options.closeFails) throw new Error("close failed");
					closed = true;
				},
			};
		},
	};

	return {
		transport,
		invoke,
		emit(update: ServiceProviderUpdate) {
			listener?.(update, BACKGROUND_CONTEXT);
		},
		isActivated: () => activated,
		isClosed: () => closed,
	};
}

// BINDING ---------------------------------------------------------------------

function makeBinding(
	transport: RemoteServiceTransport,
	services: readonly { readonly id: string; readonly local: boolean }[] = [
		Counter,
	],
	onError: (error: Error) => void = () => {},
) {
	return createRemoteServiceBinding({ services, transport, onError });
}

describe("remote service binding validation", () => {
	it("rejects duplicate service ids and local services", () => {
		expect(() =>
			makeBinding({} as RemoteServiceTransport, [Counter, Counter]),
		).toThrow("duplicate service IDs");

		const binding = makeBinding({} as RemoteServiceTransport, [LocalOnly]);
		expect(() => binding.use(LocalOnly)).toThrow("is process-local");
	});

	it("rejects services outside the allowlist", () => {
		const binding = makeBinding({} as RemoteServiceTransport, [Counter]);
		expect(() => binding.use(Keyed)).toThrow("is not allowlisted");
	});

	it("rejects mixing singleton and keyed access", () => {
		const binding = createRemoteServiceBinding({
			services: [Counter],
			transport: {} as RemoteServiceTransport,
			bound: false,
		});
		binding.use(Counter);

		expect(() => binding.observe(Counter, () => {})).toThrow(
			"is already used as singleton",
		);
	});

	it("rejects access after disposal", async () => {
		const binding = createRemoteServiceBinding({
			services: [Counter],
			transport: {} as RemoteServiceTransport,
			bound: false,
		});
		await binding.dispose(BACKGROUND_CONTEXT);

		expect(() => binding.use(Counter)).toThrow("Binding disposed");
		expect(() => binding.observe(Counter, () => {})).toThrow(
			"Binding disposed",
		);
		await expect(binding.ready(BACKGROUND_CONTEXT)).rejects.toThrow(
			"Binding disposed",
		);
	});

	it("reports subscription failures without claiming readiness", async () => {
		const failure = new Error("subscribe failed");
		const errors: Error[] = [];
		const binding = makeBinding(
			fakeTransport(singletonSnapshot([]), { subscribeFails: failure })
				.transport,
			[Counter],
			(error) => errors.push(error),
		);
		binding.use(Counter);

		await expect(binding.ready(BACKGROUND_CONTEXT)).rejects.toBe(failure);
		expect(errors).toEqual([failure]);
	});
});

describe("remote singleton members", () => {
	it("hydrates state and invokes methods with business arguments", async () => {
		const fake = fakeTransport(
			singletonSnapshot([
				stateMember({ value: 5 }),
				methodMember("increment"),
			]),
		);
		const binding = makeBinding(fake.transport);
		const counter = binding.use(Counter);
		await binding.ready(BACKGROUND_CONTEXT);

		expect(fake.isActivated()).toBe(true);
		expect(counter.state.value).toEqual({ value: 5 });
		await expect(
			counter.increment(2, BACKGROUND_CONTEXT),
		).resolves.toBeUndefined();
		expect(fake.invoke).toHaveBeenCalledWith(
			{ serviceId: Counter.id, member: "increment", args: [2] },
			BACKGROUND_CONTEXT,
		);

		await binding.dispose(BACKGROUND_CONTEXT);
	});

	it("enforces member kinds and subscription listeners", async () => {
		const fake = fakeTransport(
			singletonSnapshot([
				stateMember({ value: 0 }),
				methodMember("increment"),
			]),
		);
		const binding = makeBinding(fake.transport);
		const counter = binding.use(Counter);
		await binding.ready(BACKGROUND_CONTEXT);

		expect(() => counter.state.subscribe(123 as never)).toThrow(
			"subscription listener must be a function",
		);
		expect(() =>
			(counter.state as unknown as (context: Context) => void)(
				BACKGROUND_CONTEXT,
			),
		).toThrow("is state, not method");
		expect(
			() => (counter.increment as unknown as { value: unknown }).value,
		).toThrow("is method, not state");

		await binding.dispose(BACKGROUND_CONTEXT);
	});

	it("requires a trailing context for methods", async () => {
		const fake = fakeTransport(
			singletonSnapshot([methodMember("increment")]),
		);
		const binding = makeBinding(fake.transport);
		const counter = binding.use(Counter);
		await binding.ready(BACKGROUND_CONTEXT);

		await expect(
			counter.increment(1, undefined as never),
		).rejects.toMatchObject({
			code: "service_invalid_value",
		});
		expect(fake.invoke).not.toHaveBeenCalled();

		await binding.dispose(BACKGROUND_CONTEXT);
	});

	it("rejects a used member that disappears from a reset", async () => {
		const fake = fakeTransport(
			singletonSnapshot([
				stateMember({ value: 0 }),
				methodMember("increment"),
			]),
		);
		const errors: Error[] = [];
		const binding = makeBinding(fake.transport, [Counter], (error) =>
			errors.push(error),
		);
		const counter = binding.use(Counter);
		await binding.ready(BACKGROUND_CONTEXT);

		(counter as unknown as Record<string, { value: unknown }>).missing.value;
		fake.emit({
			type: "reset",
			snapshot: singletonSnapshot([stateMember({ value: 1 })]),
		});

		expect(errors[0]?.message).toContain("Unknown remote service member");
		await binding.dispose(BACKGROUND_CONTEXT);
	});
});

describe("remote singleton updates", () => {
	it("validates reset snapshots and lifecycle updates", async () => {
		const cases: Array<[string, ServiceProviderUpdate]> = [
			[
				"Wrong reset service",
				{
					type: "reset",
					snapshot: {
						...singletonSnapshot([stateMember({ value: 1 })]),
						serviceId: "other",
					},
				},
			],
			[
				"Wrong reset service",
				{
					type: "reset",
					snapshot: {
						...singletonSnapshot([stateMember({ value: 1 })]),
						instances: [
							instance([stateMember(1)]),
							instance([stateMember(2)]),
						],
					},
				},
			],
			[
				"Invalid address",
				{
					type: "reset",
					snapshot: {
						...singletonSnapshot([stateMember({ value: 1 })]),
						instances: [
							{
								instance: address,
								members: [stateMember({ value: 1 })],
							},
						],
					},
				},
			],
			[
				"Full reset required",
				{
					type: "reset",
					snapshot: singletonSnapshot([
						{
							name: "state",
							kind: "state",
							sequence: 1,
							ops: [["s", ["value"], 1]] as never,
						},
					]),
				},
			],
			[
				"Unexpected address",
				{
					type: "replaced",
					snapshot: { instance: address, members: [] },
				},
			],
			[
				"Non-state member: test.consumer-counter.increment",
				{
					type: "state",
					member: "increment",
					sequence: 1,
					ops: [["r", { value: 1 }]] as never,
				},
			],
		];

		for (const [message, update] of cases) {
			const fake = fakeTransport(
				singletonSnapshot([
					stateMember({ value: 0 }),
					methodMember("increment"),
				]),
			);
			const errors: Error[] = [];
			const binding = makeBinding(fake.transport, [Counter], (error) =>
				errors.push(error),
			);
			binding.use(Counter);
			await binding.ready(BACKGROUND_CONTEXT);

			fake.emit(update);

			expect(errors[0]?.message).toContain(message);
			await binding.dispose(BACKGROUND_CONTEXT);
		}
	});

	it("clears state on an empty reset and ignores wrong addressed updates", async () => {
		const fake = fakeTransport(
			singletonSnapshot([
				stateMember({ value: 1 }),
				methodMember("increment"),
			]),
		);
		const binding = makeBinding(fake.transport);
		const counter = binding.use(Counter);
		await binding.ready(BACKGROUND_CONTEXT);

		fake.emit({
			type: "reset",
			snapshot: { serviceId: Counter.id, mode: "singleton", instances: [] },
		});
		expect(() => counter.state.value).not.toThrow();
		expect(counter.state.value).toBeUndefined();

		fake.emit({
			type: "state",
			instance: address,
			member: "state",
			sequence: 1,
			ops: [["r", { value: 9 }]] as never,
		});
		expect(counter.state.value).toBeUndefined();

		await binding.dispose(BACKGROUND_CONTEXT);
	});

	it("reports disposal failures as an aggregate", async () => {
		const fake = fakeTransport(
			singletonSnapshot([stateMember({ value: 0 })]),
			{
				closeFails: true,
			},
		);
		const binding = makeBinding(fake.transport);
		binding.use(Counter);
		await binding.ready(BACKGROUND_CONTEXT);

		await expect(binding.dispose(BACKGROUND_CONTEXT)).rejects.toThrow(
			"Failed to dispose services",
		);
	});
});

describe("remote keyed lifecycle", () => {
	it("applies generation-matched state and ignores stale generations", async () => {
		const fake = fakeTransport(keyedSnapshot());
		const errors: Error[] = [];
		const binding = makeBinding(fake.transport, [Keyed], (error) =>
			errors.push(error),
		);
		const observed: Keyed[] = [];
		const stop = binding.observe(Keyed, (service) => {
			observed.push(service);
		});
		await binding.ready(BACKGROUND_CONTEXT);
		await vi.waitFor(() => expect(observed.length).toBe(1));
		expect(observed[0]!.state.value).toEqual({ value: 0 });

		fake.emit({
			type: "state",
			instance: address,
			member: "state",
			sequence: 1,
			ops: [["r", { value: 2 }]] as never,
		});
		expect(observed[0]!.state.value).toEqual({ value: 2 });

		fake.emit({
			type: "state",
			instance: { ...address, generation: 99 },
			member: "state",
			sequence: 2,
			ops: [["r", { value: 3 }]] as never,
		});
		expect(observed[0]!.state.value).toEqual({ value: 2 });

		stop();
		await binding.dispose(BACKGROUND_CONTEXT);
	});

	it("validates keyed reset snapshots", async () => {
		const cases: Array<[string, ServiceSubscriptionSnapshot]> = [
			[
				"Invalid address",
				{
					serviceId: Keyed.id,
					mode: "keyed",
					instances: [instance([stateMember(0)])],
				},
			],
			[
				"Duplicate key",
				{
					serviceId: Keyed.id,
					mode: "keyed",
					instances: [
						{ instance: address, members: [stateMember(0)] },
						{ instance: address, members: [stateMember(0)] },
					],
				},
			],
			[
				"Full reset required",
				{
					serviceId: Keyed.id,
					mode: "keyed",
					instances: [
						{
							instance: address,
							members: [
								{
									name: "state",
									kind: "state",
									sequence: 1,
									ops: [["s", ["value"], 1]] as never,
								},
							],
						},
					],
				},
			],
		];

		for (const [message, snapshot] of cases) {
			const fake = fakeTransport(keyedSnapshot());
			const errors: Error[] = [];
			const binding = makeBinding(fake.transport, [Keyed], (error) =>
				errors.push(error),
			);
			const stop = binding.observe(Keyed, () => {});
			await binding.ready(BACKGROUND_CONTEXT);

			fake.emit({ type: "reset", snapshot });

			expect(errors[0]?.message).toContain(message);
			stop();
			await binding.dispose(BACKGROUND_CONTEXT);
		}
	});

	it("rejects singleton lifecycle updates for keyed services", async () => {
		const fake = fakeTransport(keyedSnapshot());
		const errors: Error[] = [];
		const binding = makeBinding(fake.transport, [Keyed], (error) =>
			errors.push(error),
		);
		const stop = binding.observe(Keyed, () => {});
		await binding.ready(BACKGROUND_CONTEXT);

		fake.emit({ type: "unavailable" });
		fake.emit({ type: "replaced", snapshot: { members: [] } });

		expect(errors.map((error) => error.message)).toEqual([
			"Wrong lifecycle",
			"Wrong lifecycle",
		]);
		stop();
		await binding.dispose(BACKGROUND_CONTEXT);
	});

	it("closes observed views when an instance is closed and respawns reused keys", async () => {
		const fake = fakeTransport(keyedSnapshot());
		const binding = makeBinding(fake.transport, [Keyed]);
		const observed: Keyed[] = [];
		const contexts: Context[] = [];
		const stop = binding.observe(Keyed, (service, context) => {
			observed.push(service);
			contexts.push(context);
		});
		await binding.ready(BACKGROUND_CONTEXT);
		await vi.waitFor(() => expect(observed.length).toBe(1));

		fake.emit({ type: "closed", instance: address });
		let firstError: unknown;
		try {
			observed[0]!.state.value;
		} catch (error) {
			firstError = error;
		}
		expect(firstError).toBeInstanceOf(Error);
		expect((firstError as Error).message).toContain("observation is closed");

		fake.emit({
			type: "spawned",
			instance: {
				instance: { key: address.key, generation: 2 },
				members: [stateMember({ value: 7 }), methodMember("ping")],
			},
		});
		await vi.waitFor(() => expect(observed.length).toBe(2));
		expect(observed[1] === observed[0]).toBe(false);
		expect(contexts[1]?.abortSignal?.aborted).toBe(false);
		let secondValue: unknown;
		try {
			secondValue = observed[1]!.state.value;
		} catch (error) {
			secondValue = error;
		}
		expect(secondValue).toEqual({ value: 7 });

		stop();
		await binding.dispose(BACKGROUND_CONTEXT);
	});
});
