// CLOUDFLARE WORKERS ----------------------------------------------------------

import type { ClassifierFunction, ClassifierOptions } from "../types.ts";
import {
	classifySystemOne,
	isRecord,
	type SystemOneTransport,
} from "./system-one-shared.ts";

const LABEL = "Cloudflare Workers AI";

const REQUEST_FAILED = `${LABEL} request failed`;

// classify

export const classify: ClassifierFunction<ClassifierOptions> = (
	model,
	context,
	options,
) => classifySystemOne(transport, model, context, options);

// error message

function errorMessage(errors: unknown): string {
	if (!Array.isArray(errors)) return REQUEST_FAILED;

	const messages = errors
		.filter(isRecord)
		.map((error) => error.message)
		.filter((message): message is string => typeof message === "string");

	if (messages.length === 0) return REQUEST_FAILED;

	return `${LABEL} error: ${messages.join("; ")}`;
}

// read result

function readResult(body: unknown): Record<string, unknown> {
	if (!isRecord(body)) throw new Error(`Unexpected response: ${LABEL}`);
	if (body.success === false) throw new Error(errorMessage(body.errors));

	const result = body.result;
	if (!isRecord(result)) throw new Error(`Unexpected response: ${LABEL}`);

	if ("answers" in result) return result;

	if (result.state !== "Completed") {
		throw new Error(`Run incomplete: ${String(result.state)}`);
	}

	if (!isRecord(result.result))
		throw new Error(`Unexpected response: ${LABEL}`);

	return result.result;
}

const transport: SystemOneTransport = {
	api: "cloudflare-workers-ai-system-one",
	label: LABEL,
	url: (model) => new URL("run", `${model.baseUrl.replace(/\/+$/u, "")}/`),
	payload: (model, request) => ({ model: model.id, input: request }),
	output: readResult,
};
