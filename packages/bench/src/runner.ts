// RUNNER ----------------------------------------------------------------------

import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { existsSync } from "node:fs";
import {
	chmod,
	chown,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { contentText, InMemoryCredentialStore } from "@huranth/gama-ai";
import { getCurrentSystemPrompt } from "@huranth/gama-ai/utils/transcript";
import {
	CONFIG_DIR_NAME,
	type CreateAgentSessionOptions,
	createAgentSessionFromServices,
	createAgentSessionServices,
	ENV_AGENT_DIR,
	getAgentDir,
	type InlineExtension,
	ModelHub,
	type RunSession,
	readStoredCredential,
	SessionStore,
} from "@huranth/gama-harness";
import {
	attachHarnessRunToError,
	createHarness,
	type Harness,
	type HarnessContext,
	type JsonValue,
	normalizeHarnessRun,
	normalizeRecord,
	type SimpleHarnessResult,
	type TranscriptEvent,
	toJsonValue,
	type UsageSummary,
} from "vitest-evals/harness";
import {
	ENV_CONTAINER,
	ENV_MODEL,
	ENV_PROVIDER,
	ENV_SANDBOX_GID,
	ENV_SANDBOX_UID,
	ENV_VARIANT,
} from "./env.ts";
import { GAMA_SESSION_SNAPSHOT_ARTIFACT } from "./output.ts";
import type { DocumentationVariant } from "./plan.ts";

// SHAPES ----------------------------------------------------------------------

type GamaRunDiagnostics = {
	events: TranscriptEvent[];
	metadata: Record<string, unknown>;
	usage: UsageSummary;
};

// agent input

export type GamaCodingAgentInput =
	| string
	| Array<{ type: "prompt"; content: string } | { type: "reload" }>;

// model selection

export type GamaCodingAgentModelSelection = {
	provider: string;
	id: string;
};

// harness options

export type GamaCodingAgentHarnessOptions = {
	name?: string;
	model?: GamaCodingAgentModelSelection;
	thinkingLevel?: CreateAgentSessionOptions["thinkingLevel"];
	noTools?: CreateAgentSessionOptions["noTools"];
	tools?: CreateAgentSessionOptions["tools"];
	customTools?: CreateAgentSessionOptions["customTools"];
	workspaceFiles?: Readonly<Record<string, string>>;
	transformSystemPrompt?: (defaultPrompt: string) => string;
	expectedGamaDocumentation?: boolean;
};

// harness output

export type GamaCodingAgentHarnessWithOutput<TOutput extends JsonValue> =
	GamaCodingAgentHarnessOptions & {
		output: (args: {
			response: string;
			session: RunSession;
			systemPrompt: string;
			agentDir: string;
		}) => TOutput | Promise<TOutput>;
	};

// sandbox identity

type SandboxIdentity = { uid: number; gid: number };

// docs options

type DocumentationHarnessOptions = Omit<
	GamaCodingAgentHarnessOptions,
	"name" | "transformSystemPrompt" | "expectedGamaDocumentation"
>;

// docs output

type DocumentationHarnessWithOutput<TOutput extends JsonValue> = Omit<
	GamaCodingAgentHarnessWithOutput<TOutput>,
	"name" | "transformSystemPrompt" | "expectedGamaDocumentation"
>;

// MODEL -----------------------------------------------------------------------

export function resolveModelSelection(
	explicitModel: GamaCodingAgentModelSelection | undefined,
	environment: { GAMA_PROVIDER?: string; GAMA_MODEL?: string } = process.env,
): GamaCodingAgentModelSelection {
	const provider = (
		explicitModel?.provider ?? environment[ENV_PROVIDER]
	)?.trim();
	const id = (explicitModel?.id ?? environment[ENV_MODEL])?.trim();

	if (!provider || !id) {
		throw new Error("Missing model selection");
	}
	return { provider, id };
}

// thinking level

export function resolveThinkingLevel(
	level: GamaCodingAgentHarnessOptions["thinkingLevel"],
): NonNullable<GamaCodingAgentHarnessOptions["thinkingLevel"]> {
	return level ?? "off";
}

// ENVIRONMENT -----------------------------------------------------------------

export async function clearIsolatedCredential(agentDir: string): Promise<void> {
	await rm(join(agentDir, "auth.json"), { force: true });
}

// ISOLATION -------------------------------------------------------------------

export function applyIsolatedEnvironment(
	home: string,
	agentDir: string,
): () => void {
	const overrides = {
		HOME: home,
		USERPROFILE: home,
		[ENV_AGENT_DIR]: agentDir,
	};
	const previous = new Map<string, string | undefined>();
	for (const name of Object.keys(process.env)) {
		if (!name.startsWith("GAMA_EVAL_")) continue;
		previous.set(name, process.env[name]);
		delete process.env[name];
	}

	for (const [name, value] of Object.entries(overrides)) {
		if (!previous.has(name)) previous.set(name, process.env[name]);
		process.env[name] = value;
	}

	return () => {
		for (const [name, value] of previous) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	};
}

// SANDBOX ---------------------------------------------------------------------

function parseSandboxId(
	name: "GAMA_EVAL_SANDBOX_UID" | "GAMA_EVAL_SANDBOX_GID",
): number | undefined {
	const value = process.env[name];
	if (value === undefined) return undefined;

	const id = Number(value);
	if (!Number.isSafeInteger(id) || id < 1)
		throw new Error(`Bad number: ${name}`);
	return id;
}

// sandbox identity

function resolveSandboxIdentity(): SandboxIdentity | undefined {
	const uid = parseSandboxId(ENV_SANDBOX_UID);
	const gid = parseSandboxId(ENV_SANDBOX_GID);
	if (uid === undefined && gid === undefined) return undefined;

	if (uid === undefined || gid === undefined) {
		throw new Error("Incomplete sandbox ids");
	}
	return { uid, gid };
}

// chown tree

async function chownTree(
	path: string,
	identity: SandboxIdentity,
): Promise<void> {
	const stats = await lstat(path);
	if (stats.isDirectory() && !stats.isSymbolicLink()) {
		await Promise.all(
			(await readdir(path)).map((entry) =>
				chownTree(join(path, entry), identity),
			),
		);
	}
	await chown(path, identity.uid, identity.gid);
}

// transformed modules

async function protectTransformedModules(): Promise<string[]> {
	const protectedPaths: string[] = [];
	for (const directory of await readdir(tmpdir(), { withFileTypes: true })) {
		if (!directory.isDirectory()) continue;
		const cacheRoot = join(tmpdir(), directory.name);
		const ssrRoot = join(cacheRoot, "ssr");
		let files: Dirent[];
		try {
			files = await readdir(ssrRoot, { withFileTypes: true });
		} catch (error) {
			if (
				error instanceof Error &&
				"code" in error &&
				error.code === "ENOENT"
			)
				continue;
			throw error;
		}
		await Promise.all([chmod(cacheRoot, 0o755), chmod(ssrRoot, 0o755)]);
		for (const file of files) {
			if (!file.isFile()) continue;
			const path = join(ssrRoot, file.name);
			await chmod(path, 0o600);
			protectedPaths.push(path);
		}
	}
	return protectedPaths;
}

// tool sandbox

async function enterToolSandbox(
	root: string,
	identity: SandboxIdentity | undefined,
): Promise<void> {
	if (!identity) return;
	if (
		typeof process.getuid !== "function" ||
		typeof process.geteuid !== "function" ||
		typeof process.setuid !== "function" ||
		typeof process.setgid !== "function" ||
		typeof process.setgroups !== "function"
	) {
		throw new Error("POSIX required");
	}
	if (process.getuid() !== 0 || process.geteuid() !== 0) {
		throw new Error("Root required");
	}

	const protectedPaths = await protectTransformedModules();
	await chownTree(root, identity);
	process.setgroups([]);
	process.setgid(identity.gid);
	process.setuid(identity.uid);
	if (
		process.getuid() !== identity.uid ||
		process.geteuid() !== identity.uid
	) {
		throw new Error("Sandbox entry failed");
	}
	for (const path of protectedPaths) {
		try {
			await readFile(path);
		} catch (error) {
			if (
				error instanceof Error &&
				"code" in error &&
				(error.code === "EACCES" || error.code === "ENOENT")
			) {
				continue;
			}
			throw error;
		}
		throw new Error(`Eval file exposed: ${path}`);
	}
}

// TRANSCRIPT ------------------------------------------------------------------

async function collect(run: () => unknown, errors: unknown[]): Promise<void> {
	try {
		await run();
	} catch (error) {
		errors.push(error);
	}
}

// transcript events

function toTranscriptEvents(
	messages: RunSession["messages"],
): TranscriptEvent[] {
	const events: TranscriptEvent[] = [];
	for (const message of messages) {
		if (message.role === "user") {
			events.push({
				type: "message",
				role: "user",
				content: contentText(message.content),
			});
			continue;
		}
		if (message.role === "assistant") {
			const text = contentText(message.content);
			if (text) {
				events.push({
					type: "message",
					role: "assistant",
					content: text,
				});
			}
			for (const part of message.content) {
				if (part.type !== "toolCall") continue;
				events.push({
					type: "tool_call",
					id: part.id,
					name: part.name,
					arguments: normalizeRecord(part.arguments),
				});
			}
			continue;
		}
		if (message.role === "toolResult") {
			const text = contentText(message.content);
			events.push({
				type: "tool_result",
				toolCallId: message.toolCallId,
				name: message.toolName,
				content: message.content.every((part) => part.type === "text")
					? text
					: toJsonValue(message.content),
				...(message.isError
					? { error: { message: text || "Tool failed" } }
					: {}),
			});
		}
	}
	return events;
}

// WORKSPACE -------------------------------------------------------------------

async function seedWorkspace(
	workspace: string,
	files: Readonly<Record<string, string>> | undefined,
): Promise<void> {
	for (const [name, content] of Object.entries(files ?? {})) {
		if (!name || isAbsolute(name))
			throw new TypeError(`Invalid workspace fixture path: ${name}`);

		const path = resolve(workspace, name);
		const pathFromWorkspace = relative(workspace, path);
		if (
			pathFromWorkspace === ".." ||
			pathFromWorkspace.startsWith(`..${sep}`) ||
			isAbsolute(pathFromWorkspace)
		) {
			throw new TypeError(
				`Workspace fixture escapes the workspace: ${name}`,
			);
		}

		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, content, { mode: 0o600 });
	}
}

