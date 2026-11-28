// TEST HELPERS ----------------------------------------------------------------

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Runner } from "@huranth/gama-agent-core";
import {
	registerFauxProvider,
	streamSimple,
	type Usage,
} from "@huranth/gama-ai/compat";
import type { Container } from "@huranth/gama-tui";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { createEventBus } from "../src/core/event-bus.ts";
import type {
	Extension,
	ExtensionFactory,
	InlineExtension,
	LoadExtensionsResult,
} from "../src/core/ext/index.ts";
import {
	createExtensionRuntime,
	loadExtensionFromFactory,
} from "../src/core/ext/loader.ts";
import type { ResourceLoader } from "../src/core/resource-loader.ts";
import { RunSession } from "../src/core/session/session.ts";
import { SessionStore } from "../src/core/sessions.ts";
import { SettingsStore } from "../src/core/settings.ts";
import { AuthStorage } from "../src/core/vault.ts";
import { createCodingTools } from "../src/index.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import {
	createModelRegistry,
	getModelRuntime,
} from "./model-run-test-utils.ts";

// CONSTANTS -------------------------------------------------------------------

const AUTH_PATH =
	process.env.GAMA_TEST_AUTH_FILE ??
	join(homedir(), ".gama", "agent", "auth.json");

// TYPES -----------------------------------------------------------------------

type ApiKeyCredential = {
	type: "api_key";
	key: string;
};

// auth credential

type AuthCredential = ApiKeyCredential;

// storage data

type AuthStorageData = Record<string, AuthCredential>;

// auth storage

function loadAuthStorage(): AuthStorageData {
	if (!existsSync(AUTH_PATH)) {
		return {};
	}
	try {
		const content = readFileSync(AUTH_PATH, "utf-8");
		return JSON.parse(content);
	} catch {
		return {};
	}
}

// api key

export async function resolveApiKey(
	provider: string,
): Promise<string | undefined> {
	const storage = loadAuthStorage();
	const entry = storage[provider];

	if (!entry) return undefined;

	if (entry.type === "api_key") {
		return entry.key;
	}

	return undefined;
}

// temp session

export function createTempFile(prefix: string): {
	file: string;
	dir: string;
} {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	const file = join(dir, "session.jsonl");
	writeFileSync(file, "\n");
	return { file, dir };
}

// user msg

export function userMsg(text: string) {
	return { role: "user" as const, content: text, timestamp: Date.now() };
}

// assistant msg

export function assistantMsg(text: string) {
	return {
		role: "assistant" as const,
		content: [{ type: "text" as const, text }],
		api: "anthropic-messages" as const,
		provider: "anthropic",
		model: "test",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop" as const,
		timestamp: Date.now(),
	};
}

// file roles

export function readSessionFileRoles(file: string): string[] {
	return readFileSync(file, "utf-8")
		.trim()
		.split("\n")
		.map((line) => {
			const record = JSON.parse(line);
			return record.message?.role ?? record.type;
		});
}

// session options

export interface TestSessionOptions {
	inMemory?: boolean;
	systemPrompt?: string;
	settingsOverrides?: Record<string, unknown>;
	fauxOptions?: Parameters<typeof registerFauxProvider>[0];
}

// session context

export interface TestSessionContext {
	session: RunSession;
	sessionManager: SessionStore;
	tempDir: string;
	faux: ReturnType<typeof registerFauxProvider>;
	cleanup: () => void;
}

// result input

export interface CreateTestExtensionsResultInput {
	factory: ExtensionFactory;
	path?: string;
}

// extension input

type TestExtensionInput = InlineExtension | CreateTestExtensionsResultInput;

// extensions result

export async function createTestExtensionsResult(
	inputs: TestExtensionInput[],
	cwd = process.cwd(),
): Promise<LoadExtensionsResult> {
	const runtime = createExtensionRuntime();
	const eventBus = createEventBus();
	const extensions: Extension[] = [];

	for (const [index, input] of inputs.entries()) {
		const isObject = typeof input !== "function";
		const hasName = isObject && "name" in input;
		const hasPath =
			isObject &&
			"path" in input &&
			typeof input.path === "string" &&
			input.path !== "";
		const factory = isObject ? input.factory : input;
		const extensionPath = hasName
			? `<inline:${input.name}>`
			: hasPath
				? input.path
				: `<inline:${index + 1}>`;

		extensions.push(
			await loadExtensionFromFactory(
				factory,
				cwd,
				eventBus,
				runtime,
				extensionPath,
			),
		);
	}

	return {
		extensions,
		errors: [],
		runtime,
	};
}

// loader options

export interface CreateTestResourceLoaderOptions {
	extensionsResult?: LoadExtensionsResult;
}

// deferred

