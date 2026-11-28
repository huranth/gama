// TRUNCATE FALLBACK -----------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";

// reset
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

describe("manual UTF-8 byte length", () => {
	it("counts ASCII, multibyte, surrogate pairs, and lone surrogates", async () => {
		vi.resetModules();
		vi.stubGlobal("Buffer", undefined);
		const { truncateHead, utf8ByteLength } = await import(
			"../src/truncate.ts"
		);

		const values = {
			ascii: utf8ByteLength("abc"),
			twoByte: utf8ByteLength("é"),
			threeByte: utf8ByteLength("€"),
			emoji: utf8ByteLength("😀"),
			loneHigh: utf8ByteLength("\uD800"),
			highThenAscii: utf8ByteLength("\uD800x"),
			mixed: utf8ByteLength("aé€😀"),
			truncated: truncateHead("é\né", { maxLines: 1, maxBytes: 100 }),
		};
		vi.unstubAllGlobals();

		expect(values).toMatchObject({
			ascii: 3,
			twoByte: 2,
			threeByte: 3,
			emoji: 4,
			loneHigh: 3,
			highThenAscii: 4,
			mixed: 10,
			truncated: { content: "é", outputBytes: 2, totalBytes: 5 },
		});
	});
});
