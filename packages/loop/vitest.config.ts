// VITEST CONFIG ---------------------------------------------------------------

import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const telemetrySrcIndex = fileURLToPath(
	new URL("../trace/src/index.ts", import.meta.url),
);
const aiSrcIndex = fileURLToPath(
	new URL("../model/src/index.ts", import.meta.url),
);
const aiSrcCompat = fileURLToPath(
	new URL("../model/src/compat.ts", import.meta.url),
);
const agentSrcIndex = fileURLToPath(
	new URL("./src/index.ts", import.meta.url),
);

export default defineConfig({
	test: {
		globals: true,
		environment: "node",
		testTimeout: 30000,
		reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
		silent: "passed-only",
	},
	resolve: {
		conditions: ["source"],
		alias: [
			{ find: /^@huranth\/gama-telemetry$/, replacement: telemetrySrcIndex },
			{ find: /^@huranth\/gama-agent-core$/, replacement: agentSrcIndex },
			{ find: /^@huranth\/gama-ai$/, replacement: aiSrcIndex },
			{ find: /^@huranth\/gama-ai\/compat$/, replacement: aiSrcCompat },
		],
	},
	ssr: { resolve: { conditions: ["source"] } },
});
