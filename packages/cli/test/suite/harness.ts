// HARNESS ---------------------------------------------------------------------

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage, AgentTool } from "@huranth/gama-agent-core";
import { Runner } from "@huranth/gama-agent-core";
import type {
	FauxModelDefinition,
	FauxProviderRegistration,
	FauxResponseStep,
	Model,
	ToolResultMessage,
} from "@huranth/gama-ai/compat";
import { registerFauxProvider, streamSimple } from "@huranth/gama-ai/compat";
import type {
	ExtensionUIContext,
	PluginHost,
} from "../../src/core/ext/index.ts";
import { convertToLlm } from "../../src/core/msg.ts";
import {
	RunSession,
	type SessionEvent,
} from "../../src/core/session/session.ts";
import { SessionStore } from "../../src/core/sessions.ts";
import type { Settings } from "../../src/core/settings.ts";
import { SettingsStore } from "../../src/core/settings.ts";
import { AuthStorage } from "../../src/core/vault.ts";
import type { InlineExtension, ResourceLoader } from "../../src/index.ts";
import { theme } from "../../src/term/theme/theme.ts";
import {
	createInMemoryModelRegistry,
	createModelRegistry,
	getModelRuntime,
} from "../model-run-test-utils.ts";
import {
	type CreateTestExtensionsResultInput,
	createTestExtensionsResult,
	createTestResourceLoader,
} from "../test-helpers.ts";

// TYPES -----------------------------------------------------------------------

type MessageTextPart = { type: "text"; text: string };

// message text

