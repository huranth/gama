// SERVER ----------------------------------------------------------------------

import * as crypto from "node:crypto";
import type {
	ExtensionUIContext,
	ExtensionUIDialogOptions,
	ExtensionWidgetOptions,
	WorkingIndicatorOptions,
} from "../core/ext/index.ts";
import {
	flushRawStdout,
	takeOverStdout,
	waitForRawStdoutBackpressure,
	writeRawStdout,
} from "../core/output-guard.ts";
import type { SessionRuntime } from "../core/session/runtime.ts";
import { toJsonEvent } from "../json-event.ts";
import { type Theme, theme } from "../term/theme/theme.ts";
import { disposeWithTimeout } from "../utils/dispose.ts";
import { errorMessage } from "../utils/errors.ts";
import { isRecord } from "../utils/json.ts";
import { registerSignalHandlers as registerProcessSignalHandlers } from "../utils/signals.ts";
import { attachJsonlLineReader, serializeJsonLine } from "./jsonl.ts";
import type {
	RpcCommand,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcResponse,
	RpcSessionState,
	RpcSlashCommand,
} from "./types.ts";

// API -------------------------------------------------------------------------

export type {
	RpcCommand,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcResponse,
	RpcSessionState,
} from "./types.ts";

// CONSTANTS -------------------------------------------------------------------

const EOF_DRAIN_TIMEOUT_MS = 30_000;

const DEFAULT_EXTENSION_UI_TIMEOUT_MS = 5 * 60 * 1000;

const EDITOR_TIMEOUT_MS = 60_000;

// GUARDS ----------------------------------------------------------------------

function isAbortCommand(line: string): boolean {
	try {
		const parsed = JSON.parse(line) as { type?: unknown };
		return parsed?.type === "abort" || parsed?.type === "abort_bash";
	} catch {
		return false;
	}
}

// RPC LOOP --------------------------------------------------------------------