// PROMPTS ---------------------------------------------------------------------

async function promptAgent(
	session: RunSession,
	input: string,
	signal: AbortSignal | undefined,
): Promise<string> {
	signal?.throwIfAborted();

	const previousMessageCount = session.messages.length;
	await session.prompt(input);

	const assistant = session.messages
		.slice(previousMessageCount)
		.reverse()
		.find((message) => message.role === "assistant");
	if (!assistant) throw new Error("No assistant message");

	if (assistant.stopReason !== "stop" && assistant.stopReason !== "toolUse") {
		throw new Error(
			assistant.errorMessage ??
				`Agent run ended with unexpected stop reason: ` +
					`${assistant.stopReason}`,
		);
	}

	const output = session.getLastAssistantText();
	if (!output && assistant.stopReason === "stop") {
		throw new Error("No assistant text");
	}
	return output ?? "";
}

// system prompt

export function verifySystemPrompt(
	systemPrompt: string,
	options: Pick<
		GamaCodingAgentHarnessOptions,
		"name" | "expectedGamaDocumentation"
	>,
): string {
	if (options.expectedGamaDocumentation === undefined) return systemPrompt;
	if (!systemPrompt.includes("\n<rules>\n")) {
		throw new Error(`Rules missing: ${options.name}`);
	}

	const hasDocumentation = systemPrompt.includes("\n<docs>\n");
	if (hasDocumentation !== options.expectedGamaDocumentation) {
		throw new Error(`Docs mismatch: ${options.name}`);
	}
	return systemPrompt;
}

