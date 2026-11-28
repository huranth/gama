// CLIPBOARD IMAGE -------------------------------------------------------------

import { describe, expect, test, vi } from "vitest";
import { readClipboardImage } from "../src/utils/clipboard-image.ts";
import { createTinyBmp1x1Red24bpp } from "./bmp-fixture.ts";

vi.mock("../src/utils/clipboard-command.ts", () => ({
	runClipboardCommand: vi.fn(async (command: string, args: string[]) => {
		if (command === "wl-paste" && args.includes("--list-types"))
			return Buffer.from("image/bmp\n");
		if (command === "wl-paste" && args.includes("image/bmp"))
			return Buffer.from(createTinyBmp1x1Red24bpp());
		return undefined;
	}),
}));

vi.mock("@huranth/gama-tui", () => ({
	getNativeClipboard: () => ({
		getImage: async () => createTinyBmp1x1Red24bpp(),
	}),
}));

describe("readClipboardImage BMP conversion", () => {
	test.each(["linux", "win32"] as const)(
		"%s: converts command/native BMP to PNG",
		async (platform) => {
			const image = await readClipboardImage({
				env: { WAYLAND_DISPLAY: "wayland-0" },
				platform,
			});

			expect(image).not.toBeNull();
			expect(image!.mimeType).toBe("image/png");
			expect(Array.from(image!.bytes.slice(0, 4))).toEqual([
				0x89, 0x50, 0x4e, 0x47,
			]);
		},
	);
});
