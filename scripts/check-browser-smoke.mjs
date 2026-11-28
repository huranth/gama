// CHECK BROWSER ---------------------------------------------------------------

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";

// CONSTANTS -------------------------------------------------------------------

const durableOutputPath = join(tmpdir(), "gama-durable-browser-smoke.js");

const agentTreeshakeOutputPath = join(
	tmpdir(),
	"gama-agent-treeshake-smoke.js",
);

const errorLogPath = join(tmpdir(), "gama-browser-smoke-errors.log");

const smokeEntryPath = "scripts/agent-treeshake-smoke-entry.ts";

const modelPackagePath = "packages/model/package.json";

const wireDir = "packages/model/src/wire";

// HELPERS ---------------------------------------------------------------------

function normalizePath(path) {
	return path.replaceAll("\\", "/");
}

// HELPERS ---------------------------------------------------------------------

function findInput(inputs, suffix) {
	return Object.keys(inputs).find((input) => {
		const normalized = normalizePath(input);
		return normalized === suffix || normalized.endsWith(`/${suffix}`);
	});
}

// node package
function includesNodePackage(inputs, packageName) {
	const marker = `node_modules/${packageName}/`;
	return Object.keys(inputs).some((input) =>
		normalizePath(input).includes(marker),
	);
}

// package root
function packageRoot(specifier) {
	if (specifier.startsWith(".") || specifier.startsWith("node:")) {
		return "";
	}
	const parts = specifier.split("/");
	return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

// import specifiers
function importSpecifiers(source) {
	const pattern = /\b(?:from|import)\s*(?:\(\s*)?["']([^"']+)["']/g;
	return [...source.matchAll(pattern)].map((match) => match[1]);
}

// DEPS ------------------------------------------------------------------------

function modelDependencyNames() {
	const manifest = JSON.parse(readFileSync(modelPackagePath, "utf8"));
	return new Set([
		...Object.keys(manifest.dependencies ?? {}),
		...Object.keys(manifest.optionalDependencies ?? {}),
	]);
}

// sdk packages
function wireSdkPackages(dependencies) {
	const packages = new Set();
	for (const file of readdirSync(wireDir)) {
		if (!file.endsWith(".ts") || file.endsWith(".d.ts")) {
			continue;
		}
		const source = readFileSync(join(wireDir, file), "utf8");
		for (const specifier of importSpecifiers(source)) {
			const root = packageRoot(specifier);
			if (dependencies.has(root)) {
				packages.add(root);
			}
		}
	}
	return packages;
}

// sdk packages
function entrySdkPackages(dependencies) {
	const packages = new Set();
	const source = readFileSync(smokeEntryPath, "utf8");
	for (const specifier of importSpecifiers(source)) {
		const match = /^@huranth\/gama-ai\/wire\/([\w.-]+)\.lazy$/.exec(
			specifier,
		);
		if (!match) {
			continue;
		}
		const wireSource = readFileSync(join(wireDir, `${match[1]}.ts`), "utf8");
		for (const imported of importSpecifiers(wireSource)) {
			const root = packageRoot(imported);
			if (dependencies.has(root)) {
				packages.add(root);
			}
		}
	}
	return packages;
}

// -----------------------------------------------------------------------------
// BUNDLE CHECKS
// -----------------------------------------------------------------------------

try {
	// durable --------------------------------------------------------------------

	const durableBuild = await build({
		entryPoints: ["scripts/durable-browser-smoke-entry.ts"],
		bundle: true,
		platform: "browser",
		format: "esm",
		logLevel: "silent",
		metafile: true,
		outfile: durableOutputPath,
		write: false,
	});
	const durableInputs = durableBuild.metafile.inputs;
	for (const expectedInput of [
		"packages/store/src/index.ts",
		"packages/store/src/system/index.ts",
		"packages/store/src/backends/jsonl/index.ts",
		"packages/store/src/backends/jsonl/storage.ts",
		"packages/store/src/backends/memory.ts",
		"packages/store/src/backends/sqlite/index.ts",
		"packages/store/src/backends/sqlite/storage.ts",
	]) {
		if (!findInput(durableInputs, expectedInput)) {
			throw new Error(
				`Durable browser bundle does not include ${expectedInput}`,
			);
		}
	}
	for (const forbiddenInput of [
		"packages/store/src/system/node.ts",
		"packages/store/src/backends/jsonl/node.ts",
		"packages/store/src/backends/sqlite/node.ts",
	]) {
		const nodeAdapter = findInput(durableInputs, forbiddenInput);
		if (nodeAdapter)
			throw new Error(
				`Durable browser bundle unexpectedly includes ${nodeAdapter}`,
			);
	}

	// agent ----------------------------------------------------------------------

	const agentTreeshakeBuild = await build({
		entryPoints: ["scripts/agent-treeshake-smoke-entry.ts"],
		bundle: true,
		platform: "browser",
		format: "esm",
		logLevel: "silent",
		metafile: true,
		outfile: agentTreeshakeOutputPath,
		write: false,
	});
	const inputs = agentTreeshakeBuild.metafile.inputs;
	for (const forbiddenInput of [
		"packages/model/src/compat.ts",
		"packages/model/src/catalog/all.ts",
	]) {
		const includedInput = findInput(inputs, forbiddenInput);
		if (includedInput) {
			throw new Error(
				`Agent bring-your-own-provider bundle unexpectedly includes ` +
					`${includedInput}`,
			);
		}
	}

	// catalog --------------------------------------------------------------------

	const contributingInputs = new Set(
		Object.values(agentTreeshakeBuild.metafile.outputs).flatMap((output) =>
			Object.entries(output.inputs)
				.filter(([, contribution]) => contribution.bytesInOutput > 0)
				.map(([input]) => input),
		),
	);
	const catalogInputs = Array.from(contributingInputs).filter((input) =>
		normalizePath(input).includes("packages/model/src/catalog/"),
	);
	if (catalogInputs.length !== 0) {
		const message =
			"Agent bring-your-own-provider bundle unexpectedly includes provider " +
				"" +
			"catalog files:";
		throw new Error(`${message} ${catalogInputs.join(", ")}`);
	}

	// sdk ------------------------------------------------------------------------

	const modelDependencies = modelDependencyNames();
	const sdkPackages = wireSdkPackages(modelDependencies);
	const requiredSdkPackages = entrySdkPackages(modelDependencies);
	if (requiredSdkPackages.size === 0) {
		throw new Error(
			`Agent smoke entry ${smokeEntryPath} does not import a provider wire ` +
				`SDK`,
		);
	}

	const excludedSdkPackages = [...sdkPackages].filter(
		(name) => !requiredSdkPackages.has(name),
	);
	const includedSdkPackages = excludedSdkPackages.filter((packageName) =>
		includesNodePackage(inputs, packageName),
	);
	if (includedSdkPackages.length !== 0) {
		const message =
			"Agent bring-your-own-provider bundle unexpectedly bundles vendor " +
				"SDKs:";
		throw new Error(`${message} ${includedSdkPackages.join(", ")}`);
	}
	for (const packageName of requiredSdkPackages) {
		if (!includesNodePackage(inputs, packageName)) {
			throw new Error(
				`Agent bring-your-own-provider bundle does not include the ` +
					`${packageName} SDK for its API`,
			);
		}
	}

	process.exit(0);
} catch (error) {
	// errors ---------------------------------------------------------------------

	let detailedErrors = "";
	if (
		error &&
		typeof error === "object" &&
		"errors" in error &&
		Array.isArray(error.errors)
	) {
		detailedErrors = error.errors
			.map((entry) => {
				const location = entry.location
					? `${entry.location.file}:${entry.location.line}:${entry.location.column}`
					: "";
				return [location, entry.text].filter(Boolean).join(" ");
			})
			.join("\n");
	}

	const baseError =
		error instanceof Error ? (error.stack ?? error.message) : String(error);
	writeFileSync(
		errorLogPath,
		[detailedErrors, baseError].filter(Boolean).join("\n\n"),
		"utf-8",
	);
	console.error(`Browser smoke check failed. See ${errorLogPath}`);
	process.exit(1);
}