// EXECUTION -------------------------------------------------------------------

type HiddenCredential = { name: string; value: string };

type EvalPaths = {
	root: string;
	workspace: string;
	agentDir: string;
	isolatedHome: string;
};

type EvalState = {
	sessionManager?: SessionStore;
	session?: RunSession;
	runDiagnostics?: GamaRunDiagnostics;
	hiddenCredentialEnvironment?: HiddenCredential;
	cleanupErrors: unknown[];
};

type AgentStep = { type: "prompt"; content: string } | { type: "reload" };

type EvalRuntime = Awaited<ReturnType<typeof ModelHub.create>>;

type EvalModel = NonNullable<ReturnType<EvalRuntime["getModel"]>>;

// eval paths

async function createEvalPaths(): Promise<EvalPaths> {
	const root = await mkdtemp(join(tmpdir(), "gama-eval-"));
	const isolatedHome = join(root, "home");

	return {
		root,
		workspace: join(root, "workspace"),
		isolatedHome,
		agentDir: join(isolatedHome, CONFIG_DIR_NAME, "agent"),
	};
}

// prompt transform

function createPromptTransform(
	transform: GamaCodingAgentHarnessOptions["transformSystemPrompt"],
): { extension?: InlineExtension; getPrompt: () => string | undefined } {
	if (!transform) return { getPrompt: () => undefined };

	let value: string | undefined;
	return {
		extension: {
			name: "eval-system-prompt-transform",
			hidden: true,
			factory: (gama) => {
				gama.on("before_agent_start", ({ systemPrompt }) => {
					value = transform(systemPrompt);
					return { systemPrompt: value };
				});
			},
		},
		getPrompt: () => value,
	};
}

