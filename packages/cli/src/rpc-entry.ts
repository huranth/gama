#!/usr/bin/env node

// RPC ENTRY -------------------------------------------------------------------

import { APP_NAME } from "./config.ts";
import { configureHttpDispatcher } from "./core/http-dispatcher.ts";
import { main } from "./main.ts";
import { markCodingAgentEnv } from "./start/setup.ts";
import { errorMessage as toErrorMessage } from "./utils/errors.ts";
import { muteProcessWarnings } from "./utils/warnings.ts";

process.title = `${APP_NAME}-rpc`;
markCodingAgentEnv();
muteProcessWarnings();

configureHttpDispatcher();

void main(["--mode", "rpc", ...process.argv.slice(2)]).catch((error) => {
	const message = toErrorMessage(error);
	console.error(`Error: ${message}`);
	process.exitCode = 1;
});
