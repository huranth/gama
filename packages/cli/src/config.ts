// CONFIG ----------------------------------------------------------------------

import {
	accessSync,
	constants,
	existsSync,
	readFileSync,
	realpathSync,
} from "fs";
import { createRequire } from "module";
import { homedir } from "os";
import { basename, dirname, join, resolve, sep, win32 } from "path";
import { fileURLToPath } from "url";
import { createBrand, resolveBrandUrl } from "./core/brand.ts";
import { exitCodeLabel } from "./core/exit-code.ts";
import { spawnProcessSync } from "./utils/child-process.ts";
import { normalizePath } from "./utils/paths.ts";
import { stripBom } from "./utils/text.ts";

// TYPES AND CONSTANTS ---------------------------------------------------------

export type InstallMethod =
	| "bun-binary"
	| "npm"
	| "pnpm"
	| "yarn"
	| "bun"
	| "unknown";

// command step

interface SelfUpdateCommandStep {
	command: string;
	args: string[];
	display: string;
}

// update command

export interface SelfUpdateCommand extends SelfUpdateCommandStep {
	steps?: SelfUpdateCommandStep[];
}

// package target

export type SelfUpdatePackageTarget =
	| string
	| { packageName: string; installSpec?: string };

// package json

interface PackageJson {
	name?: string;
	version?: string;
	gamaConfig?: {
		localVersion?: string;
		name?: string;
		title?: string;
		configDir?: string;
		sessionExtension?: string;
		manifestKey?: string;
		brand?: {
			site?: string;
			repo?: string;
			updateCheck?: string;
			docs?: string;
			releases?: string;
			shareViewer?: string;
			installPing?: string;
		};
	};
}

// CONSTANTS -------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);

const __dirname = dirname(__filename);

export const isBunBinary =
	import.meta.url.includes("$bunfs") ||
	import.meta.url.includes("~BUN") ||
	import.meta.url.includes("%7EBUN");

const isBunRuntime = !!process.versions.bun;

const INSTALL_SIGNATURES: ReadonlyArray<{
	marker: string;
	method: InstallMethod;
}> = [
	{ marker: "/pnpm/", method: "pnpm" },
	{ marker: "/.pnpm/", method: "pnpm" },
	{ marker: "/yarn/", method: "yarn" },
	{ marker: "/.yarn/", method: "yarn" },
];

// SETUP -----------------------------------------------------------------------

declare const GAMA_BUNDLED_NODE: boolean;

export const isBundledNode =
	typeof GAMA_BUNDLED_NODE !== "undefined" && GAMA_BUNDLED_NODE;

// DETECTION AND UPDATES -------------------------------------------------------

function normalizeSelfUpdatePackageTarget(target: SelfUpdatePackageTarget): {
	packageName: string;
	installSpec: string;
} {
	if (typeof target === "string") {
		return { packageName: target, installSpec: target };
	}
	return {
		packageName: target.packageName,
		installSpec: target.installSpec ?? target.packageName,
	};
}

// update command

function makeSelfUpdateCommand(
	installStep: SelfUpdateCommandStep,
	uninstallStep?: SelfUpdateCommandStep,
): SelfUpdateCommand {
	if (!uninstallStep) return installStep;
	return {
		...installStep,
		display: `${uninstallStep.display} && ${installStep.display}`,
		steps: [uninstallStep, installStep],
	};
}

// command step

function makeSelfUpdateCommandStep(
	command: string,
	args: string[],
): SelfUpdateCommandStep {
	return {
		command,
		args,
		display: [command, ...args]
			.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg))
			.join(" "),
	};
}

// install method

export function detectInstallMethod(): InstallMethod {
	if (isBunBinary) {
		return "bun-binary";
	}

	const resolvedPath = `${__dirname}\0${process.execPath || ""}`
		.toLowerCase()
		.replace(/\\/g, "/");

	for (const signature of INSTALL_SIGNATURES) {
		if (resolvedPath.includes(signature.marker)) return signature.method;
	}

	if (isBunRuntime || resolvedPath.includes("/install/global/node_modules/")) {
		return "bun";
	}

	if (
		resolvedPath.includes("/npm/") ||
		resolvedPath.includes("/node_modules/")
	) {
		return "npm";
	}

	return "unknown";
}

