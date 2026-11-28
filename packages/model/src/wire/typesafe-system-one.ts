// TYPESAFE SYSTEM -------------------------------------------------------------

import type { ClassifierFunction, ClassifierOptions } from "../types.ts";
import {
	classifySystemOne,
	isRecord,
	type SystemOneTransport,
} from "./system-one-shared.ts";

const transport: SystemOneTransport = {
	api: "typesafe-system-one",
	label: "System One API",
	url: (model) =>
		new URL("systemone", `${model.baseUrl.replace(/\/+$/u, "")}/`),
	payload: (model, request) => ({ model: model.id, ...request }),
	output: (body) => {
		if (!isRecord(body)) throw new Error("Unexpected response");
		return body;
	},
};

// classify

export const classify: ClassifierFunction<ClassifierOptions> = (
	model,
	context,
	options,
) => classifySystemOne(transport, model, context, options);
