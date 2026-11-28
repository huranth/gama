// SERVICE WIRE VALIDATION -----------------------------------------------------

import { describe, expect, it } from "vitest";
import {
	createServiceCatalogueCall,
	createServiceSubscribeCall,
	createServiceUnsubscribeCall,
	decodeServiceControlCall,
	parseServiceCall,
	parseServiceCatalogue,
	parseServiceProviderUpdate,
	parseServiceSubscriptionSnapshot,
} from "../src/index.ts";

// address

const address = { key: "instance", generation: 1 };

// snapshot

function snapshot(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		serviceId: "gama.models",
		mode: "singleton",
		instances: [
			{
				members: [
					{
						name: "state",
						kind: "state",
						sequence: 0,
						ops: [["r", { revision: 0 }]],
					},
					{ name: "list", kind: "method" },
				],
			},
		],
		...overrides,
	};
}

describe("service call validation", () => {
	it("accepts calls with and without an instance address", () => {
		expect(
			parseServiceCall({
				serviceId: "svc",
				member: "method",
				args: [1, true, null],
			}),
		).toEqual({ serviceId: "svc", member: "method", args: [1, true, null] });
		expect(
			parseServiceCall({
				serviceId: "svc",
				member: "method",
				args: [],
				instance: address,
			}),
		).toEqual({
			serviceId: "svc",
			member: "method",
			args: [],
			instance: address,
		});
	});

	it.each([
		[{ serviceId: "", member: "method", args: [] }],
		[{ serviceId: "svc", member: "", args: [] }],
		[{ serviceId: "svc", member: "method" }],
		[{ serviceId: "svc", member: "method", args: "no" }],
		[{ serviceId: "svc", member: "method", args: [], extra: true }],
		[
			{
				serviceId: "svc",
				member: "method",
				args: [],
				instance: { key: "x", generation: 0 },
			},
		],
		[
			{
				serviceId: "svc",
				member: "method",
				args: [],
				instance: { key: "x", generation: 1.5 },
			},
		],
		[
			{
				serviceId: "svc",
				member: "method",
				args: [],
				instance: { key: "x", generation: 1, z: 1 },
			},
		],
	])("rejects malformed call %#", (call) => {
		expect(() => parseServiceCall(call)).toThrow(TypeError);
	});
});

describe("service catalogue validation", () => {
	it("accepts unique entries and rejects duplicate IDs", () => {
		expect(
			parseServiceCatalogue([
				{ serviceId: "one", mode: "singleton" },
				{ serviceId: "two", mode: "keyed" },
			]),
		).toHaveLength(2);
		expect(() =>
			parseServiceCatalogue([
				{ serviceId: "one", mode: "singleton" },
				{ serviceId: "one", mode: "keyed" },
			]),
		).toThrow("Invalid service catalogue");
	});

	it.each([
		[null],
		[{}],
		[[{ serviceId: "", mode: "singleton" }]],
		[[{ serviceId: "one", mode: "other" }]],
		[[{ serviceId: "one", mode: "singleton", extra: true }]],
	])("rejects malformed catalogue %#", (value) => {
		expect(() => parseServiceCatalogue(value)).toThrow(TypeError);
	});
});

describe("service snapshot validation", () => {
	it("accepts method and state members", () => {
		expect(parseServiceSubscriptionSnapshot(snapshot())).toMatchObject({
			serviceId: "gama.models",
			mode: "singleton",
		});
	});

	it.each([
		[snapshot({ serviceId: "" })],
		[snapshot({ mode: "other" })],
		[snapshot({ instances: {} })],
		[snapshot({ extra: true })],
		[snapshot({ instances: [{}] })],
		[snapshot({ instances: [{ members: [{}], extra: true }] })],
		[
			snapshot({
				instances: [
					{ members: [{ name: "m", kind: "method", extra: true }] },
				],
			}),
		],
		[snapshot({ instances: [{ members: [{ name: "", kind: "method" }] }] })],
		[
			snapshot({
				instances: [
					{
						members: [
							{ name: "s", kind: "state", sequence: -1, ops: [] },
						],
					},
				],
			}),
		],
		[
			snapshot({
				instances: [
					{
						members: [{ name: "s", kind: "state", sequence: 0, ops: {} }],
					},
				],
			}),
		],
		[
			snapshot({
				instances: [
					{
						members: [
							{ name: "s", kind: "state", sequence: 0, ops: [["?"]] },
						],
					},
				],
			}),
		],
		[
			snapshot({
				instances: [{ members: [{ name: "s", kind: "unknown" }] }],
			}),
		],
	])("rejects malformed snapshot %#", (value) => {
		expect(() => parseServiceSubscriptionSnapshot(value)).toThrow(TypeError);
	});
});

