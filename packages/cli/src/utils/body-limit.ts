// BODY LIMIT ------------------------------------------------------------------

// TYPES -----------------------------------------------------------------------

export type BodyReadResult =
	| { ok: true; bytes: Uint8Array }
	| { ok: false; reportedBytes?: number };

// read body

export async function readBodyWithin(
	response: Response,
	maxBytes: number,
): Promise<BodyReadResult> {
	const contentLength = response.headers.get("content-length");
	const declaredBytes =
		contentLength === null ? Number.NaN : Number(contentLength);
	if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
		// best effort
		await response.body?.cancel().catch(() => {});
		return { ok: false, reportedBytes: declaredBytes };
	}

	if (!response.body) {
		const buffer = new Uint8Array(await response.arrayBuffer());
		if (buffer.byteLength > maxBytes)
			return { ok: false, reportedBytes: buffer.byteLength };
		return { ok: true, bytes: buffer };
	}

	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			totalBytes += value.byteLength;
			if (totalBytes > maxBytes) {
				// best effort
				await reader.cancel().catch(() => {});
				return { ok: false };
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}

	return { ok: true, bytes: joinChunks(chunks, totalBytes) };
}

// join chunks

function joinChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
	const body = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body;
}
