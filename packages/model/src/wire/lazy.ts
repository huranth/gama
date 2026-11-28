// LAZY ------------------------------------------------------------------------

import type {
	Api,
	AssistantMessage,
	AssistantMessageEvent,
	Model,
	ProviderStreams,
} from "../types.ts";
import { createEmptyAssistantMessage } from "../types.ts";
import { thrownMessage } from "../utils/diagnostics.ts";
import { ReplyStream } from "../utils/event-stream.ts";

// TYPES -----------------------------------------------------------------------

export interface LazyApiCapabilities {
	fetchDeferred?: boolean;
	cancelDeferred?: boolean;
}

// GUARDS ----------------------------------------------------------------------

function hasResult(
	source: AsyncIterable<AssistantMessageEvent>,
): source is AsyncIterable<AssistantMessageEvent> & {
	result(): Promise<AssistantMessage>;
} {
	return typeof (source as { result?: unknown }).result === "function";
}

// forward stream

async function forwardStream(
	target: ReplyStream,
	source: AsyncIterable<AssistantMessageEvent>,
): Promise<void> {
	for await (const event of source) {
		target.push(event);
	}

	const result = hasResult(source) ? await source.result() : undefined;

	target.end(result);
}

// API -------------------------------------------------------------------------

function createSetupErrorMessage(
	model: Model<Api>,
	error: unknown,
): AssistantMessage {
	return {
		...createEmptyAssistantMessage(model),
		stopReason: "error",
		errorMessage: thrownMessage(error),
	};
}

// PARTS -----------------------------------------------------------------------

export function lazyStream(
	model: Model<Api>,
	setup: () => Promise<AsyncIterable<AssistantMessageEvent>>,
): ReplyStream {
	const outer = new ReplyStream();

	setup()
		.then((inner) => forwardStream(outer, inner))
		.catch((error) => {
			const message = createSetupErrorMessage(model, error);
			outer.push({ type: "error", reason: "error", error: message });
			outer.end(message);
		});

	return outer;
}

// HELPERS ---------------------------------------------------------------------

export function lazyApi(
	load: () => Promise<ProviderStreams>,
	capabilities?: LazyApiCapabilities,
): ProviderStreams {
	const api: ProviderStreams = {
		stream: (model, context, options) =>
			lazyStream(model, async () =>
				(await load()).stream(model, context, options),
			),
		streamSimple: (model, context, options) =>
			lazyStream(model, async () =>
				(await load()).streamSimple(model, context, options),
			),
	};

	if (capabilities?.fetchDeferred) {
		api.fetchDeferred = (model, handle, options) =>
			lazyStream(model, async () => {
				const implementation = await load();
				if (!implementation.fetchDeferred) {
					throw new Error("Deferred unsupported");
				}

				return implementation.fetchDeferred(model, handle, options);
			});
	}

	if (capabilities?.cancelDeferred) {
		api.cancelDeferred = async (model, handle, options) => {
			const implementation = await load();
			if (!implementation.cancelDeferred) {
				throw new Error("Cancel unsupported");
			}

			await implementation.cancelDeferred(model, handle, options);
		};
	}

	return api;
}