export function deferred(): {
	promise: Promise<void>;
	resolve: () => void;
} {
	let resolve: (() => void) | undefined;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});

	return { promise, resolve: () => resolve?.() };
}

// create usage

export function usage(partial: Partial<Usage> = {}): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		...partial,
	};
}

// cost usage

export function usageWithCost(input: number, cost: number): Usage {
	const base = usage();
	return {
		...base,
		input,
		totalTokens: input,
		cost: { ...base.cost, input: cost, total: cost },
	};
}

// usage total

export function createUsage(totalTokens: number): Usage {
	return usage({ input: totalTokens, totalTokens });
}

// json response

export function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { "content-type": "application/json" },
	});
}

// agent dir

export function withAgentDir(agentDir: string, fn: () => void): void {
	const previousAgentDir = process.env[ENV_AGENT_DIR];
	process.env[ENV_AGENT_DIR] = agentDir;
	try {
		fn();
	} finally {
		if (previousAgentDir === undefined) {
			delete process.env[ENV_AGENT_DIR];
		} else {
			process.env[ENV_AGENT_DIR] = previousAgentDir;
		}
	}
}

// stdout tty

export function setStdoutIsTTY(value: boolean): void {
	Object.defineProperty(process.stdout, "isTTY", {
		configurable: true,
		value,
	});
}

// flush promises

export async function flushPromises(): Promise<void> {
	await new Promise<void>((resolve) => {
		setImmediate(resolve);
	});
}

// text output

export function getTextOutput(result: {
	content?: Array<{ type: string; text?: string }>;
}): string {
	return (
		result.content
			?.filter((block) => block.type === "text")
			.map((block) => block.text ?? "")
			.join("\n") ?? ""
	);
}

// render container

export function renderContainer(container: Container): string {
	const text = container.children
		.flatMap((child) => child.render(120))
		.join("\n");

	return stripAnsi(text);
}

// resource loader

export function createTestResourceLoader(
	options: CreateTestResourceLoaderOptions = {},
): ResourceLoader {
	const extensionsResult = options.extensionsResult ?? {
		extensions: [],
		errors: [],
		runtime: createExtensionRuntime(),
	};

	return {
		getExtensions: () => extensionsResult,
		getSkills: () => ({ skills: [], diagnostics: [] }),
		getPrompts: () => ({ prompts: [], diagnostics: [] }),
		getThemes: () => ({ themes: [], diagnostics: [] }),
		getAgentsFiles: () => ({ agentsFiles: [] }),
		getSystemPrompt: () => undefined,
		getSystemPromptSource: () => undefined,
		getAppendSystemPrompt: () => [],
		getAppendSystemPromptSources: () => [],
		extendResources: () => {},
		reload: async () => {},
	};
}

// test session

export async function createTestSession(
	options: TestSessionOptions = {},
): Promise<TestSessionContext> {
	const tempDir = join(
		tmpdir(),
		`gama-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	);
	mkdirSync(tempDir, { recursive: true });

	const faux = registerFauxProvider(options.fauxOptions);
	const model = faux.getModel();
	const agent = new Runner({
		getApiKey: () => "faux-key",
		initialState: {
			model,
			systemPrompt:
				options.systemPrompt ??
				"You are a helpful assistant. Be extremely concise.",
			tools: createCodingTools(process.cwd()),
		},
		streamFn: streamSimple,
	});

	const sessionManager = options.inMemory
		? SessionStore.inMemory()
		: SessionStore.create(tempDir);
	const settingsManager = SettingsStore.create(tempDir, tempDir);

	if (options.settingsOverrides) {
		settingsManager.applyOverrides(options.settingsOverrides);
	}

	const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
	await authStorage.modify(model.provider, async () => ({
		type: "api_key",
		key: "faux-key",
	}));
	const modelRegistry = await createModelRegistry(authStorage, tempDir);
	modelRegistry.registerProvider(model.provider, {
		baseUrl: model.baseUrl,
		apiKey: "faux-key",
		api: faux.api,
		models: faux.models.map((registeredModel) => ({
			id: registeredModel.id,
			name: registeredModel.name,
			api: registeredModel.api,
			reasoning: registeredModel.reasoning,
			input: registeredModel.input,
			inputLimits: registeredModel.inputLimits,
			cost: registeredModel.cost,
			contextWindow: registeredModel.contextWindow,
			maxTokens: registeredModel.maxTokens,
			baseUrl: registeredModel.baseUrl,
		})),
	});

	const session = new RunSession({
		agent,
		sessionManager,
		settingsManager,
		cwd: tempDir,
		modelRuntime: getModelRuntime(modelRegistry),
		resourceLoader: createTestResourceLoader(),
	});

	session.subscribe(() => {});

	const cleanup = () => {
		session.dispose();
		faux.unregister();
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true });
		}
	};

	return { session, sessionManager, tempDir, cleanup, faux };
}
