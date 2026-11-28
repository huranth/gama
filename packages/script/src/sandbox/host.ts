// HOST ------------------------------------------------------------------------

import { Worker } from "node:worker_threads";
import { IDENTIFIER, toCodemodeIdentifier } from "../identifier.ts";
import { MAX_TIMEOUT_MS } from "../tools.ts";
import type {
	CodemodeCall,
	CodemodeCallStatus,
	CodemodeError,
	CodemodeExecuteOptions,
	CodemodeOutputItem,
	CodemodeResult,
	CodemodeSandboxOptions,
	CodemodeStoreWrites,
	CodemodeTool,
} from "../types.ts";
import { type CodemodeWasmModule, loadQuickJSWasm } from "../wasm.ts";
import { DEFAULT_LIMITS, type PreludeLimits } from "./prelude-source.ts";
import {
	type HostToWorkerMessage,
	isWorkerToHostMessage,
	type WorkerData,
	type WorkerToHostMessage,
} from "./protocol.ts";

// TYPES -----------------------------------------------------------------------

interface PendingCall {
	record: CodemodeCall | undefined;
	startedAt: number;
	controller: AbortController;
}

// execution options

interface ExecutionOptions {
	code: string;
	tools: ReadonlyMap<string, CodemodeTool>;
	globals: ReadonlyMap<string, CodemodeTool>;
	timeoutMs: number;
	signal: AbortSignal | undefined;
	memoryLimitBytes: number | undefined;
	limits: PreludeLimits;
	store: Record<string, string>;
	wasm: Promise<CodemodeWasmModule>;
	workerUrl: string | URL;
}

// CONSTANTS -------------------------------------------------------------------

const DEFAULT_TIMEOUT_MS = 300_000;

// GUARDS ----------------------------------------------------------------------

function validateTimeout(value: number): number {
	if (
		value !== Number.POSITIVE_INFINITY &&
		(!Number.isFinite(value) || value < 0)
	) {
		throw new RangeError(
			"timeoutMs must be a non-negative finite number or Infinity",
		);
	}
	if (value !== Number.POSITIVE_INFINITY && value > MAX_TIMEOUT_MS) {
		throw new RangeError(`timeoutMs must not exceed ${MAX_TIMEOUT_MS}`);
	}
	return value;
}

// pick limits

function pickLimits(
	base: PreludeLimits,
	overrides: Partial<PreludeLimits>,
): PreludeLimits {
	return {
		storeValueMaxBytes:
			overrides.storeValueMaxBytes ?? base.storeValueMaxBytes,
		storeTotalMaxBytes:
			overrides.storeTotalMaxBytes ?? base.storeTotalMaxBytes,
		maxOutputBytes: overrides.maxOutputBytes ?? base.maxOutputBytes,
		maxOutputItems: overrides.maxOutputItems ?? base.maxOutputItems,
	};
}

// RESERVED --------------------------------------------------------------------

const RESERVED_GLOBALS: ReadonlySet<string> = new Set([
	"tools",
	"ALL_TOOLS",
	"console",
	"text",
	"image",
	"exit",
	"globalThis",
	"store",
	"load",
	"undefined",
	"NaN",
	"Infinity",
	"Object",
	"Array",
	"Function",
	"String",
	"Number",
	"Boolean",
	"Symbol",
	"Math",
	"JSON",
	"Date",
	"RegExp",
	"Promise",
	"Map",
	"Set",
	"WeakMap",
	"WeakSet",
	"Proxy",
	"Reflect",
]);

// ERRORS ----------------------------------------------------------------------

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// STORE -----------------------------------------------------------------------

