// ABORT -----------------------------------------------------------------------

const ABORTED_MESSAGE = "Request was aborted";

export { ABORTED_MESSAGE };

export function operationSignal(signal?: AbortSignal): AbortSignal {
	return signal ?? new AbortController().signal;
}

// abort signal

export function raceWithAbortSignal<T>(
	operation: Promise<T>,
	signal: AbortSignal | undefined,
): Promise<T> {
	if (!signal) return operation;

	if (signal.aborted) {
		// result unused
		void operation.catch(() => undefined);

		return Promise.reject(abortReason(signal));
	}

	return new Promise<T>((resolve, reject) => {
		let settled = false;

		const cleanup = () => signal.removeEventListener("abort", onAbort);

		const onAbort = () => {
			if (settled) return;

			settled = true;

			cleanup();
			reject(abortReason(signal));
		};

		signal.addEventListener("abort", onAbort, { once: true });

		void operation.then(
			(value) => {
				if (settled) return;

				settled = true;

				cleanup();
				resolve(value);
			},
			(error: unknown) => {
				if (settled) return;

				settled = true;

				cleanup();
				reject(error);
			},
		);

		if (signal.aborted) onAbort();
	});
}

// abort reason

function abortReason(signal: AbortSignal): unknown {
	if (signal.reason !== undefined) return signal.reason;

	const error = new Error("Operation aborted");
	error.name = "AbortError";

	return error;
}
