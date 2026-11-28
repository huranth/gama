#!/usr/bin/env node

// LOCAL RELEASE ---------------------------------------------------------------

import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
	installCodingAgentConsumer,
	packReleasePackages,
	smokeTestCodingAgentConsumer,
} from "./cli-consumer.mjs";
import { resolveBash, toBashPath } from "./bash.mjs";

// STATE -----------------------------------------------------------------------

const packages = [
	"bus",
	"trace",
	"script",
	"model",
	"store",
	"ui",
	"loop",
	"cli",
].map((name) => {
	const directory = `packages/${name}`;
	const manifest = JSON.parse(
		readFileSync(join(directory, "package.json"), "utf8"),
	);

	return { directory, name: manifest.name };
});

// CLI -------------------------------------------------------------------------

function printUsage() {
	console.log(`Usage: node scripts/local-release.mjs [options]

Builds and packs the publishable packages, then installs the tarballs into an
isolated directory outside the repository for local release testing.

Options:
  --out <dir>          Output directory (default: new dir under ${tmpdir()})
  --force              Remove --out first if it already exists
  --skip-check         Do not run npm run check before building
  --skip-test          Do not run ./scripts/run-tests.sh before building
  --skip-install       Only create tarballs; do not create isolated installs
  --skip-bun-install   Do not create the isolated Bun install
  --help               Show this help
`);
}

// SETUP -----------------------------------------------------------------------

function parseArgs() {
	const options = {
		force: false,
		outDir: undefined,
		skipBunInstall: false,
		skipCheck: false,
		skipInstall: false,
		skipTest: false,
	};
	const args = process.argv.slice(2);

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--help") {
			printUsage();
			process.exit(0);
		}
		if (arg === "--force") {
			options.force = true;
			continue;
		}
		if (arg === "--skip-check") {
			options.skipCheck = true;
			continue;
		}
		if (arg === "--skip-test") {
			options.skipTest = true;
			continue;
		}
		if (arg === "--skip-install") {
			options.skipInstall = true;
			continue;
		}
		if (arg === "--skip-bun-install") {
			options.skipBunInstall = true;
			continue;
		}
		if (arg === "--out") {
			const value = args[++i];
			if (!value) {
				throw new Error("--out requires a directory");
			}
			options.outDir = value;
			continue;
		}
		throw new Error(`Unknown option: ${arg}`);
	}

	return options;
}

// HELPERS ---------------------------------------------------------------------

function run(command, args, options = {}) {
	console.log(`$ ${[command, ...args].join(" ")}`);
	const result = spawnSync(command, args, {
		cwd: options.cwd,
		encoding: "utf8",
		shell: process.platform === "win32",
		stdio: options.capture ? ["inherit", "pipe", "inherit"] : "inherit",
	});

	if (result.status !== 0) {
		throw new Error(`Command failed: ${[command, ...args].join(" ")}`);
	}

	return result.stdout ?? "";
}