describe("service provider update validation", () => {
	it("accepts every update variant", () => {
		expect(
			parseServiceProviderUpdate({
				type: "state",
				instance: address,
				member: "state",
				sequence: 1,
				ops: [["s", ["revision"], 1]],
			}),
		).toMatchObject({ type: "state" });
		expect(
			parseServiceProviderUpdate({ type: "reset", snapshot: snapshot() }),
		).toMatchObject({
			type: "reset",
		});
		expect(parseServiceProviderUpdate({ type: "unavailable" })).toEqual({
			type: "unavailable",
		});
		expect(
			parseServiceProviderUpdate({
				type: "replaced",
				snapshot: {
					instance: address,
					members: [{ name: "m", kind: "method" }],
				},
			}),
		).toMatchObject({ type: "replaced" });
		expect(
			parseServiceProviderUpdate({
				type: "spawned",
				instance: {
					instance: address,
					members: [{ name: "m", kind: "method" }],
				},
			}),
		).toMatchObject({ type: "spawned" });
		expect(
			parseServiceProviderUpdate({ type: "closed", instance: address }),
		).toEqual({
			type: "closed",
			instance: address,
		});
	});

	it.each([
		[{}],
		[[]],
		[{ type: "unknown" }],
		[{ type: "state", member: "state", sequence: 0, ops: [] }],
		[{ type: "state", member: "", sequence: 1, ops: [] }],
		[{ type: "state", member: "state", sequence: 1, ops: [], extra: true }],
		[{ type: "state", member: "state", sequence: 1, ops: [["?"]] }],
		[
			{
				type: "state",
				member: "state",
				sequence: 1,
				ops: [],
				instance: { key: "", generation: 1 },
			},
		],
		[{ type: "unavailable", extra: true }],
		[{ type: "closed", instance: { key: "x", generation: 0 } }],
		[{ type: "replaced", snapshot: { members: [], extra: true } }],
		[
			{
				type: "spawned",
				instance: { members: [{ name: "m", kind: "method", extra: true }] },
			},
		],
		[
			{
				type: "reset",
				snapshot: {
					...snapshot(),
					instances: [
						{
							members: [
								{
									name: "state",
									kind: "state",
									sequence: 1,
									ops: [["s", ["revision"], 1]],
								},
							],
						},
					],
				},
			},
		],
	])("rejects malformed update %#", (value) => {
		expect(() => parseServiceProviderUpdate(value)).toThrow(TypeError);
	});
});

describe("service control decoding", () => {
	it("decodes valid control calls", () => {
		expect(decodeServiceControlCall(createServiceCatalogueCall())).toEqual({
			type: "catalogue",
		});
		expect(
			decodeServiceControlCall(
				createServiceSubscribeCall("sub", "svc", "keyed"),
			),
		).toEqual({
			type: "subscribe",
			subscriptionId: "sub",
			serviceId: "svc",
			mode: "keyed",
		});
		expect(
			decodeServiceControlCall(createServiceUnsubscribeCall("sub")),
		).toEqual({
			type: "unsubscribe",
			subscriptionId: "sub",
		});
	});

	it("rejects control calls with an instance or malformed arguments", () => {
		expect(
			decodeServiceControlCall({
				...createServiceCatalogueCall(),
				instance: address,
			}),
		).toBeUndefined();
		expect(
			decodeServiceControlCall({
				serviceId: "$chord.service",
				member: "subscribe",
				args: ["sub", "svc"],
			}),
		).toBeUndefined();
		expect(
			decodeServiceControlCall({
				serviceId: "$chord.service",
				member: "subscribe",
				args: ["sub", "", "singleton"],
			}),
		).toBeUndefined();
		expect(
			decodeServiceControlCall({
				serviceId: "$chord.service",
				member: "unsubscribe",
				args: [],
			}),
		).toBeUndefined();
		expect(
			decodeServiceControlCall({
				serviceId: "other",
				member: "catalogue",
				args: [],
			}),
		).toBeUndefined();
	});
});