function serializeStore(
	store: Readonly<Record<string, unknown>> | undefined,
	limits: PreludeLimits,
): Record<string, string> {
	const serialized = Object.create(null) as Record<string, string>;
	let totalChars = 0;

	for (const [key, value] of Object.entries(store ?? {})) {
		const json = JSON.stringify(value);
		if (json === undefined) continue;
		if (json.length > limits.storeValueMaxBytes) {
			throw new RangeError(
				`store(${JSON.stringify(key)}) value has ${json.length} ` +
					`characters of JSON, ` +
					`more than the limit of ${limits.storeValueMaxBytes}`,
			);
		}
		totalChars += key.length + json.length;
		if (totalChars > limits.storeTotalMaxBytes) {
			throw new RangeError(
				`store is full: stored values would exceed ` +
					`${limits.storeTotalMaxBytes} ` +
					"characters of JSON. Delete keys with store(key, undefined)",
			);
		}
		serialized[key] = json;
	}

	return serialized;
}

// store writes

function parseStoreWrites(json: string): CodemodeStoreWrites {
	const writes: CodemodeStoreWrites = {
		set: Object.create(null) as Record<string, unknown>,
		delete: [],
	};
	for (const [key, value] of JSON.parse(json) as [string, string?][]) {
		if (value === undefined) {
			writes.delete.push(key);
			continue;
		}
		Object.defineProperty(writes.set, key, {
			value: JSON.parse(value),
			enumerable: true,
			configurable: true,
			writable: true,
		});
	}
	return writes;
}

// WORKER ----------------------------------------------------------------------

function defaultWorkerUrl(): URL {
	const file = import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js";
	return new URL(file, import.meta.url);
}

// EXECUTION -------------------------------------------------------------------

class Execution {
	readonly promise: Promise<CodemodeResult>;
	private resolveResult!: (result: CodemodeResult) => void;
	private worker: Worker | undefined;
	private readonly interrupt = new SharedArrayBuffer(4);
	private readonly tools: ReadonlyMap<string, CodemodeTool>;
	private readonly globals: ReadonlyMap<string, CodemodeTool>;
	private readonly signal: AbortSignal | undefined;
	private timer: NodeJS.Timeout | undefined;
	private readonly output: CodemodeOutputItem[] = [];
	private readonly calls: CodemodeCall[] = [];
	private readonly pending = new Map<number, PendingCall>();
	private finished = false;

	constructor(options: ExecutionOptions) {
		this.promise = new Promise<CodemodeResult>((resolve) => {
			this.resolveResult = resolve;
		});
		this.tools = options.tools;
		this.globals = options.globals;
		this.signal = options.signal;

		if (options.signal) {
			if (options.signal.aborted) {
				this.onAbort();
			} else {
				options.signal.addEventListener("abort", this.onAbort, {
					once: true,
				});
			}
		}

		options.wasm.then(
			(wasm) => this.start(options, wasm),
			(error: unknown) => {
				this.finish({
					kind: "sandbox",
					message: `Failed to load QuickJS: ${errorMessage(error)}`,
				});
			},
		);
	}

	abort(message: string): Promise<CodemodeResult> {
		this.finish({ kind: "aborted", message });
		return this.promise;
	}

	private start(options: ExecutionOptions, wasm: CodemodeWasmModule): void {
		if (this.finished) return;
		const workerData: WorkerData = {
			code: options.code,
			tools: [...options.tools.values()].map((tool) => ({
				name: tool.name,
				jsName: toCodemodeIdentifier(tool.name),
				description: tool.description ?? "",
			})),
			globals: [...options.globals.values()].map((global) => ({
				name: global.name,
				spread: global.spread === true,
			})),
			wasm,
			memoryLimitBytes: options.memoryLimitBytes,
			limits: options.limits,
			store: options.store,
			interrupt: this.interrupt,
		};
		let worker: Worker;
		try {
			worker = new Worker(options.workerUrl, { workerData });
		} catch (error) {
			this.finish({
				kind: "sandbox",
				message: `Failed to start worker: ${errorMessage(error)}`,
			});
			return;
		}
		this.worker = worker;

		if (Number.isFinite(options.timeoutMs)) {
			this.timer = setTimeout(() => {
				this.finish({
					kind: "timeout",
					message: `Execution timed out after ${options.timeoutMs} ms`,
				});
			}, options.timeoutMs);
		}

		worker.on("message", (message: unknown) => this.handleMessage(message));
		worker.on("error", (error: unknown) => {
			this.finish({
				kind: "sandbox",
				name: error instanceof Error ? error.name : undefined,
				message: errorMessage(error),
			});
		});
		worker.on("exit", (code) => {
			this.finish({
				kind: "sandbox",
				message: `Worker exited with code ${code} before it settled`,
			});
		});
	}