// READER ----------------------------------------------------------------------

function getInferredNpmInstall(): { root: string; prefix: string } | undefined {
	const packageDir = getPackageDir();
	const useWindowsPaths =
		process.platform === "win32" || packageDir.includes("\\");
	const path = useWindowsPaths ? win32 : { basename, dirname };
	const parent = path.dirname(packageDir);
	let root: string | undefined;

	if (
		path.basename(parent).startsWith("@") &&
		path.basename(path.dirname(parent)) === "node_modules"
	) {
		root = path.dirname(parent);
	} else if (path.basename(parent) === "node_modules") {
		root = parent;
	}

	if (!root) return undefined;

	const rootParent = path.dirname(root);
	if (path.basename(rootParent) === "lib")
		return { root, prefix: path.dirname(rootParent) };

	return undefined;
}

// command output

function readCommandOutput(
	command: string,
	args: string[],
	options: { requireSuccess?: boolean } = {},
): string | undefined {
	const result = spawnProcessSync(command, args, {
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (result.status === 0) return result.stdout.trim() || undefined;

	if (options.requireSuccess) {
		const reason =
			result.error?.message ||
			result.stderr.trim() ||
			`command ${exitCodeLabel(result.status ?? 1)}`;

		throw new Error(`Command failed: ${command}: ${reason}`);
	}

	return undefined;
}

// for method

function getSelfUpdateCommandForMethod(
	method: InstallMethod,
	installedPackageName: string,
	updatePackageTarget: SelfUpdatePackageTarget = installedPackageName,
	npmCommand?: string[],
): SelfUpdateCommand | undefined {
	const target = normalizeSelfUpdatePackageTarget(updatePackageTarget);
	switch (method) {
		case "bun-binary":
			return undefined;
		case "pnpm": {
			const globalRoot = readCommandOutput("pnpm", ["root", "-g"]);
			const match = globalRoot
				? undefined
				: /^(.*[\\/]global[\\/][^\\/]+)[\\/]\.pnpm[\\/]/.exec(
						getPackageDir(),
					);
			const binDirArgs = match
				? [
						`--config.global-bin-dir=${process.env.PNPM_HOME || dirname(dirname(match[1]))}`,
					]
				: [];
			return makeSelfUpdateCommand(
				makeSelfUpdateCommandStep("pnpm", [
					"install",
					"-g",
					"--ignore-scripts",
					"--config.minimumReleaseAge=0",
					...binDirArgs,
					target.installSpec,
				]),
				target.packageName === installedPackageName
					? undefined
					: makeSelfUpdateCommandStep("pnpm", [
							"remove",
							"-g",
							...binDirArgs,
							installedPackageName,
						]),
			);
		}
		case "yarn":
			return makeSelfUpdateCommand(
				makeSelfUpdateCommandStep("yarn", [
					"global",
					"add",
					"--ignore-scripts",
					target.installSpec,
				]),
				target.packageName === installedPackageName
					? undefined
					: makeSelfUpdateCommandStep("yarn", [
							"global",
							"remove",
							installedPackageName,
						]),
			);
		case "bun":
			return makeSelfUpdateCommand(
				makeSelfUpdateCommandStep("bun", [
					"install",
					"-g",
					"--ignore-scripts",
					"--minimum-release-age=0",
					target.installSpec,
				]),
				target.packageName === installedPackageName
					? undefined
					: makeSelfUpdateCommandStep("bun", [
							"uninstall",
							"-g",
							installedPackageName,
						]),
			);
		case "npm": {
			const [command = "npm", ...npmArgs] = npmCommand ?? [];
			const inferred = npmCommand?.length
				? undefined
				: getInferredNpmInstall();
			const prefixArgs = [
				...npmArgs,
				...(inferred ? ["--prefix", inferred.prefix] : []),
			];
			const installStep = makeSelfUpdateCommandStep(command, [
				...prefixArgs,
				"install",
				"-g",
				"--ignore-scripts",
				"--min-release-age=0",
				target.installSpec,
			]);
			const uninstallStep =
				target.packageName === installedPackageName
					? undefined
					: makeSelfUpdateCommandStep(command, [
							...prefixArgs,
							"uninstall",
							"-g",
							installedPackageName,
						]);
			return makeSelfUpdateCommand(installStep, uninstallStep);
		}
		case "unknown":
			return undefined;
	}
}

// package roots

function getGlobalPackageRoots(
	method: InstallMethod,
	_packageName: string,
	npmCommand?: string[],
): string[] {
	switch (method) {
		case "npm": {
			const configured = !!npmCommand?.length;
			const [command = "npm", ...npmArgs] = npmCommand ?? [];
			if (configured && command === "bun") {
				const bunBin = readCommandOutput(
					command,
					[...npmArgs, "pm", "bin", "-g"],
					{
						requireSuccess: true,
					},
				);
				const roots = [
					join(homedir(), ".bun", "install", "global", "node_modules"),
				];
				if (bunBin) {
					roots.push(
						join(dirname(bunBin), "install", "global", "node_modules"),
					);
				}
				return roots;
			}
			const root = readCommandOutput(command, [...npmArgs, "root", "-g"], {
				requireSuccess: configured,
			});
			const inferred = configured ? undefined : getInferredNpmInstall();
			return [root, inferred?.root].filter((x): x is string => !!x);
		}
		case "pnpm": {
			const root = readCommandOutput("pnpm", ["root", "-g"]);
			if (root) return [root, dirname(root)];
			const match = /^(.*[\\/]global[\\/][^\\/]+)[\\/]\.pnpm[\\/]/.exec(
				getPackageDir(),
			);
			return match ? [match[1]] : [];
		}
		case "yarn": {
			const dir = readCommandOutput("yarn", ["global", "dir"]);
			return dir ? [dir, join(dir, "node_modules")] : [];
		}
		case "bun": {
			const bunBin = readCommandOutput("bun", ["pm", "bin", "-g"]);
			const roots = [
				join(homedir(), ".bun", "install", "global", "node_modules"),
			];
			if (bunBin) {
				roots.push(
					join(dirname(bunBin), "install", "global", "node_modules"),
				);
			}
			return roots;
		}
		case "bun-binary":
		case "unknown":
			return [];
	}
}

// GUARDS ----------------------------------------------------------------------

function normalizeExistingPathForComparison(
	path: string,
	resolveSymlinks: boolean,
): string | undefined {
	const resolvedPath = resolve(path);
	if (!existsSync(resolvedPath)) {
		return undefined;
	}
	let normalizedPath = resolvedPath;
	if (resolveSymlinks) {
		try {
			normalizedPath = realpathSync(resolvedPath);
		} catch {
			return undefined;
		}
	}
	if (process.platform === "win32") {
		normalizedPath = normalizedPath.toLowerCase();
	}
	return normalizedPath;
}

// comparison candidates

function getPathComparisonCandidates(path: string): string[] {
	const candidates = [
		normalizeExistingPathForComparison(path, false),
		normalizeExistingPathForComparison(path, true),
	].filter((candidate): candidate is string => !!candidate);

	return Array.from(new Set(candidates));
}

// package dir

function getEntrypointPackageDir(): string | undefined {
	const entrypoint = process.argv[1];
	if (!entrypoint) return undefined;
	let dir = dirname(entrypoint);
	while (dir !== dirname(dir)) {
		if (existsSync(join(dir, "package.json"))) {
			return dir;
		}
		dir = dirname(dir);
	}
	return undefined;
}

// path writable

function isSelfUpdatePathWritable(): boolean {
	const packageDir = getPackageDir();
	try {
		accessSync(packageDir, constants.W_OK);
		accessSync(dirname(packageDir), constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

// package manager

function isManagedByGlobalPackageManager(
	method: InstallMethod,
	packageName: string,
	npmCommand?: string[],
): boolean {
	const packageDirs = [getPackageDir(), getEntrypointPackageDir()].filter(
		(dir): dir is string => !!dir,
	);
	const packageDirCandidates = packageDirs.flatMap((dir) =>
		getPathComparisonCandidates(dir),
	);
	return getGlobalPackageRoots(method, packageName, npmCommand).some(
		(root) => {
			return getPathComparisonCandidates(root).some((normalizedRoot) => {
				const rootPrefix = normalizedRoot.endsWith(sep)
					? normalizedRoot
					: `${normalizedRoot}${sep}`;
				return packageDirCandidates.some((packageDir) =>
					packageDir.startsWith(rootPrefix),
				);
			});
		},
	);
}

// update command

export function getSelfUpdateCommand(
	packageName: string,
	npmCommand?: string[],
	updatePackageTarget: SelfUpdatePackageTarget = packageName,
): SelfUpdateCommand | undefined {
	const method = detectInstallMethod();
	const command = getSelfUpdateCommandForMethod(
		method,
		packageName,
		updatePackageTarget,
		npmCommand,
	);
	if (
		!command ||
		!isManagedByGlobalPackageManager(method, packageName, npmCommand) ||
		!isSelfUpdatePathWritable()
	) {
		return undefined;
	}
	return command;
}

// unavailable instruction

export function getSelfUpdateUnavailableInstruction(
	packageName: string,
	npmCommand?: string[],
	updatePackageTarget: SelfUpdatePackageTarget = packageName,
): string {
	const method = detectInstallMethod();
	const target = normalizeSelfUpdatePackageTarget(updatePackageTarget);
	if (method === "bun-binary") {
		const releases = resolveBrandUrl(
			BRAND.env.releasesUrl,
			BRAND.urls.releases,
		);
		return `Download from: ${releases}`;
	}
	const command = getSelfUpdateCommandForMethod(
		method,
		packageName,
		target,
		npmCommand,
	);
	if (command) {
		if (
			isManagedByGlobalPackageManager(method, packageName, npmCommand) &&
			!isSelfUpdatePathWritable()
		) {
			return (
				`This installation is managed by a global ${method} install, ` +
				`but the install path is not writable. Update it yourself with: ` +
				`${command.display}`
			);
		}
		return (
			`This installation is not managed by a global ${method} install. ` +
			"Update it with the package manager, wrapper, or source checkout " +
			"that provides it."
		);
	}
	return (
		`Update ${target.installSpec} using the package manager, wrapper, ` +
		"or source checkout that provides this installation."
	);
}

// update instruction

export function getUpdateInstruction(packageName: string): string {
	const method = detectInstallMethod();
	const command = getSelfUpdateCommandForMethod(method, packageName);
	if (command) {
		return `Run: ${command.display}`;
	}
	return getSelfUpdateUnavailableInstruction(packageName);
}

// package dir

export function findNodePackageDir(startDir: string): string {
	let dir = startDir;
	while (dir !== dirname(dir)) {
		if (existsSync(join(dir, "package.json"))) {
			const parent = dirname(dir);
			if (
				basename(dir) === "dist" &&
				existsSync(join(parent, "package.json"))
			) {
				return parent;
			}
			return dir;
		}
		dir = dirname(dir);
	}
	return startDir;
}

// PATHS AND BRAND -------------------------------------------------------------

// bootstrap env

export const PACKAGE_DIR_ENV = "GAMA_PACKAGE_DIR";

// package dir

export function getPackageDir(): string {
	const envDir = process.env[PACKAGE_DIR_ENV];
	if (envDir) {
		return normalizePath(envDir);
	}

	if (isBunBinary) {
		return dirname(process.execPath);
	}
	return findNodePackageDir(__dirname);
}

// code dir

function getCodeDir(): string {
	const packageDir = getPackageDir();
	const srcOrDist = existsSync(join(packageDir, "src")) ? "src" : "dist";
	return join(packageDir, srcOrDist);
}

// themes dir

export function getThemesDir(): string {
	if (isBunBinary) {
		return join(getPackageDir(), "theme");
	}
	return join(getCodeDir(), "term", "theme");
}

// template dir

export function getExportTemplateDir(): string {
	if (isBunBinary) {
		return join(getPackageDir(), "html");
	}
	return join(getCodeDir(), "core", "html");
}

// json path

function getPackageJsonPath(): string {
	return join(getPackageDir(), "package.json");
}

// readme path

export function getReadmePath(): string {
	return resolve(join(getPackageDir(), "README.md"));
}

// docs path

export function getDocsPath(): string {
	return resolve(join(getPackageDir(), "docs"));
}

// examples path

export function getExamplesPath(): string {
	return resolve(join(getPackageDir(), "examples"));
}

// changelog path

export function getChangelogPath(): string {
	return resolve(join(getPackageDir(), "CHANGELOG.md"));
}

let embeddedQuickJSWasmPath: string | undefined;

// jswasm path

export function setEmbeddedQuickJSWasmPath(path: string): void {
	embeddedQuickJSWasmPath = path;
}

// jswasm path

export function getQuickJSWasmPath(): string {
	return (
		embeddedQuickJSWasmPath ??
		createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm")
	);
}

// viewer url

export function getShareViewerUrl(gistId: string): string {
	const base = resolveBrandUrl(
		BRAND.env.shareViewerUrl,
		BRAND.urls.shareViewer,
	);
	return `${base}#${gistId}`;
}

// worker specifier

export function resolveCodemodeWorkerSpecifier(
	runtime: "bun-binary" | "bundled-node" | "unbundled",
	moduleUrl: string,
): string | URL | undefined {
	if (runtime === "bun-binary") return "./src/ext/codemode/worker.ts";
	if (runtime === "bundled-node")
		return new URL("./codemode-worker.js", moduleUrl);
	return undefined;
}

// worker specifier

export function getCodemodeWorkerSpecifier(): string | URL | undefined {
	const runtime = isBunBinary
		? "bun-binary"
		: isBundledNode
			? "bundled-node"
			: "unbundled";
	return resolveCodemodeWorkerSpecifier(runtime, import.meta.url);
}

let pkg: PackageJson = {};
try {
	pkg = JSON.parse(
		stripBom(readFileSync(getPackageJsonPath(), "utf-8")),
	) as PackageJson;
} catch (e: unknown) {
	const err = e as NodeJS.ErrnoException;
	if (err.code !== "ENOENT") throw e;
}

const gamaConfigName: string | undefined = pkg.gamaConfig?.name;

const gamaConfigTitle: string | undefined = pkg.gamaConfig?.title;

const gamaManifestKey: string | undefined = pkg.gamaConfig?.manifestKey;

export const PACKAGE_NAME: string = pkg.name || "@huranth/gama-harness";

export const APP_NAME: string = gamaConfigName || "gama";

export const APP_TITLE: string =
	gamaConfigTitle || (gamaConfigName ? APP_NAME : "γ");

export const CONFIG_DIR_NAME: string = pkg.gamaConfig?.configDir || ".gama";

export const MANIFEST_KEY: string = gamaManifestKey || "gama";

const sessionExtension = pkg.gamaConfig?.sessionExtension || CONFIG_DIR_NAME;

export const SESSION_FILE_EXTENSION: string = sessionExtension.startsWith(".")
	? sessionExtension
	: `.${sessionExtension}`;

export const SESSION_FILE_EXTENSIONS: readonly string[] = Array.from(
	new Set([SESSION_FILE_EXTENSION, ".gama", ".jsonl"]),
);

export const VERSION: string =
	pkg.gamaConfig?.localVersion || pkg.version || "0.0.0";

export const BRAND = createBrand({
	name: APP_NAME,
	title: APP_TITLE,
	configDir: CONFIG_DIR_NAME,
	version: VERSION,
	...pkg.gamaConfig?.brand,
});

export const ENV_AGENT_DIR = BRAND.env.agentDir;

export const ENV_SESSION_DIR = BRAND.env.sessionDir;

// HELPERS ---------------------------------------------------------------------

export function expandTildePath(path: string): string {
	return normalizePath(path);
}

// agent dir

export function getAgentDir(): string {
	const envDir = process.env[ENV_AGENT_DIR];
	if (envDir) {
		return expandTildePath(envDir);
	}
	return join(homedir(), CONFIG_DIR_NAME, "agent");
}

// themes dir

export function getCustomThemesDir(): string {
	return join(getAgentDir(), "themes");
}

// models path

export function getModelsPath(): string {
	return join(getAgentDir(), "models.json");
}

// auth path

export function getAuthPath(): string {
	return join(getAgentDir(), "auth.json");
}

// bin dir

export function getBinDir(): string {
	return join(getAgentDir(), "bin");
}

// sessions dir

export function getSessionsDir(): string {
	return join(getAgentDir(), "sessions");
}

// log path

export function getDebugLogPath(): string {
	return join(getAgentDir(), `${APP_NAME}-debug.log`);
}