// package json
function readPackageJson(directory) {
	return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

// command exists
function commandExists(command) {
	return spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0;
}

// bash script
function runBashScript(script, args, options = {}) {
	if (process.platform === "win32") {
		run(
			resolveBash(),
			[toBashPath(script), ...args.map(toBashPath)],
			options,
		);
		return;
	}

	run(script, args, options);
}

// EXPORTS ---------------------------------------------------------------------

function isInsidePath(child, parent) {
	const relativePath = relative(parent, child);
	return (
		relativePath === "" ||
		(!relativePath.startsWith("..") && !isAbsolute(relativePath))
	);
}

// output directory
function prepareOutputDirectory(options, repoRoot) {
	if (!options.outDir) {
		return mkdtempSync(join(tmpdir(), "gama-local-release-"));
	}

	const outDir = resolve(options.outDir);

	if (isInsidePath(outDir, repoRoot) || isInsidePath(repoRoot, outDir)) {
		throw new Error(
			`Output directory must not contain the repository: ${outDir}`,
		);
	}

	if (existsSync(outDir)) {
		if (!options.force) {
			throw new Error(
				`Output directory already exists. Use --force to replace it: ` +
					`${outDir}`,
			);
		}
		const entries = readdirSync(outDir);
		if (entries.length > 0 && !entries.includes(".gama-binaries")) {
			throw new Error(
				`Refusing to delete an unrelated directory. Choose an empty ` +
					`directory or a previous GAMA bina` +
					`ry output: ${outDir}`,
			);
		}
		rmSync(outDir, { force: true, recursive: true });
	}

	mkdirSync(outDir, { recursive: true });
	return outDir;
}

// PLATFORM --------------------------------------------------------------------

function currentBinaryPlatform() {
	const arch = process.arch === "arm64" ? "arm64" : "x64";
	if (process.platform === "win32") return `windows-${arch}`;
	if (process.platform === "darwin") return `darwin-${arch}`;
	if (process.platform === "linux") return `linux-${arch}`;
	throw new Error(
		`Unsupported binary platform: ${process.platform} ${process.arch}`,
	);
}

// binary release
// RELEASE ---------------------------------------------------------------------

function buildBunBinaryRelease(targetDirectory, archiveDirectory) {
	if (!commandExists("bun")) {
		throw new Error("Bun is required for the local binary release build");
	}
	const platform = currentBinaryPlatform();
	const binaryBuildDirectory = join(archiveDirectory, "binary-build");
	runBashScript("./scripts/build-binaries.sh", [
		"--skip-install",
		"--skip-build",
		"--platform",
		platform,
		"--out",
		binaryBuildDirectory,
	]);
	rmSync(targetDirectory, { force: true, recursive: true });
	cpSync(join(binaryBuildDirectory, platform), targetDirectory, {
		recursive: true,
	});
	const extension = platform.startsWith("windows-") ? "zip" : "tar.gz";
	const archiveName = `gama-${platform}.${extension}`;
	cpSync(
		join(binaryBuildDirectory, archiveName),
		join(archiveDirectory, archiveName),
	);
	return platform;
}

// SHIMS -----------------------------------------------------------------------

function cmdShim(target) {
	return '@ECHO off\r\n"%~dp0node_modules\\.bin\\' + target + '" %*\r\n';
}

// ps shim
function psShim(target) {
	return '& "$PSScriptRoot/node_modules/.bin/' + target + '" @args\n';
}

// gama shim
function createGamaShim(installDirectory) {
	const binDirectory = join(installDirectory, "node_modules", ".bin");
	if (process.platform === "win32") {
		if (existsSync(join(binDirectory, "gama.cmd"))) {
			writeFileSync(join(installDirectory, "gama.cmd"), cmdShim("gama.cmd"));
			writeFileSync(join(installDirectory, "gama.ps1"), psShim("gama.ps1"));
			return;
		}
		writeFileSync(join(installDirectory, "gama.cmd"), cmdShim("gama.exe"));
		writeFileSync(join(installDirectory, "gama.ps1"), psShim("gama.exe"));
		return;
	}
	symlinkSync(
		join("node_modules", ".bin", "gama"),
		join(installDirectory, "gama"),
	);
}

export { isInsidePath, prepareOutputDirectory };

// -----------------------------------------------------------------------------
// RELEASE
// -----------------------------------------------------------------------------

if (process.env.GAMA_LOCAL_RELEASE_IMPORT_ONLY !== "1") {
	// setup ----------------------------------------------------------------------

	const options = parseArgs();

	const repoRoot = process.cwd();

	const rootPackageJson = readPackageJson(repoRoot);

	if (rootPackageJson.name !== "gama-monorepo") {
		throw new Error("Run this script from the repository root");
	}

	const outDir = prepareOutputDirectory(options, repoRoot);

	const tarballDirectory = join(outDir, "tarballs");

	const nodeInstallDirectory = join(outDir, "node");

	const bunInstallDirectory = join(outDir, "bun-install");

	const binaryDirectory = join(outDir, "bun");
	mkdirSync(tarballDirectory, { recursive: true });

	// build ----------------------------------------------------------------------

	if (!options.skipCheck) {
		run("npm", ["run", "check"], { cwd: repoRoot });
	}

	for (const pkg of packages) {
		run("npm", ["run", "clean"], { cwd: pkg.directory });
		run("npm", ["run", "build"], { cwd: pkg.directory });
	}

	if (!options.skipTest) {
		runBashScript("./scripts/run-tests.sh", [], { cwd: repoRoot });
	}

	// install --------------------------------------------------------------------

	const tarballs = packReleasePackages(packages, tarballDirectory);

	let binaryPlatform;
	if (!options.skipInstall) {
		binaryPlatform = buildBunBinaryRelease(binaryDirectory, outDir);

		installCodingAgentConsumer(nodeInstallDirectory, tarballs);
		smokeTestCodingAgentConsumer(nodeInstallDirectory);
		createGamaShim(nodeInstallDirectory);

		if (!options.skipBunInstall) {
			if (!commandExists("bun")) {
				const hint = "Bun is required for the isolated Bun install";
				throw new Error(`${hint} Use --skip-bun-install to skip it`);
			}
			installCodingAgentConsumer(bunInstallDirectory, tarballs, "bun");
			smokeTestCodingAgentConsumer(bunInstallDirectory, "bun");
			createGamaShim(bunInstallDirectory);
		}
	}

	// report ---------------------------------------------------------------------

	console.log("\nLocal release artifacts created:");
	console.log(`  ${outDir}`);
	console.log("\nTarballs:");
	for (const tarball of tarballs.values()) {
		console.log(`  ${tarball}`);
	}

	if (!options.skipInstall) {
		const binaryName = String(binaryPlatform).startsWith("windows-")
			? "gama.exe"
			: "gama";
		const extension = binaryName === "gama.exe" ? "zip" : "tar.gz";
		const archiveName = `gama-${binaryPlatform}.${extension}`;
		const cliName = process.platform === "win32" ? "gama.cmd" : "gama";

		console.log("\nLocal Bun binary release:");
		console.log(`  ${binaryDirectory}`);
		console.log(`  ${join(outDir, archiveName)}`);
		console.log(
			"\nRun the local Bun binary release from outside the repository:",
		);
		console.log(`  ${join(binaryDirectory, binaryName)} --help`);

		console.log("\nIsolated npm install:");
		console.log(`  ${nodeInstallDirectory}`);
		console.log(
			"\nRun the locally packed npm CLI from outside the repository:",
		);
		console.log(`  ${join(nodeInstallDirectory, cliName)} --help`);

		if (!options.skipBunInstall) {
			console.log("\nIsolated Bun package install:");
			console.log(`  ${bunInstallDirectory}`);
			console.log(
				"\nRun the locally packed Bun package CLI from outside the " +
					"repository:",
			);
			console.log(`  ${join(bunInstallDirectory, cliName)} --help`);
		}
	}
}