export async function runRpcMode(runtimeHost: SessionRuntime): Promise<never> {
	takeOverStdout();
	let session = runtimeHost.session;
	let unsubscribe: (() => void) | undefined;
	let unsubscribeBackpressure: (() => void) | undefined;

	const output = (obj: RpcResponse | RpcExtensionUIRequest | object) => {
		writeRawStdout(serializeJsonLine(obj));
	};

	const success = <T extends RpcCommand["type"]>(
		id: string | undefined,
		command: T,
		data?: object | null,
	): RpcResponse => {
		if (data === undefined) {
			return { id, type: "response", command, success: true } as RpcResponse;
		}
		return {
			id,
			type: "response",
			command,
			success: true,
			data,
		} as RpcResponse;
	};

	const error = (
		id: string | undefined,
		command: string,
		message: string,
	): RpcResponse => {
		return { id, type: "response", command, success: false, error: message };
	};

	const pendingExtensionRequests = new Map<
		string,
		{
			resolve: (value: RpcExtensionUIResponse) => void;
			reject: (error: Error) => void;
		}
	>();

	const rejectPendingRequests = (reason: string): void => {
		for (const [id, pending] of [...pendingExtensionRequests]) {
			pendingExtensionRequests.delete(id);
			pending.reject(new Error(reason));
		}
	};

	let shutdownRequested = false;
	let shuttingDown = false;

	const signalCleanupHandlers: Array<() => void> = [];

	const inFlight = new Set<Promise<unknown>>();
	const track = (work: Promise<unknown>): void => {
		const settled = work
			.catch(() => {
				// errors reported
			})
			.finally(() => inFlight.delete(settled));
		inFlight.add(settled);
	};

	function createDialogPromise<T>(
		opts: ExtensionUIDialogOptions | undefined,
		defaultValue: T,
		request: Record<string, unknown>,
		parseResponse: (response: RpcExtensionUIResponse) => T,
	): Promise<T> {
		if (opts?.signal?.aborted) return Promise.resolve(defaultValue);

		const timeoutMs = opts?.timeout ?? DEFAULT_EXTENSION_UI_TIMEOUT_MS;
		const id = crypto.randomUUID();
		return new Promise((resolve, reject) => {
			let timeoutId: ReturnType<typeof setTimeout> | undefined;

			const cleanup = () => {
				if (timeoutId) clearTimeout(timeoutId);
				opts?.signal?.removeEventListener("abort", onAbort);
				pendingExtensionRequests.delete(id);
			};

			const onAbort = () => {
				cleanup();
				resolve(defaultValue);
			};
			opts?.signal?.addEventListener("abort", onAbort, { once: true });

			timeoutId = setTimeout(() => {
				cleanup();
				resolve(defaultValue);
			}, timeoutMs);

			pendingExtensionRequests.set(id, {
				resolve: (response: RpcExtensionUIResponse) => {
					cleanup();
					resolve(parseResponse(response));
				},
				reject: (failure: Error) => {
					cleanup();
					reject(failure);
				},
			});
			output({
				type: "extension_ui_request",
				id,
				...request,
				timeout: timeoutMs,
			} as RpcExtensionUIRequest);
		});
	}

	const createValueRequest = (
		opts: ExtensionUIDialogOptions | undefined,
		request: Record<string, unknown>,
	): Promise<string | undefined> =>
		createDialogPromise(opts, undefined, request, (r) => {
			if ("cancelled" in r && r.cancelled) return undefined;
			return "value" in r && typeof r.value === "string"
				? r.value
				: undefined;
		});

	const createExtensionUIContext = (): ExtensionUIContext => ({
		select: (title, options, opts) =>
			createValueRequest(opts, {
				method: "select",
				title,
				options,
				timeout: opts?.timeout,
			}),

		confirm: (title, message, opts) =>
			createDialogPromise(
				opts,
				false,
				{ method: "confirm", title, message, timeout: opts?.timeout },
				(r) =>
					"cancelled" in r && r.cancelled
						? false
						: "confirmed" in r
							? r.confirmed
							: false,
			),

		input: (title, placeholder, opts) =>
			createValueRequest(opts, {
				method: "input",
				title,
				placeholder,
				timeout: opts?.timeout,
			}),

		notify(message: string, type?: "info" | "warning" | "error"): void {
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "notify",
				message,
				notifyType: type,
			} as RpcExtensionUIRequest);
		},

		onTerminalInput(): () => void {
			return () => {};
		},

		setStatus(key: string, text: string | undefined): void {
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "setStatus",
				statusKey: key,
				statusText: text,
			} as RpcExtensionUIRequest);
		},

		setWorkingMessage(_message?: string): void {},

		setWorkingVisible(_visible: boolean): void {},

		setWorkingIndicator(_options?: WorkingIndicatorOptions): void {},

		setHiddenThinkingLabel(_label?: string): void {},

		setWidget(
			key: string,
			content: unknown,
			options?: ExtensionWidgetOptions,
		): void {
			if (content === undefined || Array.isArray(content)) {
				output({
					type: "extension_ui_request",
					id: crypto.randomUUID(),
					method: "setWidget",
					widgetKey: key,
					widgetLines: content as string[] | undefined,
					widgetPlacement: options?.placement,
				} as RpcExtensionUIRequest);
			}
		},

		setFooter(_factory: unknown): void {},

		setHeader(_factory: unknown): void {},

		setTitle(title: string): void {
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "setTitle",
				title,
			} as RpcExtensionUIRequest);
		},

		async custom() {
			return undefined as never;
		},

		pasteToEditor(text: string): void {
			this.setEditorText(text);
		},

		setEditorText(text: string): void {
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "set_editor_text",
				text,
			} as RpcExtensionUIRequest);
		},

		getEditorText(): string {
			return "";
		},

		async editor(
			title: string,
			prefill?: string,
		): Promise<string | undefined> {
			const id = crypto.randomUUID();
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					pendingExtensionRequests.delete(id);
					reject(new Error("Dialog timeout"));
				}, EDITOR_TIMEOUT_MS);
				pendingExtensionRequests.set(id, {
					resolve: (response: RpcExtensionUIResponse) => {
						clearTimeout(timer);
						pendingExtensionRequests.delete(id);
						if ("cancelled" in response && response.cancelled) {
							resolve(undefined);
						} else if ("value" in response) {
							resolve(response.value);
						} else {
							resolve(undefined);
						}
					},
					reject: (failure: Error) => {
						clearTimeout(timer);
						pendingExtensionRequests.delete(id);
						reject(failure);
					},
				});
				output({
					type: "extension_ui_request",
					id,
					method: "editor",
					title,
					prefill,
				} as RpcExtensionUIRequest);
			});
		},

		addAutocompleteProvider(): void {},

		setEditorComponent(): void {},

		getEditorComponent() {
			return undefined;
		},

		get theme() {
			return theme;
		},

		getAllThemes() {
			return [];
		},

		getTheme(_name: string) {
			return undefined;
		},

		setTheme(_theme: string | Theme) {
			return { success: false, error: "Theme unsupported" };
		},

		getToolsExpanded() {
			return false;
		},

		setToolsExpanded(_expanded: boolean) {},
	});

	const rebindSession = async (): Promise<void> => {
		session = runtimeHost.session;
		await session.bindExtensions({
			uiContext: createExtensionUIContext(),
			mode: "rpc",
			commandContextActions: {
				waitForIdle: () => session.waitForIdle(),
				newSession: async (options) => runtimeHost.newSession(options),
				fork: async (entryId, forkOptions) => {
					const result = await runtimeHost.fork(entryId, forkOptions);
					return { cancelled: result.cancelled };
				},
				navigateTree: async (targetId, options) => {
					const result = await session.navigateTree(targetId, {
						summarize: options?.summarize,
						customInstructions: options?.customInstructions,
						replaceInstructions: options?.replaceInstructions,
						label: options?.label,
					});
					return { cancelled: result.cancelled };
				},
				switchSession: async (sessionPath, options) => {
					return runtimeHost.switchSession(sessionPath, options);
				},
				reload: async () => {
					await session.reload();
				},
			},
			shutdownHandler: () => {
				shutdownRequested = true;
			},
			onError: (err) => {
				output({
					type: "extension_error",
					extensionPath: err.extensionPath,
					event: err.event,
					error: err.error,
				});
			},
		});

		unsubscribe?.();
		unsubscribeBackpressure?.();
		unsubscribe = session.subscribe((event) => {
			output(toJsonEvent(event));
			if (event.type === "agent_settled") {
				void checkShutdownRequested();
			}
		});
		unsubscribeBackpressure = session.agent.subscribe(async () => {
			await waitForRawStdoutBackpressure();
		});
	};

	runtimeHost.setRebindSession(async () => {
		await rebindSession();
	});

	await rebindSession();
	registerProcessSignalHandlers(
		(code) => void shutdown(code),
		signalCleanupHandlers,
	);

	const handleCommand = async (
		command: RpcCommand,
	): Promise<RpcResponse | undefined> => {
		const id = command.id;

		switch (command.type) {
			case "prompt": {
				let replied = false;

				track(
					session
						.prompt(command.message, {
							images: command.images,
							streamingBehavior: command.streamingBehavior,
							source: "rpc",
							preflightResult: (disposition) => {
								replied = true;
								output(success(id, "prompt", { disposition }));
							},
						})
						.catch((e) => {
							output(error(id, "prompt", errorMessage(e)));
							if (replied) {
								output({ type: "agent_settled" });
							}
						}),
				);
				return undefined;
			}

			case "steer": {
				const disposition = await session.steer(
					command.message,
					command.images,
					{
						source: "rpc",
					},
				);
				return success(id, "steer", { disposition });
			}

			case "follow_up": {
				const disposition = await session.followUp(
					command.message,
					command.images,
					{
						source: "rpc",
					},
				);
				return success(id, "follow_up", { disposition });
			}

			case "abort": {
				await session.abort();
				return success(id, "abort");
			}

			case "clear_queue": {
				return success(id, "clear_queue", session.clearQueue());
			}

			case "new_session": {
				const options = command.parentSession
					? { parentSession: command.parentSession }
					: undefined;
				const result = await runtimeHost.newSession(options);
				return success(id, "new_session", result);
			}

			case "get_state": {
				const state: RpcSessionState = {
					model: session.model,
					thinkingLevel: session.thinkingLevel,
					isStreaming: session.isStreaming,
					isCompacting: session.isCompacting,
					steeringMode: session.steeringMode,
					followUpMode: session.followUpMode,
					sessionFile: session.sessionFile,
					sessionId: session.sessionId,
					sessionName: session.sessionName,
					autoCompactionEnabled: session.autoCompactionEnabled,
					messageCount: session.messages.length,
					pendingMessageCount: session.pendingMessageCount,
				};
				return success(id, "get_state", state);
			}

			case "set_model": {
				const models = session.modelRuntime.getAvailableSnapshot();
				const model = models.find(
					(m) =>
						m.provider === command.provider && m.id === command.modelId,
				);
				if (!model) {
					return error(
						id,
						"set_model",
						`Model not found: ${command.provider}/${command.modelId}`,
					);
				}
				await session.setModel(model);
				return success(id, "set_model", model);
			}

			case "cycle_model": {
				const result = await session.cycleModel();
				if (!result) {
					return success(id, "cycle_model", null);
				}
				return success(id, "cycle_model", result);
			}

			case "get_available_models": {
				const models = session.modelRuntime.getAvailableSnapshot();
				return success(id, "get_available_models", { models });
			}

			case "set_thinking_level": {
				session.setThinkingLevel(command.level);
				return success(id, "set_thinking_level");
			}

			case "cycle_thinking_level": {
				const level = session.cycleThinkingLevel();
				if (!level) {
					return success(id, "cycle_thinking_level", null);
				}
				return success(id, "cycle_thinking_level", { level });
			}

			case "get_available_thinking_levels": {
				const levels = session.getAvailableThinkingLevels();
				return success(id, "get_available_thinking_levels", { levels });
			}

			case "set_steering_mode": {
				session.setSteeringMode(command.mode);
				return success(id, "set_steering_mode");
			}

			case "set_follow_up_mode": {
				session.setFollowUpMode(command.mode);
				return success(id, "set_follow_up_mode");
			}

			case "compact": {
				const result = await session.compact(command.customInstructions);
				return success(id, "compact", result);
			}

			case "set_auto_compaction": {
				session.setAutoCompactionEnabled(command.enabled);
				return success(id, "set_auto_compaction");
			}

			case "set_auto_retry": {
				session.setAutoRetryEnabled(command.enabled);
				return success(id, "set_auto_retry");
			}

			case "abort_retry": {
				session.abortRetry();
				return success(id, "abort_retry");
			}

			case "bash": {
				const eventResult = await session.extensionRunner.emitUserBash({
					type: "user_bash",
					command: command.command,
					excludeFromContext: command.excludeFromContext ?? false,
					cwd: session.sessionManager.getCwd(),
				});

				if (eventResult?.result) {
					session.recordBashResult(command.command, eventResult.result, {
						excludeFromContext: command.excludeFromContext,
					});
					return success(id, "bash", eventResult.result);
				}

				const result = await session.executeBash(
					command.command,
					undefined,
					{
						excludeFromContext: command.excludeFromContext,
						id,
						operations: eventResult?.operations,
					},
				);
				return success(id, "bash", result);
			}

			case "abort_bash": {
				session.abortBash();
				return success(id, "abort_bash");
			}

			case "get_session_stats": {
				const stats = session.getSessionStats();
				return success(id, "get_session_stats", stats);
			}

			case "export_html": {
				const path = await session.exportToHtml(command.outputPath);
				return success(id, "export_html", { path });
			}

			case "switch_session": {
				const result = await runtimeHost.switchSession(command.sessionPath);
				return success(id, "switch_session", result);
			}

			case "fork": {
				const result = await runtimeHost.fork(command.entryId);
				return success(id, "fork", {
					text: result.selectedText ?? "",
					cancelled: result.cancelled,
				});
			}

			case "clone": {
				const leafId = session.sessionManager.getLeafId();
				if (!leafId) {
					return error(id, "clone", "No entry selected");
				}
				const result = await runtimeHost.fork(leafId, { position: "at" });
				return success(id, "clone", { cancelled: result.cancelled });
			}

			case "get_fork_messages": {
				const messages = session.getUserMessagesForForking();
				return success(id, "get_fork_messages", { messages });
			}

			case "get_entries": {
				const sessionManager = session.sessionManager;
				let entries = sessionManager.getEntries();
				if (command.since !== undefined) {
					const sinceIndex = entries.findIndex(
						(e) => e.id === command.since,
					);
					if (sinceIndex === -1) {
						return error(
							id,
							"get_entries",
							`Entry not found: ${command.since}`,
						);
					}
					entries = entries.slice(sinceIndex + 1);
				}
				return success(id, "get_entries", {
					entries,
					leafId: sessionManager.getLeafId(),
				});
			}

			case "get_tree": {
				const sessionManager = session.sessionManager;
				return success(id, "get_tree", {
					tree: sessionManager.getTree(),
					leafId: sessionManager.getLeafId(),
				});
			}

			case "get_last_assistant_text": {
				const text = session.getLastAssistantText();
				return success(id, "get_last_assistant_text", { text });
			}

			case "set_session_name": {
				const name = command.name.trim();
				if (!name) {
					return error(id, "set_session_name", "Empty session name");
				}
				session.setSessionName(name);
				return success(id, "set_session_name");
			}

			case "get_messages": {
				return success(id, "get_messages", { messages: session.messages });
			}

			case "get_commands": {
				const commands: RpcSlashCommand[] = [];

				for (const command of session.extensionRunner.getRegisteredCommands()) {
					commands.push({
						name: command.invocationName,
						description: command.description,
						source: "extension",
						sourceInfo: command.sourceInfo,
					});
				}

				for (const template of session.promptTemplates) {
					commands.push({
						name: template.name,
						description: template.description,
						source: "prompt",
						sourceInfo: template.sourceInfo,
					});
				}

				for (const skill of session.resourceLoader.getSkills().skills) {
					commands.push({
						name: `skill:${skill.name}`,
						description: skill.description,
						source: "skill",
						sourceInfo: skill.sourceInfo,
					});
				}

				return success(id, "get_commands", { commands });
			}

			default: {
				const unknownCommand = command as { type: string };
				return error(
					id,
					unknownCommand.type,
					`Unknown command: ${unknownCommand.type}`,
				);
			}
		}
	};

	let detachInput = () => {};

	async function drainPendingOutput(timeoutMs: number): Promise<void> {
		const idle = (async () => {
			while (inFlight.size > 0) {
				await Promise.all(inFlight);
			}
		})();

		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<void>((resolve) => {
			timer = setTimeout(resolve, timeoutMs);
		});

		await Promise.race([idle, timedOut]);
		clearTimeout(timer);
	}

	async function shutdown(exitCode = 0): Promise<never> {
		if (shuttingDown) {
			try {
				await flushRawStdout();
			} finally {
				process.exit(exitCode);
			}
		}
		shuttingDown = true;
		try {
			for (const cleanup of signalCleanupHandlers) {
				cleanup();
			}
			rejectPendingRequests("Transport closed");
			unsubscribe?.();
			unsubscribeBackpressure?.();
			await disposeWithTimeout(() => runtimeHost.dispose());
			detachInput();
			process.stdin.pause();
			await flushRawStdout();
		} catch {
			// cleanup
		} finally {
			process.exit(exitCode);
		}
	}

	async function checkShutdownRequested(): Promise<void> {
		if (!shutdownRequested) return;
		await shutdown();
	}

	const handleInputLine = async (line: string) => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch (parseError: unknown) {
			output(
				error(
					undefined,
					"parse",
					`Parse failed: ${errorMessage(parseError)}`,
				),
			);
			await waitForRawStdoutBackpressure();
			return;
		}

		if (
			typeof parsed === "object" &&
			parsed !== null &&
			"type" in parsed &&
			parsed.type === "extension_ui_response"
		) {
			const response = parsed as RpcExtensionUIResponse;
			const pending = pendingExtensionRequests.get(response.id);
			if (pending) {
				pendingExtensionRequests.delete(response.id);
				pending.resolve(response);
			}
			return;
		}

		if (!isRecord(parsed) || typeof parsed.type !== "string") {
			output(error(undefined, "parse", "Invalid command"));
			await waitForRawStdoutBackpressure();
			return;
		}

		const command = parsed as RpcCommand;
		try {
			const response = await handleCommand(command);
			if (response) {
				output(response);
				await waitForRawStdoutBackpressure();
			}
			await checkShutdownRequested();
		} catch (commandError: unknown) {
			output(error(command.id, command.type, errorMessage(commandError)));
			await waitForRawStdoutBackpressure();
		}
	};

	const onInputEnd = () => {
		for (const [id, pending] of [...pendingExtensionRequests]) {
			pendingExtensionRequests.delete(id);
			pending.resolve({
				type: "extension_ui_response",
				id,
				cancelled: true,
			});
		}
		void (async () => {
			await drainPendingOutput(EOF_DRAIN_TIMEOUT_MS);
			await shutdown();
		})();
	};

	const onInputError = (inputError: Error): void => {
		process.stderr.write(`stdin failed: ${inputError.message}\n`);
		rejectPendingRequests("Input stream failed");
		void shutdown(1);
	};

	detachInput = (() => {
		let inputChain: Promise<unknown> = Promise.resolve();
		const enqueue = (line: string) => {
			if (isAbortCommand(line)) {
				track(handleInputLine(line));
				return;
			}
			inputChain = inputChain
				.then(() => handleInputLine(line))
				.catch((lineError: unknown) => {
					try {
						output(error(undefined, "input", errorMessage(lineError)));
					} catch {
						// best effort
					}
				});
			track(inputChain);
		};
		const detachJsonl = attachJsonlLineReader(
			process.stdin,
			enqueue,
			onInputError,
		);
		process.stdin.on("end", onInputEnd);
		return () => {
			detachJsonl();
			process.stdin.off("end", onInputEnd);
		};
	})();

	return new Promise(() => {});
}
