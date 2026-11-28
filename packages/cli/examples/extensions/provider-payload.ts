// PROVIDER PAYLOAD ------------------------------------------------------------

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, type ExtensionAPI } from "@huranth/gama-harness";

export default function (gama: ExtensionAPI) {
	const appendPayload = (ctx: { cwd: string }, text: string): void => {
		const logFile = join(ctx.cwd, CONFIG_DIR_NAME, "provider-payload.log");
		mkdirSync(dirname(logFile), { recursive: true });
		appendFileSync(logFile, `${text}\n\n`, "utf8");
	};

	gama.on("before_provider_request", (event, ctx) => {
		appendPayload(ctx, JSON.stringify(event.payload, null, 2));
	});

	gama.on("after_provider_response", (event, ctx) => {
		appendPayload(ctx, `[${event.status}] ${JSON.stringify(event.headers)}`);
	});
}
