// INSTANCES -------------------------------------------------------------------

import { describe, expect, it, vi } from "vitest";
import { InstanceDirectory } from "../src/peers/instances.ts";

// entry

function entry(key: string, generation = 1, service: object = { key }) {
	return { key, generation, service, deactivate: vi.fn<() => void>() };
}

// directory

function directory(
	ready: boolean,
	onError = vi.fn(),
): {
	dir: InstanceDirectory<ReturnType<typeof entry>>;
	onError: ReturnType<typeof vi.fn>;
} {
	return {
		dir: new InstanceDirectory({ ready, onError }),
		onError,
	};
}

describe("InstanceDirectory", () => {
	it("defers observers until the directory is ready", () => {
		const { dir } = directory(false);
		const target = entry("one");
		const handler = vi.fn();
		dir.insert(target);
		dir.observe(handler);

		expect(handler).not.toHaveBeenCalled();
		expect(dir.observerCount).toBe(1);
		expect(dir.get("one")).toBe(target);

		dir.ready();
		expect(handler).toHaveBeenCalledWith(target.service, expect.anything());
		expect(handler).toHaveBeenCalledTimes(1);

		dir.ready();
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it("starts existing and future entries for an observer when ready", () => {
		const { dir } = directory(true);
		const first = entry("first", 1);
		dir.insert(first);
		const handler = vi.fn();
		const stop = dir.observe(handler);
		expect(handler).toHaveBeenCalledTimes(1);

		const second = entry("second", 1);
		dir.insert(second);
		expect(handler).toHaveBeenCalledTimes(2);
		expect(handler.mock.calls[1]?.[0]).toBe(second.service);

		stop();
		stop();
		dir.insert(entry("third"));
		expect(handler).toHaveBeenCalledTimes(2);
		expect(dir.observerCount).toBe(0);
	});

	it("rejects duplicate keys and generations while allowing newer generations", () => {
		const { dir } = directory(true);
		const first = entry("instance", 1);
		dir.insert(first);

		expect(() => dir.insert(entry("instance", 2))).toThrow(
			"Duplicate instance",
		);
		expect(() => dir.replace(entry("instance", 1))).toThrow(
			"Duplicate generation",
		);

		const observer = vi.fn();
		dir.observe(observer);
		const replacement = entry("instance", 2);
		dir.replace(replacement);

		expect(first.deactivate).toHaveBeenCalledOnce();
		expect(observer).toHaveBeenLastCalledWith(
			replacement.service,
			expect.anything(),
		);
		expect(dir.get("instance")).toBe(replacement);
	});

	it("removes only the matching entry and cancels its observation", () => {
		const { dir } = directory(true);
		const first = entry("instance", 1);
		dir.insert(first);
		const handler = vi.fn();
		dir.observe(handler);
		const stale = entry("instance", 1);

		dir.remove(stale);
		expect(dir.get("instance")).toBe(first);
		expect(first.deactivate).not.toHaveBeenCalled();

		dir.remove(first);
		expect(first.deactivate).toHaveBeenCalledOnce();
		expect(dir.get("instance")).toBeUndefined();
	});

	it("resets readiness and can become ready again", () => {
		const { dir } = directory(true);
		const target = entry("instance");
		dir.insert(target);
		const handler = vi.fn();
		dir.observe(handler);

		dir.reset();
		expect(target.deactivate).toHaveBeenCalledOnce();
		expect(dir.get("instance")).toBeUndefined();

		const next = entry("next");
		dir.insert(next);
		expect(handler).toHaveBeenCalledTimes(1);
		dir.ready();
		expect(handler).toHaveBeenCalledTimes(2);
		expect(handler.mock.calls[1]?.[0]).toBe(next.service);
	});

	it("reports synchronous and asynchronous observer failures", async () => {
		const { dir, onError } = directory(true);
		const target = entry("instance");
		dir.insert(target);

		const failure = new Error("async observer failed");
		dir.observe(async () => {
			throw failure;
		});
		await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure));

		const syncFailure = new Error("sync observer failed");
		dir.observe(() => {
			throw syncFailure;
		});
		expect(onError).toHaveBeenCalledWith(syncFailure);
	});

	it("does not report a late failure after observation is cancelled", async () => {
		const { dir, onError } = directory(true);
		dir.insert(entry("instance"));
		let reject: ((error: Error) => void) | undefined;
		const stop = dir.observe(
			() =>
				new Promise<void>((_resolve, rejectTask) => {
					reject = rejectTask;
				}),
		);

		stop();
		reject?.(new Error("late failure"));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onError).not.toHaveBeenCalled();
	});

	it("disposes observers and entries exactly once", () => {
		const { dir } = directory(true);
		const target = entry("instance");
		dir.insert(target);
		const handler = vi.fn();
		dir.observe(handler);

		dir.dispose();
		dir.dispose();

		expect(handler).toHaveBeenCalledTimes(1);
		expect(target.deactivate).toHaveBeenCalledOnce();
		expect(dir.observerCount).toBe(0);
		expect([...dir.values()]).toEqual([]);
		expect(() => dir.insert(entry("late"))).toThrow("Directory disposed");
		expect(() => dir.observe(() => {})).toThrow("Directory disposed");
		expect(() => dir.ready()).toThrow("Directory disposed");
	});
});
