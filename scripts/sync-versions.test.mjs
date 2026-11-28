// SYNC VERSIONS ---------------------------------------------------------------

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// SETUP -----------------------------------------------------------------------

const syncVersionsScript = fileURLToPath(
	new URL("./sync-versions.js", import.meta.url),
);

// write manifest
async function writeManifest(root, relativeDirectory, manifest) {
	const directory = join(root, relativeDirectory);
	await mkdir(directory, { recursive: true });
	await writeFile(
		join(directory, "package.json"),
		`${JSON.stringify(manifest, null, "\t")}\n`,
	);
}

// read manifest
async function readManifest(root, relativeDirectory) {
	return JSON.parse(
		await readFile(join(root, relativeDirectory, "package.json"), "utf8"),
	);
}

// sync versions
function runSyncVersions(root) {
	return spawnSync(
		process.execPath,
		[syncVersionsScript, join(root, "packages")],
		{
			cwd: root,
			encoding: "utf8",
		},
	);
}

test(
	"synchronizes private dependencies without touching registry aliases, " +
		"generated manifests, or published lockstep",
	async () => {
		const root = await mkdtemp(join(tmpdir(), "gama-sync-versions-"));
		try {
			await writeManifest(root, "packages/model", {
				name: "@huranth/gama-ai",
				version: "2.0.0",
			});
			await writeManifest(root, "packages/cli", {
				name: "@huranth/gama-coding-agent",
				version: "2.0.0",
			});
			await writeManifest(root, "packages/store", {
				name: "@huranth/gama-durable",
				version: "2.0.0",
			});
			await writeManifest(root, "packages/bench", {
				name: "@huranth/gama-evals",
				version: "9.9.9",
				private: true,
				dependencies: {
					"@huranth/gama-coding-agent": "^1.0.0",
					"@huranth/gama-ai-legacy": "npm:@huranth/gama-ai@1.0.0",
				},
			});
			await writeManifest(root, "packages/cli/install-lock", {
				name: "generated-install-lock",
				version: "0.0.0",
				private: true,
				dependencies: {
					"@huranth/gama-coding-agent": "^1.0.0",
				},
			});

			const result = runSyncVersions(root);
			assert.equal(result.status, 0, result.stderr);

			const evalsManifest = await readManifest(root, "packages/bench");
			assert.equal(
				evalsManifest.dependencies["@huranth/gama-coding-agent"],
				"^2.0.0",
			);
			assert.equal(
				evalsManifest.dependencies["@huranth/gama-ai-legacy"],
				"npm:@huranth/gama-ai@1.0.0",
			);
			const generatedManifest = await readManifest(
				root,
				"packages/cli/install-lock",
			);
			assert.equal(
				generatedManifest.dependencies["@huranth/gama-coding-agent"],
				"^1.0.0",
			);

			await writeManifest(root, "packages/model", {
				name: "@huranth/gama-ai",
				version: "3.0.0",
			});
			const lockstepFailure = runSyncVersions(root);
			assert.equal(lockstepFailure.status, 1, lockstepFailure.stderr);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);
