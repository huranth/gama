// BLOCK IMAGES ----------------------------------------------------------------

import { mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsStore } from "../src/core/settings.ts";
import { createReadTool } from "../src/core/tools/read.ts";
import { processFileArguments } from "../src/start/files.ts";
import { createTinyBmp1x1Red24bpp } from "./bmp-fixture.ts";

// CONSTANTS -------------------------------------------------------------------

const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

describe("blockImages setting", () => {
	describe("SettingsStore", () => {
		it("default blockImages to false", () => {
			const manager = SettingsStore.inMemory({});
			expect(manager.getBlockImages()).toBe(false);
		});

		it("return true when blockImages is set to true", () => {
			const manager = SettingsStore.inMemory({
				images: { blockImages: true },
			});
			expect(manager.getBlockImages()).toBe(true);
		});

		it("persist blockImages setting via setBlockImages", () => {
			const manager = SettingsStore.inMemory({});
			expect(manager.getBlockImages()).toBe(false);

			manager.setBlockImages(true);
			expect(manager.getBlockImages()).toBe(true);

			manager.setBlockImages(false);
			expect(manager.getBlockImages()).toBe(false);
		});

		it("handle blockImages alongside autoResize", () => {
			const manager = SettingsStore.inMemory({
				images: { autoResize: true, blockImages: true },
			});
			expect(manager.getImageAutoResize()).toBe(true);
			expect(manager.getBlockImages()).toBe(true);
		});
	});

	describe("Read tool", () => {
		let testDir: string;

		beforeEach(() => {
			testDir = join(tmpdir(), `block-images-test-${Date.now()}`);
			mkdirSync(testDir, { recursive: true });
		});

		afterEach(() => {
			rmSync(testDir, { recursive: true, force: true });
		});

		it(
			"always read images (filtering " + "happens at convertToLlm layer)",
			async () => {
				const imagePath = join(testDir, "test.png");
				writeFileSync(imagePath, Buffer.from(TINY_PNG_BASE64, "base64"));

				const tool = createReadTool(testDir);
				const result = await tool.execute("test-1", { path: imagePath });

				expect(result.content.length).toBeGreaterThanOrEqual(1);
				const hasImage = result.content.some((c) => c.type === "image");
				expect(hasImage).toBe(true);
			},
		);

		it("read text files normally", async () => {
			const textPath = join(testDir, "test.txt");
			writeFileSync(textPath, "Hello, world!");

			const tool = createReadTool(testDir);
			const result = await tool.execute("test-2", { path: textPath });

			expect(result.content).toHaveLength(1);
			expect(result.content[0].type).toBe("text");
			const textContent = result.content[0] as {
				type: "text";
				text: string;
			};
			expect(textContent.text).toContain("Hello, world!");
		});
	});

	describe("processFileArguments", () => {
		let testDir: string;

		beforeEach(() => {
			testDir = join(tmpdir(), `block-images-process-test-${Date.now()}`);
			mkdirSync(testDir, { recursive: true });
		});

		afterEach(() => {
			rmSync(testDir, { recursive: true, force: true });
		});

		it(
			"alwaysways process images (filtering happens at " +
				"convertToLlm layer)",
			async () => {
				const imagePath = join(testDir, "test.png");
				writeFileSync(imagePath, Buffer.from(TINY_PNG_BASE64, "base64"));

				const result = await processFileArguments([imagePath]);

				expect(result.images).toHaveLength(1);
				expect(result.images[0].type).toBe("image");
			},
		);

		it("process BMP images from disk as PNG attachments", async () => {
			const imagePath = join(testDir, "test.bmp");
			writeFileSync(imagePath, createTinyBmp1x1Red24bpp());

			const result = await processFileArguments([imagePath]);

			expect(result.images).toHaveLength(1);
			expect(result.images[0].type).toBe("image");
			expect(result.images[0].mimeType).toBe("image/png");
			expect(result.text).toContain(
				"[Image converted from image/bmp to image/png.]",
			);
		});

		it("process text files normally", async () => {
			const textPath = join(testDir, "test.txt");
			writeFileSync(textPath, "Hello, world!");

			const result = await processFileArguments([textPath]);

			expect(result.images).toHaveLength(0);
			expect(result.text).toContain("Hello, world!");
		});
	});
});
