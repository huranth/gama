#!/usr/bin/env node

// CLI -------------------------------------------------------------------------

import { main } from "./main.ts";
import { setupCli } from "./start/setup.ts";
import { runUpdateCommand, UPDATE_USAGE } from "./start/update.ts";
import { errorMessage as toErrorMessage } from "./utils/errors.ts";

setupCli();

// run update

function runUpdate(args: string[]): Promise<number> {
	let wantsHelp = false;
	let checkOnly = false;
	let unknownArg: string | undefined;

	for (const arg of args) {
		if (arg === "--help" || arg === "-h") {
			wantsHelp = true;
		} else if (arg === "--check") {
			checkOnly = true;
		} else {
			unknownArg ??= arg;
		}
	}

	if (wantsHelp) {
		console.log(UPDATE_USAGE);
		return Promise.resolve(0);
	}

	if (unknownArg !== undefined) {
		console.error(`Unknown update option: ${unknownArg}\n`);
		console.error(UPDATE_USAGE);
		return Promise.resolve(1);
	}

	return runUpdateCommand({ checkOnly });
}

// run

async function run(argv: string[]): Promise<void> {
	if (argv[0] === "update") {
		process.exitCode = await runUpdate(argv.slice(1));
		return;
	}

	await main(argv);
}

void run(process.argv.slice(2)).catch((error) => {
	const message = toErrorMessage(error);
	console.error(`Error: ${message}`);
	process.exitCode = 1;
});
