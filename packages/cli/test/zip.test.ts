// ZIP -------------------------------------------------------------------------

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { writeZipArchive } from "../src/utils/zip.ts";

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

// archive path

function archivePath(): string {
	const root = mkdtempSync(join(tmpdir(), "gama-zip-"));
	tempDirs.push(root);
	return join(root, "archive.zip");
}

// constants

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;

describe("writeZipArchive", () => {
	it("writes an empty archive with a valid end record", async () => {
		const path = archivePath();
		await writeZipArchive(path, []);
		const archive = readFileSync(path);

		expect(archive.readUInt32LE(0)).toBe(END_SIGNATURE);
		expect(archive.readUInt16LE(10)).toBe(0);
		expect(archive.readUInt16LE(8)).toBe(0);
	});

	it("writes a compressed local entry with an UTF-8 name", async () => {
		const path = archivePath();
		const content = Buffer.from("hello zip");
		await writeZipArchive(path, [{ name: "nested/é.txt", data: content }]);
		const archive = readFileSync(path);

		expect(archive.readUInt32LE(0)).toBe(LOCAL_SIGNATURE);
		expect(archive.readUInt16LE(6)).toBe(0x0800);
		expect(archive.readUInt16LE(8)).toBe(8);
		const nameLength = archive.readUInt16LE(26);
		const compressedSize = archive.readUInt32LE(18);
		const name = archive.subarray(30, 30 + nameLength).toString();
		const compressed = archive.subarray(
			30 + nameLength,
			30 + nameLength + compressedSize,
		);

		expect(name).toBe("nested/é.txt");
		expect(inflateRawSync(compressed).toString()).toBe("hello zip");
	});

	it("writes central-directory entries and counts them", async () => {
		const path = archivePath();
		await writeZipArchive(path, [
			{ name: "one.txt", data: "one" },
			{ name: "two.txt", data: new Uint8Array([1, 2, 3]) },
		]);
		const archive = readFileSync(path);
		const endOffset = archive.length - 22;
		const entryCount = archive.readUInt16LE(endOffset + 10);
		const directoryOffset = archive.readUInt32LE(endOffset + 16);

		expect(archive.readUInt32LE(endOffset)).toBe(END_SIGNATURE);
		expect(entryCount).toBe(2);
		expect(archive.readUInt32LE(directoryOffset)).toBe(CENTRAL_SIGNATURE);
		const firstNameLength = archive.readUInt16LE(directoryOffset + 28);
		expect(
			archive
				.subarray(
					directoryOffset + 46,
					directoryOffset + 46 + firstNameLength,
				)
				.toString(),
		).toBe("one.txt");
	});
});
