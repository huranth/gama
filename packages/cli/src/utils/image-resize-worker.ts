// IMAGE RESIZE ----------------------------------------------------------------

import { parentPort } from "node:worker_threads";
import { errorMessage as toErrorMessage } from "./errors.ts";
import {
	type ResizeImageWorkerRequest,
	type ResizeImageWorkerResponse,
	resizeImageInProcess,
} from "./image-resize-core.ts";

// worker request

function isResizeImageWorkerRequest(
	value: unknown,
): value is ResizeImageWorkerRequest {
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return (
		record.inputBytes instanceof Uint8Array &&
		typeof record.mimeType === "string"
	);
}

const port = parentPort;
if (!port) {
	throw new Error("Worker missing port");
}

port.once("message", (message: unknown) => {
	void (async () => {
		try {
			if (!isResizeImageWorkerRequest(message)) {
				throw new Error("Invalid worker request");
			}

			const result = await resizeImageInProcess(
				message.inputBytes,
				message.mimeType,
				message.options,
			);
			const response: ResizeImageWorkerResponse = { result };

			port.postMessage(response);
		} catch (error) {
			const response: ResizeImageWorkerResponse = {
				error: toErrorMessage(error),
			};
			port.postMessage(response);
		}
	})();
});