// eval model

async function prepareEvalModel(
	selection: GamaCodingAgentModelSelection,
	hostAgentDir: string,
	agentDir: string,
	sandboxIdentity: SandboxIdentity | undefined,
	state: EvalState,
): Promise<{ modelRuntime: EvalRuntime; model: EvalModel }> {
	const authPath = join(hostAgentDir, "auth.json");
	const credentials = new InMemoryCredentialStore();
	const storedCredential = readStoredCredential(selection.provider, authPath);
	if (storedCredential) {
		await credentials.modify(
			selection.provider,
			async () => storedCredential,
		);
	}

	const modelRuntime = await ModelHub.create({ credentials });
	const model = modelRuntime.getModel(selection.provider, selection.id);
	if (!model) {
		throw new Error(
			`Eval model not found: ${selection.provider}/${selection.id}`,
		);
	}
	const auth = await modelRuntime.getAuth(model);
	if (!auth) {
		throw new Error(
			`Eval model has no configured authentication: ` +
				`${selection.provider}/${selection.id}`,
		);
	}
	if (!storedCredential && auth.auth.apiKey) {
		await modelRuntime.setRuntimeApiKey(selection.provider, auth.auth.apiKey);
	}
	if (!sandboxIdentity) return { modelRuntime, model };

	await clearIsolatedCredential(agentDir);
	const credentialValue = auth.source ? process.env[auth.source] : undefined;
	if (
		auth.source &&
		/^[A-Z][A-Z0-9_]*$/.test(auth.source) &&
		credentialValue
	) {
		state.hiddenCredentialEnvironment = {
			name: auth.source,
			value: credentialValue,
		};
		delete process.env[auth.source];
	}
	return { modelRuntime, model };
}

// eval session

