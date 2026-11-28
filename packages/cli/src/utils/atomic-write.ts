// ATOMIC WRITE ----------------------------------------------------------------

import { randomUUID } from "node:crypto";
import {
	chmodSync,
	closeSync,
	fsyncSync,
	openSync,
	realpathSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { PRIVATE_FILE_MODE } from "./mode.ts";

// HELPERS ---------------------------------------------------------------------

const permissionMask = 0o777;

const privateMode = PRIVATE_FILE_MODE;

// target

function resolveWriteTarget(path: string): { target: string; mode?: number } {
	try {
		const target = realpathSync(path);
		return { target, mode: statSync(target).mode & permissionMask };
	} catch {
		return { target: path };
	}
}

// fsync parent

function fsyncParent(path: string): void {
	if (process.platform === "win32") return;

	let fd: number | undefined;
	try {
		fd = openSync(dirname(path), "r");
		fsyncSync(fd);
	} catch {
		// best effort
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

// atomic sync

export function writeFileAtomicSync(
	path: string,
	data: string,
	mode?: number,
): void {
	const { target, mode: existingMode } = resolveWriteTarget(path);
	const fileMode = mode ?? existingMode;
	const isWindows = process.platform === "win32";
	const suffix = `${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}`;
	const tempPath = join(dirname(target), `.${basename(target)}.${suffix}.tmp`);

	try {
		const fd = openSync(tempPath, "wx", fileMode);
		try {
			writeFileSync(fd, data, { encoding: "utf-8" });
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}

		if (fileMode !== undefined && !isWindows) chmodSync(tempPath, fileMode);

		renameSync(tempPath, target);
		if (fileMode !== undefined && isWindows) chmodSync(target, fileMode);
		fsyncParent(target);
	} catch (error) {
		if (isWindows) {
			try {
				chmodSync(tempPath, privateMode);
			} catch {
				// cleanup
			}
		}

		try {
			unlinkSync(tempPath);
		} catch {
			// cleanup
		}

		throw error;
	}
}