	private readonly onAbort = (): void => {
		const reason: unknown = this.signal?.reason;
		this.finish({
			kind: "aborted",
			message:
				reason === undefined
					? "Execution aborted"
					: reason instanceof Error
						? reason.message
						: String(reason),
		});
	};

	private post(message: HostToWorkerMessage): void {
		this.worker?.postMessage(message);
	}

	private handleMessage(message: unknown): void {
		if (this.finished) return;
		if (!isWorkerToHostMessage(message)) {
			this.finish({ kind: "sandbox", message: "Invalid worker message" });
			return;
		}

		switch (message.type) {
			case "output":
				this.output.push(message.item);
				break;
			case "call":
				void this.handleCall(message);
				break;
			case "done":
				this.handleDone(message);
				break;
			case "crash":
				this.finish({ kind: "sandbox", message: message.message });
				break;
		}
	}

	private handleDone(
		message: Extract<WorkerToHostMessage, { type: "done" }>,
	): void {
		try {
			if (!message.ok) {
				const parsed = JSON.parse(message.error) as Omit<
					CodemodeError,
					"kind"
				>;
				this.finish({ kind: "script", ...parsed });
				return;
			}
			this.finish(
				undefined,
				message.value === undefined ? undefined : JSON.parse(message.value),
				message.writes,
			);
		} catch (error) {
			this.finish({
				kind: "sandbox",
				message: `Invalid worker response: ${errorMessage(error)}`,
			});
		}
	}

	private async handleCall(
		message: Extract<WorkerToHostMessage, { type: "call" }>,
	): Promise<void> {
		const { id, name } = message;
		const isTool = message.target === "tool";
		const record: CodemodeCall | undefined = isTool
			? { name, status: "cancelled", durationMs: 0 }
			: undefined;
		if (record) this.calls.push(record);
		const pending: PendingCall = {
			record,
			startedAt: performance.now(),
			controller: new AbortController(),
		};
		this.pending.set(id, pending);

		let status: CodemodeCallStatus;
		let reply: HostToWorkerMessage;
		try {
			const tool = (isTool ? this.tools : this.globals).get(name);
			if (!tool) throw new Error(`Unknown name: ${name}`);
			const args: unknown =
				message.args === undefined ? undefined : JSON.parse(message.args);
			const value = await tool.execute(args, {
				signal: pending.controller.signal,
			});
			reply = {
				type: "result",
				id,
				ok: true,
				payload: value === undefined ? undefined : JSON.stringify(value),
			};
			status = "ok";
		} catch (error) {
			reply = {
				type: "result",
				id,
				ok: false,
				payload: errorMessage(error),
			};
			status = "error";
		}

		if (!this.pending.delete(id)) return;

		if (record) {
			record.status = status;
			record.durationMs = performance.now() - pending.startedAt;
		}

		this.post(reply);
	}

	private finish(
		error: CodemodeError | undefined,
		value?: unknown,
		writes?: string,
	): void {
		if (this.finished) return;
		this.finished = true;
		clearTimeout(this.timer);
		this.signal?.removeEventListener("abort", this.onAbort);

		const now = performance.now();
		for (const pending of this.pending.values()) {
			if (pending.record)
				pending.record.durationMs = now - pending.startedAt;
			pending.controller.abort();
		}
		this.pending.clear();

		let storeWrites: CodemodeStoreWrites = { set: {}, delete: [] };
		if (!error && writes !== undefined) {
			try {
				storeWrites = parseStoreWrites(writes);
			} catch (parseError) {
				error = {
					kind: "sandbox",
					message:
						`Invalid worker store writes: ` +
						`${errorMessage(parseError)}`,
				};
			}
		}

		const result: CodemodeResult = error
			? { ok: false, error, output: this.output, calls: this.calls }
			: {
					ok: true,
					value,
					output: this.output,
					calls: this.calls,
					storeWrites,
				};
		if (!this.worker) {
			this.resolveResult(result);
			return;
		}
		Atomics.store(new Int32Array(this.interrupt), 0, 1);
		this.worker
			.terminate()
			.catch(() => undefined)
			.then(() => this.resolveResult(result));
	}
}