async function openEvalSession<TOutput extends JsonValue>(
	options:
		| GamaCodingAgentHarnessOptions
		| GamaCodingAgentHarnessWithOutput<TOutput>,
	params: {
		modelRuntime: EvalRuntime;
		model: EvalModel;
		workspace: string;
		root: string;
		extensionFactories: InlineExtension[];
		signal: AbortSignal | undefined;
		setArtifact: HarnessContext["setArtifact"];
	},
	state: EvalState,
): Promise<RunSession> {
	const services = await createAgentSessionServices({
		cwd: params.workspace,
		modelRuntime: params.modelRuntime,
		resourceLoaderOptions: { extensionFactories: params.extensionFactories },
	});
	params.signal?.throwIfAborted();

	state.sessionManager = SessionStore.create(
		params.workspace,
		join(params.root, "sessions"),
	);
	params.setArtifact("runId", state.sessionManager.getSessionId());
	state.session = (
		await createAgentSessionFromServices({
			services,
			sessionManager: state.sessionManager,
			model: params.model,
			thinkingLevel: resolveThinkingLevel(options.thinkingLevel),
			tools: options.tools,
			noTools: options.noTools,
			customTools: options.customTools,
		})
	).session;

	const expectedInlinePaths = new Set(
		params.extensionFactories.map(({ name }) => `<inline:${name}>`),
	);
	const unexpected = state.session.extensionRunner
		.getExtensionPaths()
		.filter((path) => !expectedInlinePaths.has(path));
	if (unexpected.length > 0) {
		throw new Error(
			`Isolated eval loaded unexpected extensions: ${unexpected.join(", ")}`,
		);
	}
	return state.session;
}

// prompt steps

async function runPromptSteps(
	session: RunSession,
	steps: readonly AgentStep[],
	signal: AbortSignal | undefined,
): Promise<string> {
	let response: string | undefined;
	let abortPromise: Promise<void> | undefined;
	const abort = () => {
		abortPromise ??= session.abort();
	};
	signal?.addEventListener("abort", abort, { once: true });
	try {
		for (const step of steps) {
			if (step.type === "reload") {
				await session.reload();
				continue;
			}
			response = await promptAgent(session, step.content, signal);
		}
	} finally {
		signal?.removeEventListener("abort", abort);
		if (abortPromise) await abortPromise;
	}
	if (response === undefined) {
		throw new Error("No prompt steps");
	}
	return response;
}

// run diagnostics

function buildRunDiagnostics(
	session: RunSession,
	model: EvalModel,
	systemPrompt: string,
): GamaRunDiagnostics {
	const stats = session.getSessionStats();
	const hasPricing = [model.cost, ...(model.cost.tiers ?? [])].some((cost) => {
		const { input, output, cacheRead, cacheWrite } = cost;
		if (input > 0) return true;
		if (output > 0) return true;
		if (cacheRead > 0) return true;

		return cacheWrite > 0;
	});

	return {
		events: toTranscriptEvents(session.messages),
		metadata: {
			systemPromptSha256: createHash("sha256")
				.update(systemPrompt)
				.digest("hex"),
		},
		usage: {
			provider: model.provider,
			model: model.id,
			inputTokens: stats.tokens.input,
			outputTokens: stats.tokens.output,
			totalTokens: stats.tokens.total,
			toolCalls: stats.toolCalls,
			metadata: {
				cacheReadTokens: stats.tokens.cacheRead,
				cacheWriteTokens: stats.tokens.cacheWrite,
				...(hasPricing ? { estimatedCostUsd: stats.cost } : {}),
			},
		},
	};
}

// run cleanup

async function cleanupEvalRun(
	state: EvalState,
	paths: EvalPaths,
	restoreEnvironment: () => void,
	setArtifact: HarnessContext["setArtifact"],
): Promise<void> {
	const { sessionManager, session, cleanupErrors } = state;
	if (sessionManager) {
		const sessionPath = sessionManager.getSessionFile();

		if (!sessionPath || !existsSync(sessionPath)) {
			cleanupErrors.push(new Error("No session file"));
		} else {
			await collect(
				() =>
					readFile(sessionPath, "utf8").then((text) =>
						setArtifact(GAMA_SESSION_SNAPSHOT_ARTIFACT, text),
					),
				cleanupErrors,
			);
		}
	}

	await collect(() => session?.dispose(), cleanupErrors);
	await collect(
		() => rm(paths.root, { recursive: true, force: true }),
		cleanupErrors,
	);

	restoreEnvironment();
	if (state.hiddenCredentialEnvironment) {
		process.env[state.hiddenCredentialEnvironment.name] =
			state.hiddenCredentialEnvironment.value;
	}
}

