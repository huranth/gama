// PROTECTED PATHS -------------------------------------------------------------

import type { ExtensionAPI } from "@huranth/gama-harness";

export default function (gama: ExtensionAPI) {
	const protectedPaths = [".env", ".git/", "node_modules/"];

	gama.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "write" && event.toolName !== "edit") {
			return undefined;
		}

		const path = event.input.path as string;
		const normalized = path.replaceAll("\\", "/").toLowerCase();
		const isProtected = protectedPaths.some((p) => normalized.includes(p));

		if (isProtected) {
			if (ctx.hasUI) {
				ctx.ui.notify(
					`Blocked write to protected path: ${path}`,
					"warning",
				);
			}
			return { block: true, reason: `Path "${path}" is protected` };
		}

		return undefined;
	});
}