// SANDBOX ---------------------------------------------------------------------
// PUBLIC ----------------------------------------------------------------------

export class CodemodeSandbox {
	private readonly toolsByName = new Map<string, CodemodeTool>();
	private readonly globalsByName = new Map<string, CodemodeTool>();
	private readonly timeoutMs: number;
	private readonly memoryLimitBytes: number | undefined;
	private readonly limits: PreludeLimits;
	private readonly wasm:
		| CodemodeWasmModule
		| Promise<CodemodeWasmModule>
		| undefined;
	private readonly workerUrl: string | URL;
	private readonly running = new Set<Execution>();
	private closed = false;

	constructor(options: CodemodeSandboxOptions = {}) {
		this.timeoutMs = validateTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		this.memoryLimitBytes = options.memoryLimitBytes;
		this.limits = pickLimits(DEFAULT_LIMITS, options);
		this.wasm = options.wasm;
		this.workerUrl = options.workerUrl ?? defaultWorkerUrl();
		for (const tool of options.tools ?? []) {
			this.registerTool(tool);
		}

		const namespaces = new Set<string>();

		for (const global of options.globals ?? []) {
			const parts = global.name.split(".");
			if (
				parts.length > 2 ||
				!parts.every((part) => IDENTIFIER.test(part)) ||
				RESERVED_GLOBALS.has(parts[0])
			) {
				throw new Error(`Bad global: ${global.name}`);
			}

			if (this.globalsByName.has(global.name)) {
				throw new Error(`Global exists: ${global.name}`);
			}

			if (parts.length === 2) namespaces.add(parts[0]);
			this.globalsByName.set(global.name, global);
		}

		for (const name of namespaces) {
			if (this.globalsByName.has(name)) {
				throw new Error(`Name conflict: ${name}`);
			}
		}
	}

	registerTool(tool: CodemodeTool): void {
		if (this.toolsByName.has(tool.name)) {
			throw new Error(`Tool exists: ${tool.name}`);
		}
		const identifier = toCodemodeIdentifier(tool.name);
		if (RESERVED_GLOBALS.has(identifier)) {
			throw new Error(`Reserved tool: ${tool.name}`);
		}

		this.toolsByName.set(tool.name, tool);
	}

	unregisterTool(name: string): boolean {
		return this.toolsByName.delete(name);
	}

	get tools(): CodemodeTool[] {
		return [...this.toolsByName.values()];
	}

	get globals(): CodemodeTool[] {
		return [...this.globalsByName.values()];
	}

	async close(): Promise<void> {
		this.closed = true;
		await Promise.all(
			[...this.running].map((execution) =>
				execution.abort("Sandbox closed"),
			),
		);
	}

	execute(
		code: string,
		options: CodemodeExecuteOptions = {},
	): Promise<CodemodeResult> {
		if (this.closed) return Promise.reject(new Error("Sandbox is closed"));
		let store: Record<string, string>;
		let timeoutMs: number;
		let limits: PreludeLimits;
		let wasm: Promise<CodemodeWasmModule>;
		try {
			limits = pickLimits(this.limits, options);
			store = serializeStore(options.store, limits);
			timeoutMs = validateTimeout(options.timeoutMs ?? this.timeoutMs);
			wasm =
				this.wasm === undefined
					? loadQuickJSWasm()
					: Promise.resolve(this.wasm);
		} catch (error) {
			return Promise.reject(error);
		}
		const execution = new Execution({
			code,
			tools: new Map(this.toolsByName),
			globals: this.globalsByName,
			timeoutMs,
			signal: options.signal,
			memoryLimitBytes: this.memoryLimitBytes,
			limits,
			store,
			wasm,
			workerUrl: this.workerUrl,
		});
		this.running.add(execution);
		return execution.promise.finally(() => this.running.delete(execution));
	}
}
