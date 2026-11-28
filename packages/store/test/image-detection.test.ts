// IMAGE DETECTION -------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { detectSupportedImageMimeType } from "../src/ops/image.ts";

// png

function png(extra: Buffer = Buffer.alloc(0)): Buffer {
	const signature = Buffer.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	]);
	const ihdr = Buffer.alloc(25);
	ihdr.writeUInt32BE(13, 0);
	ihdr.write("IHDR", 4, "ascii");
	return Buffer.concat([signature, ihdr, extra]);
}

// chunk

function chunk(type: string, data = Buffer.alloc(0)): Buffer {
	const header = Buffer.alloc(8);
	header.writeUInt32BE(data.length, 0);
	header.write(type, 4, "ascii");
	return Buffer.concat([header, data, Buffer.alloc(4)]);
}

// bmp

function bmp(
	options: {
		dibSize?: number;
		planes?: number;
		bits?: number;
		declaredSize?: number;
		pixelOffset?: number;
	} = {},
): Buffer {
	const dibSize = options.dibSize ?? 40;
	const buffer = Buffer.alloc(64);
	buffer.write("BM", 0, "ascii");
	buffer.writeUInt32LE(options.declaredSize ?? 64, 2);
	buffer.writeUInt32LE(options.pixelOffset ?? 54, 10);
	buffer.writeUInt32LE(dibSize, 14);
	if (dibSize === 12) {
		buffer.writeUInt16LE(options.planes ?? 1, 22);
		buffer.writeUInt16LE(options.bits ?? 24, 24);
	} else {
		buffer.writeUInt16LE(options.planes ?? 1, 26);
		buffer.writeUInt16LE(options.bits ?? 24, 28);
	}
	return buffer;
}

describe("detectSupportedImageMimeType", () => {
	it("detects PNG and rejects animated PNG", () => {
		expect(detectSupportedImageMimeType(png())).toBe("image/png");
		expect(detectSupportedImageMimeType(png(chunk("acTL")))).toBeUndefined();
		expect(detectSupportedImageMimeType(png(chunk("IDAT")))).toBe(
			"image/png",
		);
	});

	it("rejects malformed or incomplete PNG data", () => {
		expect(
			detectSupportedImageMimeType(
				Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]),
			),
		).toBeUndefined();
		expect(
			detectSupportedImageMimeType(
				Buffer.concat([png().subarray(0, 8), Buffer.from("bad!")]),
			),
		).toBeUndefined();
	});

	it("detects JPEG but rejects JPEG 2000 codestreams", () => {
		expect(
			detectSupportedImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
		).toBe("image/jpeg");
		expect(
			detectSupportedImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xf7])),
		).toBeUndefined();
	});

	it("detects GIF87a and GIF89a", () => {
		expect(detectSupportedImageMimeType(Buffer.from("GIF87a", "ascii"))).toBe(
			"image/gif",
		);
		expect(detectSupportedImageMimeType(Buffer.from("GIF89a", "ascii"))).toBe(
			"image/gif",
		);
	});

	it("detects WebP containers", () => {
		const webp = Buffer.alloc(12);
		webp.write("RIFF", 0, "ascii");
		webp.write("WEBP", 8, "ascii");
		expect(detectSupportedImageMimeType(webp)).toBe("image/webp");
		expect(
			detectSupportedImageMimeType(Buffer.from("RIFF1234NOPE", "ascii")),
		).toBeUndefined();
	});

	it("accepts valid core and OS/2 BMP headers", () => {
		expect(detectSupportedImageMimeType(bmp())).toBe("image/bmp");
		expect(detectSupportedImageMimeType(bmp({ dibSize: 12 }))).toBe(
			"image/bmp",
		);
	});

	it("rejects malformed BMP metadata", () => {
		expect(
			detectSupportedImageMimeType(bmp({ declaredSize: 20 })),
		).toBeUndefined();
		expect(
			detectSupportedImageMimeType(bmp({ pixelOffset: 20 })),
		).toBeUndefined();
		expect(
			detectSupportedImageMimeType(bmp({ dibSize: 20 })),
		).toBeUndefined();
		expect(detectSupportedImageMimeType(bmp({ planes: 2 }))).toBeUndefined();
		expect(detectSupportedImageMimeType(bmp({ bits: 2 }))).toBeUndefined();
	});

	it("rejects unknown and short data", () => {
		expect(detectSupportedImageMimeType(Buffer.alloc(0))).toBeUndefined();
		expect(
			detectSupportedImageMimeType(Buffer.from("not an image")),
		).toBeUndefined();
	});
});
