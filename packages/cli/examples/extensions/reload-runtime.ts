// RELOAD RUNTIME --------------------------------------------------------------

import type { ExtensionAPI } from "@huranth/gama-harness";
import { Type } from "typebox";

export default function (gama: ExtensionAPI) {
	gama.registerCommand("reload-runtime", {
		description:
			"Reload extensions, skills, prompts, themes, and context files",
		handler: async (_args, ctx) => {
			await ctx.reload();
			return;
		},
	});

	gama.registerTool({
		name: "reload_runtime",
		label: "Reload Runtime",
		description:
			"Reload extensions, skills, prompts, themes, and context files",
		parameters: Type.Object({}),
		async execute() {
			gama.sendUserMessage("/reload-runtime", { deliverAs: "followUp" });
			return {
				content: [
					{
						type: "text",
						text: "Queued /reload-runtime as a follow-up command.",
					},
				],
				details: {},
			};
		},
	});
}