// run failure

function combineRunFailure(
	runError: unknown,
	cleanupErrors: unknown[],
): unknown {
	if (runError !== undefined && cleanupErrors.length > 0) {
		return new AggregateError(
			[runError, ...cleanupErrors],
			"Agent run failed and cleanup also failed",
		);
	}
	if (cleanupErrors.length === 1) return cleanupErrors[0];
	if (cleanupErrors.length > 1) {
		return new AggregateError(cleanupErrors, "Agent cleanup failed");
	}
	return runError;
}

// eval run

async function executeEvalRun<TOutput extends JsonValue>(
	input: GamaCodingAgentInput,
	options:
		| GamaCodingAgentHarnessOptions
		| GamaCodingAgentHarnessWithOutput<TOutput>,
	paths: EvalPaths,
	state: EvalState,
	signal: AbortSignal | undefined,
	setArtifact: HarnessContext["setArtifact"],
): Promise<SimpleHarnessResult<string | TOutput>> {
	const selection = resolveModelSelection(options.model);
	const sandboxIdentity = resolveSandboxIdentity();
	const { modelRuntime, model } = await prepareEvalModel(
		selection,
		getAgentDir(),
		paths.agentDir,
		sandboxIdentity,
		state,
	);

	await Promise.all([
		mkdir(paths.workspace),
		mkdir(paths.agentDir, { recursive: true }),
	]);
	await seedWorkspace(paths.workspace, options.workspaceFiles);

	const transform = createPromptTransform(options.transformSystemPrompt);
	const extensionFactories = transform.extension ? [transform.extension] : [];
	const session = await openEvalSession(
		options,
		{
			modelRuntime,
			model,
			workspace: paths.workspace,
			root: paths.root,
			extensionFactories,
			signal,
			setArtifact,
		},
		state,
	);

	await enterToolSandbox(paths.root, sandboxIdentity);
	const steps: readonly AgentStep[] =
		typeof input === "string" ? [{ type: "prompt", content: input }] : input;
	const response = await runPromptSteps(session, steps, signal);
	const systemPrompt =
		transform.getPrompt() ?? getCurrentSystemPrompt(session.messages);
	const diagnostics = buildRunDiagnostics(session, model, systemPrompt);
	state.runDiagnostics = diagnostics;
	verifySystemPrompt(systemPrompt, options);

	const output =
		"output" in options
			? await options.output({
					response,
					session,
					systemPrompt,
					agentDir: paths.agentDir,
				})
			: response;
	return { output, ...diagnostics };
}

// AGENT RUN -------------------------------------------------------------------

async function runGamaCodingAgent<TOutput extends JsonValue>(
	input: GamaCodingAgentInput,
	signal: AbortSignal | undefined,
	setArtifact: HarnessContext["setArtifact"],
	options:
		| GamaCodingAgentHarnessOptions
		| GamaCodingAgentHarnessWithOutput<TOutput>,
): Promise<SimpleHarnessResult<string | TOutput>> {
	const startedAt = performance.now();
	signal?.throwIfAborted();
	const paths = await createEvalPaths();
	const state: EvalState = { cleanupErrors: [] };
	const restoreEnvironment = applyIsolatedEnvironment(
		paths.isolatedHome,
		paths.agentDir,
	);
	let result: SimpleHarnessResult<string | TOutput> | undefined;
	let runError: unknown;

	try {
		result = await executeEvalRun(
			input,
			options,
			paths,
			state,
			signal,
			setArtifact,
		);
	} catch (error) {
		runError = error;
	} finally {
		await cleanupEvalRun(state, paths, restoreEnvironment, setArtifact);
	}

	const failure = combineRunFailure(runError, state.cleanupErrors);
	if (failure !== undefined) {
		if (state.runDiagnostics) {
			const partialRun = normalizeHarnessRun(input, {
				...state.runDiagnostics,
				errors: [failure],
				timings: { totalMs: performance.now() - startedAt },
			});
			throw attachHarnessRunToError(failure, partialRun);
		}
		throw failure;
	}
	if (!result) throw new Error("No eval result");
	return { ...result, timings: { totalMs: performance.now() - startedAt } };
}

