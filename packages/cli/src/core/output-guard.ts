// OUTPUT GUARD ----------------------------------------------------------------

// TYPES -----------------------------------------------------------------------

type RawWrite = (
	chunk: string,
	callback?: (error?: Error | null) => void,
) => boolean;

// takeover state

interface StdoutTakeoverState {
	rawStdoutWrite: RawWrite;
	rawStderrWrite: RawWrite;
	originalStdoutWrite: typeof process.stdout.write;
}

// CONSTANTS -------------------------------------------------------------------

const RAW_STDOUT_RETRY_DELAY_MS = 10;

let stdoutTakeoverState: StdoutTakeoverState | undefined;

let rawStdoutWriteTail: Promise<void> = Promise.resolve();

// GUARD -----------------------------------------------------------------------

export function isStdoutTakenOver(): boolean {
	return stdoutTakeoverState !== undefined;
}

// raw stdout

export async function flushRawStdout(): Promise<void> {
	await waitForRawStdoutBackpressure();
	await writeRawStdoutChunk("");
}

// stdout backpressure

export async function waitForRawStdoutBackpressure(): Promise<void> {
	while (true) {
		const tail = rawStdoutWriteTail;
		await tail;

		if (tail === rawStdoutWriteTail) return;
	}
}

// RAW WRITES ------------------------------------------------------------------

export function writeRawStdout(text: string): void {
	if (text.length === 0) return;

	rawStdoutWriteTail = rawStdoutWriteTail.then(() =>
		writeRawStdoutChunk(text),
	);

	void rawStdoutWriteTail.catch(() => {
		// write failed
		process.exit(1);
	});
}

// HELPERS ---------------------------------------------------------------------

export function takeOverStdout(): void {
	if (stdoutTakeoverState) return;

	const rawStdoutWrite = process.stdout.write.bind(process.stdout) as RawWrite;
	const rawStderrWrite = process.stderr.write.bind(process.stderr) as RawWrite;
	const originalStdoutWrite = process.stdout.write;

	process.stdout.write = ((
		chunk: string | Uint8Array,
		encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
		callback?: (error?: Error | null) => void,
	): boolean => {
		if (typeof encodingOrCallback === "function") {
			return rawStderrWrite(String(chunk), encodingOrCallback);
		}

		return rawStderrWrite(String(chunk), callback);
	}) as typeof process.stdout.write;

	stdoutTakeoverState = {
		rawStdoutWrite,
		rawStderrWrite,
		originalStdoutWrite,
	};
}

// restore stdout

export function restoreStdout(): void {
	if (!stdoutTakeoverState) return;

	process.stdout.write = stdoutTakeoverState.originalStdoutWrite;
	stdoutTakeoverState = undefined;
}

// raw stdout

function getRawStdoutWrite(): RawWrite {
	if (stdoutTakeoverState) return stdoutTakeoverState.rawStdoutWrite;

	return process.stdout.write.bind(process.stdout) as RawWrite;
}

// write once

function writeOnce(text: string): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		try {
			getRawStdoutWrite()(text, (error) => {
				if (error) reject(error);
				else resolve();
			});
		} catch (error) {
			reject(error instanceof Error ? error : new Error(String(error)));
		}
	});
}

// GUARDS ----------------------------------------------------------------------

function isBackpressureError(code: unknown): boolean {
	return code === "ENOBUFS" || code === "EAGAIN" || code === "EWOULDBLOCK";
}

// stdout chunk

async function writeRawStdoutChunk(text: string): Promise<void> {
	while (true) {
		try {
			await writeOnce(text);
			return;
		} catch (error) {
			const writeError =
				error instanceof Error ? error : new Error(String(error));
			const code = (writeError as Error & { code?: unknown }).code;
			if (!isBackpressureError(code)) throw writeError;

			await new Promise<void>((resolve) =>
				setTimeout(resolve, RAW_STDOUT_RETRY_DELAY_MS),
			);
		}
	}
}
