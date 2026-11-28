// PKG TYPES -------------------------------------------------------------------

import type { GitSource } from "../../utils/git.ts";
import type { SettingsStore } from "../settings.ts";

// SOURCES ---------------------------------------------------------------------

export type SourceScope = "user" | "project" | "temporary";

// source scope

export type InstalledSourceScope = Exclude<SourceScope, "temporary">;

// source action

export type MissingSourceAction = "install" | "skip" | "error";

// RESOURCES -------------------------------------------------------------------

export interface PathMetadata {
	source: string;
	scope: SourceScope;
	origin: "package" | "top-level";
	baseDir?: string;
	packageRoot?: string;
}

// resource entry

export interface ResourceEntry {
	metadata: PathMetadata;
	enabled: boolean;
}

// resource map

export type ResourceMap = Map<string, ResourceEntry>;

// resolved resource

export interface ResolvedResource {
	path: string;
	enabled: boolean;
	metadata: PathMetadata;
}

// TYPES -----------------------------------------------------------------------

export interface ResolvedPaths {
	extensions: ResolvedResource[];
	skills: ResolvedResource[];
	prompts: ResolvedResource[];
	themes: ResolvedResource[];
}

// progress event

export interface ProgressEvent {
	type: "start" | "progress" | "complete" | "error";
	action: "install" | "remove" | "update" | "clone" | "pull";
	source: string;
	message?: string;
}

// progress callback

export type ProgressCallback = (event: ProgressEvent) => void;

// package update

export interface PackageUpdate {
	source: string;
	displayName: string;
	type: "npm" | "git";
	scope: InstalledSourceScope;
}

// configured package

export interface ConfiguredPackage {
	source: string;
	scope: "user" | "project";
	filtered: boolean;
	installedPath?: string;
}

// package manager

export interface PackageManager {
	resolve(
		onMissing?: (source: string) => Promise<MissingSourceAction>,
	): Promise<ResolvedPaths>;
	install(source: string, options?: { local?: boolean }): Promise<void>;
	installAndPersist(
		source: string,
		options?: { local?: boolean },
	): Promise<void>;
	remove(source: string, options?: { local?: boolean }): Promise<void>;
	removeAndPersist(
		source: string,
		options?: { local?: boolean },
	): Promise<boolean>;
	update(source?: string): Promise<void>;
	listConfiguredPackages(): ConfiguredPackage[];
	resolveExtensionSources(
		sources: string[],
		options?: { local?: boolean; temporary?: boolean },
	): Promise<ResolvedPaths>;
	addSourceToSettings(source: string, options?: { local?: boolean }): boolean;
	removeSourceFromSettings(
		source: string,
		options?: { local?: boolean },
	): boolean;
	setProgressCallback(callback: ProgressCallback | undefined): void;
	getInstalledPath(
		source: string,
		scope: "user" | "project",
	): string | undefined;
}

// manager options

export interface PackageManagerOptions {
	cwd: string;
	agentDir: string;
	settingsManager: SettingsStore;
	builtinExtensions?: string[];
}

// npm source

export type NpmSource = {
	type: "npm";
	spec: string;
	name: string;
	version?: string;
	range?: string;
	pinned: boolean;
};

// local source

export type LocalSource = {
	type: "local";
	path: string;
};

// parsed source

export type ParsedSource = NpmSource | GitSource | LocalSource;

// update source

export interface ConfiguredUpdateSource {
	source: string;
	scope: InstalledSourceScope;
}

// update target

export interface NpmUpdateTarget extends ConfiguredUpdateSource {
	parsed: NpmSource;
}

// update target

export interface GitUpdateTarget extends ConfiguredUpdateSource {
	parsed: GitSource;
}

// resource accumulator

export interface ResourceAccumulator {
	extensions: ResourceMap;
	skills: ResourceMap;
	prompts: ResourceMap;
	themes: ResourceMap;
}

// package filter

export interface PackageFilter {
	autoload?: boolean;
	extensions?: string[];
	skills?: string[];
	prompts?: string[];
	themes?: string[];
}

// capture options

export interface CaptureOptions {
	cwd?: string;
	timeoutMs?: number;
	env?: Record<string, string>;
}

// command runner

export interface CommandRunner {
	runCommand(
		command: string,
		args: string[],
		options?: { cwd?: string },
	): Promise<void>;
	runCommandCapture(
		command: string,
		args: string[],
		options?: CaptureOptions,
	): Promise<string>;
	runCommandSync(command: string, args: string[]): string;
}

// root cache

export interface NpmRootCache {
	root?: string;
	key?: string;
}

// CONTEXT ---------------------------------------------------------------------

export interface PackageContext extends CommandRunner {
	cwd: string;
	agentDir: string;
	settings: SettingsStore;
	builtinExtensions: string[];
	npmRoot: NpmRootCache;
	emit(event: ProgressEvent): void;
	withProgress(
		action: ProgressEvent["action"],
		source: string,
		message: string,
		operation: () => Promise<void>,
	): Promise<void>;
}