// HARNESS ---------------------------------------------------------------------

export function createGamaCodingAgentHarness<TOutput extends JsonValue>(
	options: GamaCodingAgentHarnessWithOutput<TOutput>,
): Harness<GamaCodingAgentInput, TOutput>;

export function createGamaCodingAgentHarness(
	options?: GamaCodingAgentHarnessOptions,
): Harness<GamaCodingAgentInput, string>;

export function createGamaCodingAgentHarness<TOutput extends JsonValue>(
	options:
		| GamaCodingAgentHarnessOptions
		| GamaCodingAgentHarnessWithOutput<TOutput> = {},
): Harness<GamaCodingAgentInput, string | TOutput> {
	return createHarness<GamaCodingAgentInput, string | TOutput>({
		name: options.name ?? "gama-harness",
		run: ({ input, signal, setArtifact }) =>
			runGamaCodingAgent(input, signal, setArtifact, options),
	});
}

// CONSTANTS -------------------------------------------------------------------

export const DOCUMENTATION_EVAL_TOOLS = [
	"read",
	"write",
	"edit",
	"grep",
	"find",
	"ls",
] as const;

// DOCUMENTATION ---------------------------------------------------------------

export function resolveDocumentationVariant(
	value: string | undefined = process.env[ENV_VARIANT],
): DocumentationVariant {
	if (value === "without_docs" || value === "with_docs") return value;
	throw new TypeError(
		'GAMA_EVAL_VARIANT must be "without_docs" or "with_docs"',
	);
}

// gama documentation

export function excludeGamaDocumentation(defaultPrompt: string): string {
	const documentationStartMarker = "\n<docs>\n";
	const documentationEndMarker = "\n</docs>";
	const documentationStart = defaultPrompt.indexOf(documentationStartMarker);
	if (documentationStart === -1) throw new Error("Missing docs section");
	const documentationEnd = defaultPrompt.indexOf(
		documentationEndMarker,
		documentationStart,
	);
	if (documentationEnd === -1) throw new Error("Incomplete docs section");
	const cwdStart = defaultPrompt.lastIndexOf("\n<cwd>\n");
	if (cwdStart < documentationEnd) throw new Error("Missing cwd section");
	return (
		defaultPrompt.slice(0, documentationStart) +
		defaultPrompt.slice(documentationEnd + documentationEndMarker.length)
	);
}

// eval harness

export function createGamaDocumentationEvalHarness<TOutput extends JsonValue>(
	options: DocumentationHarnessWithOutput<TOutput>,
): Harness<GamaCodingAgentInput, TOutput>;

export function createGamaDocumentationEvalHarness(
	options?: DocumentationHarnessOptions,
): Harness<GamaCodingAgentInput, string>;

export function createGamaDocumentationEvalHarness<TOutput extends JsonValue>(
	options:
		| DocumentationHarnessOptions
		| DocumentationHarnessWithOutput<TOutput> = {},
) {
	if (process.env[ENV_CONTAINER] !== "1" || !resolveSandboxIdentity()) {
		throw new Error("Container sandbox required");
	}
	const variant = resolveDocumentationVariant();
	return createGamaCodingAgentHarness({
		...options,
		name: variant,
		tools: options.tools ?? [...DOCUMENTATION_EVAL_TOOLS],
		...(variant === "without_docs"
			? { transformSystemPrompt: excludeGamaDocumentation }
			: {}),
		expectedGamaDocumentation: variant === "with_docs",
	});
}
