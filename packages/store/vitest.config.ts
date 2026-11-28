// VITEST CONFIG ---------------------------------------------------------------

import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const durableSrcIndex = fileURLToPath(
	new URL("./src/index.ts", import.meta.url),
);
const durableSrcTesting = fileURLToPath(
	new URL("./src/testing/index.ts", import.meta.url),
);
const busSrcIndex = fileURLToPath(
	new URL("../bus/src/index.ts", import.meta.url),
);

export default defineConfig({
	test: {
		environment: "node",
	},
	resolve: {
		conditions: ["source"],
		alias: [
			{
				find: /^@huranth\/gama-durable$/,
				replacement: durableSrcIndex,
			},
			{
				find: /^@huranth\/gama-durable\/testing$/,
				replacement: durableSrcTesting,
			},
			{
				find: /^@huranth\/gama-bus$/,
				replacement: busSrcIndex,
			},
		],
	},
	ssr: { resolve: { conditions: ["source"] } },
});
