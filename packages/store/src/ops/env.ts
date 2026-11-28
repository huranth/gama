// ENV -------------------------------------------------------------------------

import type { ToolExecutionApi } from "../engine/types.ts";
import type { ExecutionEnv } from "../system/index.ts";

// require env

export function requireEnv(api: ToolExecutionApi): ExecutionEnv {
	if (api.env === undefined) throw new Error("Missing environment");
	return api.env;
}
