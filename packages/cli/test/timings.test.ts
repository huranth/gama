// TIMINGS ---------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { printTimings, resetTimings, time } from "../src/core/timings.ts";

const TIMING_ENV = "GAMA_TIMING";

beforeEach(() => {
	process.env[TIMING_ENV] = "1";
	resetTimings("main");
	resetTimings("extensions");
});

afterEach(() => {
	delete process.env[TIMING_ENV];
	vi.restoreAllMocks();
});

describe("timings", () => {
	it("records and prints elapsed time for the main namespace", () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const now = vi.spyOn(Date, "now");
		now.mockReturnValueOnce(1_000).mockReturnValueOnce(1_012);

		resetTimings();
		time("load");
		printTimings();

		expect(error).toHaveBeenCalledWith("\n--- Startup Timings: main ---");
		expect(error).toHaveBeenCalledWith("  load: 12ms");
		expect(error).toHaveBeenCalledWith("  TOTAL: 12ms");
	});

	it("tracks namespaces independently", () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const now = vi.spyOn(Date, "now").mockReturnValue(1_000);

		resetTimings("main");
		resetTimings("extensions");
		now.mockReturnValueOnce(1_005).mockReturnValueOnce(1_017);
		time("main-step");
		time("extension-step", "extensions");
		printTimings();

		expect(error).toHaveBeenCalledWith("\n--- Startup Timings: main ---");
		expect(error).toHaveBeenCalledWith("  main-step: 5ms");
		expect(error).toHaveBeenCalledWith(
			"\n--- Startup Timings: extensions ---",
		);
		expect(error).toHaveBeenCalledWith("  extension-step: 17ms");
	});

	it("omits empty timing groups", () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});

		resetTimings("main");
		resetTimings("extensions");
		printTimings();

		expect(error).not.toHaveBeenCalled();
	});

	it("does nothing when timing is disabled", () => {
		delete process.env[TIMING_ENV];
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const now = vi.spyOn(Date, "now");

		resetTimings();
		time("ignored");
		printTimings();

		expect(now).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
	});
});
