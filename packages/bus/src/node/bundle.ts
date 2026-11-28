// BUNDLE ----------------------------------------------------------------------

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import {
	basename,
	dirname,
	extname,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { type BuildOptions, build } from "esbuild";
import {
	FACET_BUNDLE_FORMAT,
	FACET_BUNDLE_FORMAT_VERSION,
	FACET_BUNDLE_MANIFEST_FILE,
	type FacetBundleEntry,
	type FacetBundleManifest,
	isReservedEntryName,
} from "./manifest.ts";
import { isMissingPath, isOutside } from "./value.ts";

// TYPES -----------------------------------------------------------------------

export type FacetBundlePlatform = "node" | "browser" | "neutral";

// facets options

export interface BundleFacetsOptions {
	readonly plugin: {
		readonly id: string;
		readonly version?: string;
	};
	readonly entries: Readonly<Record<string, string>>;
	readonly outdir: string;
	readonly workingDirectory?: string;
	readonly external?: readonly string[];
	readonly sourceMap?: boolean;
	readonly minify?: boolean;
	readonly define?: Readonly<Record<string, string>>;
	readonly platform?: FacetBundlePlatform;
	readonly target?: string | readonly string[];
}

// facets result

export interface BundleFacetsResult {
	readonly manifest: FacetBundleManifest;
	readonly manifestPath: string;
}

// HELPERS ---------------------------------------------------------------------

function shortHash(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

// GUARDS ----------------------------------------------------------------------

function validateOptions(options: BundleFacetsOptions): void {
	if (options.plugin.id.length === 0) {
		throw new TypeError("Facet bundle plugin ID must not be empty");
	}

	if (
		options.plugin.version !== undefined &&
		options.plugin.version.length === 0
	) {
		throw new TypeError("Facet bundle plugin version must not be empty");
	}

	const entries = Object.entries(options.entries);
	if (entries.length === 0) {
		throw new TypeError("Facet bundle must contain at least one entry");
	}

	for (const [name, source] of entries) {
		if (name.length === 0) {
			throw new TypeError("Facet bundle entry name must not be empty");
		}
		if (isReservedEntryName(name)) {
			throw new TypeError(`Facet bundle entry name ${name} is reserved`);
		}

		if (source.length === 0) {
			throw new TypeError(
				`Facet bundle entry ${name} must have a source path`,
			);
		}
	}

	for (const external of options.external ?? []) {
		if (external.length === 0) {
			throw new TypeError("Facet bundle external import must not be empty");
		}
	}
}

// FACET BUNDLER ---------------------------------------------------------------

export async function bundleFacets(
	options: BundleFacetsOptions,
): Promise<BundleFacetsResult> {
	validateOptions(options);

	const workingDirectory = resolve(options.workingDirectory ?? process.cwd());
	const outputDirectory = resolve(workingDirectory, options.outdir);

	if (containsPath(outputDirectory, workingDirectory)) {
		throw new Error("Source in output");
	}

	for (const source of Object.values(options.entries)) {
		if (containsPath(outputDirectory, resolve(workingDirectory, source))) {
			throw new Error("Source in output");
		}
	}

	const outputParent = dirname(outputDirectory);

	await mkdir(outputParent, { recursive: true });
	const temporaryDirectory = join(
		outputParent,
		`.${basename(outputDirectory)}.tmp-${randomUUID()}`,
	);
	await mkdir(temporaryDirectory);

	try {
		const entries: Record<string, FacetBundleEntry> = Object.create(null);
		for (const [entryName, source] of Object.entries(options.entries).sort(
			([left], [right]) => left.localeCompare(right),
		)) {
			entries[entryName] = await bundleEntry({
				entryName,
				source: resolve(workingDirectory, source),
				temporaryDirectory,
				workingDirectory,
				options,
			});
		}

		const manifest: FacetBundleManifest = Object.freeze({
			format: FACET_BUNDLE_FORMAT,
			formatVersion: FACET_BUNDLE_FORMAT_VERSION,
			plugin: Object.freeze({
				id: options.plugin.id,
				...(options.plugin.version === undefined
					? {}
					: { version: options.plugin.version }),
			}),
			entries: Object.freeze(entries),
		});

		await writeFile(
			join(temporaryDirectory, FACET_BUNDLE_MANIFEST_FILE),
			`${JSON.stringify(manifest, null, 2)}\n`,
		);
		await replaceDirectory(temporaryDirectory, outputDirectory);

		return Object.freeze({
			manifest,
			manifestPath: join(outputDirectory, FACET_BUNDLE_MANIFEST_FILE),
		});
	} catch (error) {
		await rm(temporaryDirectory, { force: true, recursive: true });
		throw error;
	}
}

// FILESYSTEM ------------------------------------------------------------------

async function replaceDirectory(
	temporaryDirectory: string,
	outputDirectory: string,
): Promise<void> {
	const backupDirectory = `${outputDirectory}.old-${randomUUID()}`;
	let movedExisting = false;
	try {
		await rename(outputDirectory, backupDirectory);
		movedExisting = true;
	} catch (error) {
		if (!isMissingPath(error)) throw error;
	}
	try {
		await rename(temporaryDirectory, outputDirectory);
	} catch (error) {
		if (movedExisting) await rename(backupDirectory, outputDirectory);
		throw error;
	}
	if (movedExisting) {
		try {
			await rm(backupDirectory, {
				force: true,
				recursive: true,
				maxRetries: 5,
				retryDelay: 50,
			});
		} catch {
			// cleanup
		}
	}
}

// PATHS -----------------------------------------------------------------------

function containsPath(parent: string, child: string): boolean {
	return !isOutside(parent, child, true);
}

// TARGETS ---------------------------------------------------------------------

function resolveTarget(
	target: string | readonly string[] | undefined,
	platform: FacetBundlePlatform,
): string | string[] {
	if (typeof target === "string") return target;
	if (Array.isArray(target)) return [...target];
	return platform === "node" ? "node22.19" : "es2022";
}

// ENTRY BUNDLING --------------------------------------------------------------

async function bundleEntry(input: {
	readonly entryName: string;
	readonly source: string;
	readonly temporaryDirectory: string;
	readonly workingDirectory: string;
	readonly options: BundleFacetsOptions;
}): Promise<FacetBundleEntry> {
	const entryPrefix = `facet-${shortHash(input.entryName)}`;
	const requestedPlatform = input.options.platform ?? "node";
	const buildOptions: BuildOptions = {
		absWorkingDir: input.workingDirectory,
		banner: { js: '"use strict";' },
		bundle: true,
		define: input.options.define,
		entryNames: `${entryPrefix}-[hash]`,
		entryPoints: [input.source],
		external: [
			...new Set([
				"@huranth/gama-bus",
				"@huranth/gama-bus/*",
				...(input.options.external ?? []),
			]),
		],
		format: "cjs",
		legalComments: "none",
		logLevel: "silent",
		metafile: true,
		minify: input.options.minify ?? false,
		outdir: input.temporaryDirectory,
		outExtension: { ".js": ".cjs" },
		platform: requestedPlatform,
		sourcemap: input.options.sourceMap === true ? "external" : false,
		supported: { "dynamic-import": false },
		target: resolveTarget(input.options.target, requestedPlatform),
		write: true,
	};
	let result: Awaited<ReturnType<typeof build>>;
	try {
		result = await build(buildOptions);
	} catch (error) {
		throw new Error(`Bundle failed: ${input.entryName}`, { cause: error });
	}
	const metafile = result.metafile;
	if (metafile === undefined) {
		throw new Error(`Missing metadata: ${input.entryName}`);
	}

	const outputs = Object.entries(metafile.outputs).filter(
		([path, output]) =>
			output.entryPoint !== undefined && extname(path) === ".cjs",
	);
	if (outputs.length !== 1) {
		throw new Error(`Invalid output: ${input.entryName}`);
	}

	const [outputPath, metadata] = outputs[0]!;
	const absoluteOutputPath = resolve(input.workingDirectory, outputPath);
	const file = relative(input.temporaryDirectory, absoluteOutputPath);
	if (
		file.length === 0 ||
		file.startsWith(`..${sep}`) ||
		basename(file) !== file
	) {
		throw new Error(`Invalid path: ${input.entryName}`);
	}
	const sourceMap =
		input.options.sourceMap === true ? `${file}.map` : undefined;
	const allowedOutputs = new Set([absoluteOutputPath]);
	if (sourceMap !== undefined) {
		allowedOutputs.add(join(input.temporaryDirectory, sourceMap));
	}
	const unexpectedOutputs = Object.keys(metafile.outputs)
		.map((path) => resolve(input.workingDirectory, path))
		.filter((path) => !allowedOutputs.has(path));
	if (unexpectedOutputs.length > 0) {
		throw new Error(`Extra outputs: ${input.entryName}`);
	}
	const contents = await readFile(absoluteOutputPath);
	if (sourceMap !== undefined) {
		await stat(join(input.temporaryDirectory, sourceMap));
	}

	return Object.freeze({
		file,
		integrity: `sha256-${createHash("sha256").update(contents).digest("base64")}`,
		externalImports: Object.freeze(
			[
				...new Set(
					metadata.imports
						.filter(({ external }) => external)
						.map(({ path }) => path),
				),
			].sort(),
		),
		...(sourceMap === undefined ? {} : { sourceMap }),
	});
}
