// START SETUP -----------------------------------------------------------------

import { APP_NAME, BRAND } from "../config.ts";
import { configureHttpDispatcher } from "../core/http-dispatcher.ts";

// agent env

export function markCodingAgentEnv(): void {
	process.env[BRAND.env.codingAgent] = "true";
	process.env.AI_AGENT = APP_NAME;
}

// setup cli

export function setupCli(): void {
	process.title = APP_NAME;
	markCodingAgentEnv();

	configureHttpDispatcher();
}