export function getMessageText(message: unknown): string {
	if (!message || typeof message !== "object" || !("content" in message)) {
		return "";
	}
	const content = (
		message as { content?: string | Array<{ type: string; text?: string }> }
	).content;
	if (content === undefined) {
		return "";
	}
	if (typeof content === "string") {
		return content;
	}
	return content
		.filter((part): part is MessageTextPart => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}

// user texts

export function getUserTexts(harness: Harness): string[] {
	return harness.session.messages
		.filter((message) => message.role === "user")
		.map((message) => getMessageText(message));
}

// assistant texts

export function getAssistantTexts(harness: Harness): string[] {
	return harness.session.messages
		.filter((message) => message.role === "assistant")
		.map((message) => getMessageText(message));
}

// tool result

export function getToolResult(
	harness: Harness,
	toolName: string,
): ToolResultMessage {
	const result = harness.session.messages.findLast(
		(message): message is ToolResultMessage =>
			message.role === "toolResult" && message.toolName === toolName,
	);
	if (!result) throw new Error(`No ${toolName} tool result`);
	return result;
}

// ui context

export function createTestUiContext(
	overrides: Partial<ExtensionUIContext> = {},
): ExtensionUIContext {
	return {
		select: async () => undefined,
		confirm: async () => false,
		input: async () => undefined,
		notify: () => {},
		onTerminalInput: () => () => {},
		setStatus: () => {},
		setWorkingMessage: () => {},
		setWorkingVisible: () => {},
		setWorkingIndicator: () => {},
		setHiddenThinkingLabel: () => {},
		setWidget: () => {},
		setFooter: () => {},
		setHeader: () => {},
		setTitle: () => {},
		custom: async <T>() => undefined as T,
		pasteToEditor: () => {},
		setEditorText: () => {},
		getEditorText: () => "",
		editor: async () => undefined,
		addAutocompleteProvider: () => {},
		setEditorComponent: () => {},
		getEditorComponent: () => undefined,
		get theme() {
			return theme;
		},
		getAllThemes: () => [],
		getTheme: () => undefined,
		setTheme: () => ({
			success: false,
			error: "Theme switching not available in tests",
		}),
		getToolsExpanded: () => false,
		setToolsExpanded: () => {},
		...overrides,
	};
}

// harness options

export interface HarnessOptions {
	models?: FauxModelDefinition[];
	settings?: Partial<Settings>;
	tools?: AgentTool[];
	initialActiveToolNames?: string[];
	allowedToolNames?: string[];
	excludedToolNames?: string[];
	resourceLoader?: ResourceLoader;
	extensionFactories?: Array<
		InlineExtension | CreateTestExtensionsResultInput
	>;
	withConfiguredAuth?: boolean;
	modelsJson?: Record<string, unknown>;
	sessionManager?: SessionStore;
}

// harness

export interface Harness {
	session: RunSession;
	sessionManager: SessionStore;
	settingsManager: SettingsStore;
	authStorage: AuthStorage;
	faux: FauxProviderRegistration;
	models: [Model<string>, ...Model<string>[]];
	getModel(): Model<string>;
	getModel(modelId: string): Model<string> | undefined;
	setResponses: (responses: FauxResponseStep[]) => void;
	appendResponses: (responses: FauxResponseStep[]) => void;
	getPendingResponseCount: () => number;
	events: SessionEvent[];
	eventsOfType<T extends SessionEvent["type"]>(
		type: T,
	): Extract<SessionEvent, { type: T }>[];
	tempDir: string;
	cleanup: () => void;
}

// temp dir

function createTempDir(): string {
	const tempDir = join(
		tmpdir(),
		`gama-suite-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	);
	mkdirSync(tempDir, { recursive: true });
	return tempDir;
}

// create harness

export async function createHarness(
	options: HarnessOptions = {},
): Promise<Harness> {
	const tempDir = createTempDir();
	const fauxProvider: FauxProviderRegistration = registerFauxProvider({
		models: options.models,
	});
	fauxProvider.setResponses([]);
	const model = fauxProvider.getModel();
	const toolMap = options.tools
		? Object.fromEntries(options.tools.map((tool) => [tool.name, tool]))
		: undefined;
	const withConfiguredAuth = options.withConfiguredAuth ?? true;
	const extensionRunnerRef: { current?: PluginHost } = {};

	const sessionManager = options.sessionManager ?? SessionStore.inMemory();
	const settingsManager = SettingsStore.inMemory(options.settings);

	const authStorage = AuthStorage.inMemory();
	if (withConfiguredAuth) {
		await authStorage.modify(model.provider, async () => ({
			type: "api_key",
			key: "faux-key",
		}));
	}
	const modelsPath =
		options.modelsJson === undefined
			? undefined
			: join(tempDir, "models.json");
	if (modelsPath)
		writeFileSync(modelsPath, JSON.stringify(options.modelsJson));
	const modelRegistry = modelsPath
		? await createModelRegistry(authStorage, modelsPath)
		: await createInMemoryModelRegistry(authStorage);
	if (withConfiguredAuth) {
		modelRegistry.registerProvider(model.provider, {
			baseUrl: model.baseUrl,
			apiKey: "faux-key",
			api: fauxProvider.api,
			models: fauxProvider.models.map((registeredModel) => ({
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
	}

	const agent = new Runner({
		getApiKey: () => (withConfiguredAuth ? "faux-key" : undefined),
		streamFn: streamSimple,
		initialState: {
			model,
			systemPrompt: "",
			tools: [],
		},
		convertToLlm,
		onPayload: async (payload) => {
			const runner = extensionRunnerRef.current;
			if (!runner?.hasHandlers("before_provider_request")) {
				return payload;
			}
			return runner.emitBeforeProviderRequest(payload);
		},
		onResponse: async (response) => {
			const runner = extensionRunnerRef.current;
			if (!runner?.hasHandlers("after_provider_response")) {
				return;
			}
			await runner.emit({
				type: "after_provider_response",
				status: response.status,
				headers: response.headers,
			});
		},
		transformContext: async (messages: AgentMessage[]) => {
			const runner = extensionRunnerRef.current;
			if (!runner) return messages;
			return runner.emitContext(messages);
		},
	});
	const extensionsResult = options.extensionFactories
		? await createTestExtensionsResult(options.extensionFactories, tempDir)
		: undefined;
	const resourceLoader =
		options.resourceLoader ??
		createTestResourceLoader(
			extensionsResult ? { extensionsResult } : undefined,
		);

	const session = new RunSession({
		agent,
		sessionManager,
		settingsManager,
		cwd: tempDir,
		modelRuntime: getModelRuntime(modelRegistry),
		resourceLoader,
		baseToolsOverride: toolMap,
		initialActiveToolNames: options.initialActiveToolNames,
		allowedToolNames: options.allowedToolNames,
		excludedToolNames: options.excludedToolNames,
		extensionRunnerRef,
	});

	const events: SessionEvent[] = [];
	session.subscribe((event) => {
		events.push(event);
	});

	return {
		session,
		sessionManager,
		settingsManager,
		authStorage,
		faux: fauxProvider,
		models: fauxProvider.models,
		getModel: fauxProvider.getModel,
		setResponses: fauxProvider.setResponses,
		appendResponses: fauxProvider.appendResponses,
		getPendingResponseCount: fauxProvider.getPendingResponseCount,
		events,
		eventsOfType<T extends SessionEvent["type"]>(type: T) {
			return events.filter(
				(event): event is Extract<SessionEvent, { type: T }> =>
					event.type === type,
			);
		},
		tempDir,
		cleanup() {
			session.dispose();
			fauxProvider.unregister();
			if (existsSync(tempDir)) {
				rmSync(tempDir, { recursive: true });
			}
		},
	};
}
