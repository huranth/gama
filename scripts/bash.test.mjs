// BASH ------------------------------------------------------------------------

import assert from "node:assert/strict";
import { it } from "node:test";
import { resolveBash, toBashPath } from "./bash.mjs";

it("resolves a bash command", () => {
	const bash = resolveBash();

	assert.equal(typeof bash, "string");
	assert.ok(bash.length > 0);
});

it("converts Windows paths for Git Bash", () => {
	assert.equal(
		toBashPath("C:\\repo\\out"),
		process.platform === "win32" ? "C:/repo/out" : "C:\\repo\\out",
	);
});
