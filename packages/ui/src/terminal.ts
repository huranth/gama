// TERMINAL --------------------------------------------------------------------

import * as fs from "node:fs";
import * as path from "node:path";
import { PASTE_END, PASTE_START, setKittyProtocolActive } from "./keys.ts";
import { isNativeModifierPressed } from "./native-keys.ts";
import { getNativePlatformHelper } from "./native-platform.ts";
import { StdinBuffer } from "./stdin-buffer.ts";

// CONTRACT --------------------------------------------------------------------

export type KeyboardProtocolNegotiationSequence =
	| { type: "kitty-flags"; flags: number }
	| { type: "device-attributes" };

// terminal

export interface Terminal {
	start(onInput: (data: string) => void, onResize: () => void): void;

	stop(): void;

	drainInput(maxMs?: number, idleMs?: number): Promise<void>;

	write(data: string): void;

	writeSync?(data: string): void;

	get columns(): number;
	get rows(): number;

	get kittyProtocolActive(): boolean;

	moveBy(lines: number): void;

	hideCursor(): void;
	showCursor(): void;

	clearLine(): void;
	clearFromCursor(): void;
	clearScreen(): void;

	setTitle(title: string): void;

	setProgress(active: boolean): void;
}

// CONSTANTS -------------------------------------------------------------------

const TERMINAL_PROGRESS_KEEPALIVE_MS = 1000;

const TERMINAL_PROGRESS_ACTIVE_SEQUENCE = "\x1b]9;4;3\x07";

const TERMINAL_PROGRESS_CLEAR_SEQUENCE = "\x1b]9;4;0\x07";

const NATIVE_SHIFT_ENTER_SEQUENCE = "\x1b[13;2u";

const ENABLE_BRACKETED_PASTE = "\x1b[?2004h";

const DISABLE_BRACKETED_PASTE = "\x1b[?2004l";

const POP_KEYBOARD_PROTOCOL = "\x1b[<u";

const ENABLE_MODIFY_OTHER_KEYS = "\x1b[>4;2m";

const DISABLE_MODIFY_OTHER_KEYS = "\x1b[>4;0m";

const DEFAULT_COLUMNS = 80;

const DEFAULT_ROWS = 24;

const DEFAULT_DRAIN_MAX_MS = 1000;

const DEFAULT_DRAIN_IDLE_MS = 50;

const DEFAULT_ESCAPE_TIMEOUT_MS = 10;

const DEFAULT_SSH_ESCAPE_TIMEOUT_MS = 100;

const HIDE_CURSOR = "\x1b[?25l";

const SHOW_CURSOR = "\x1b[?25h";

const CLEAR_LINE = "\x1b[K";

const CLEAR_FROM_CURSOR = "\x1b[J";

const CLEAR_SCREEN = "\x1b[2J\x1b[H";

const KEYBOARD_PROTOCOL_RESPONSE_FRAGMENT_TIMEOUT_MS = 150;

const DESIRED_KITTY_KEYBOARD_PROTOCOL_FLAGS = 7;

const KITTY_KEYBOARD_PROTOCOL_QUERY = [
	`\x1b[>${DESIRED_KITTY_KEYBOARD_PROTOCOL_FLAGS}u`,
	"\x1b[?u\x1b[c",
].join("");

// PROBES AND HELPERS ----------------------------------------------------------

export function parseKeyboardProtocolNegotiationSequence(
	sequence: string,
): KeyboardProtocolNegotiationSequence | undefined {
	const kittyFlags = sequence.match(/^\x1b\[\?(\d+)u$/);
	if (kittyFlags) {
		return {
			type: "kitty-flags",
			flags: Number.parseInt(kittyFlags[1]!, 10),
		};
	}
	if (/^\x1b\[\?[\d;]*c$/.test(sequence)) {
		return { type: "device-attributes" };
	}
	return undefined;
}

// sequence prefix

function isKeyboardProtocolNegotiationSequencePrefix(
	sequence: string,
): boolean {
	return sequence === "\x1b[" || /^\x1b\[\?[\d;]*$/.test(sequence);
}

// terminal session

export function isAppleTerminalSession(): boolean {
	return (
		process.platform === "darwin" &&
		process.env.TERM_PROGRAM === "Apple_Terminal"
	);
}

// terminal dimensions

export function refreshTerminalDimensions(): void {
	if (process.platform === "win32" || process.pid <= 0) return;
	try {
		process.kill(process.pid, "SIGWINCH");
	} catch {
		// best effort
	}
}

// enter input

export function normalizeNativeShiftEnterInput(
	data: string,
	shouldDetectNativeShiftEnter: boolean,
	isShiftPressed: boolean,
): string {
	if (shouldDetectNativeShiftEnter && data === "\r" && isShiftPressed) {
		return NATIVE_SHIFT_ENTER_SEQUENCE;
	}

	return data;
}

// HELPERS ---------------------------------------------------------------------

function resolveTerminalDimension(
	reported: number | undefined,
	envValue: string | undefined,
	fallback: number,
): number {
	if (
		typeof reported === "number" &&
		Number.isFinite(reported) &&
		reported > 0
	) {
		return Math.floor(reported);
	}
	const fromEnv = Number(envValue);
	if (Number.isFinite(fromEnv) && fromEnv > 0) return Math.floor(fromEnv);
	return fallback;
}

// timeout ms

export function resolveEscapeTimeoutMs(
	env: NodeJS.ProcessEnv = process.env,
): number {
	const configured = Number(env.GAMA_TUI_ESC_TIMEOUT);
	if (Number.isFinite(configured) && configured > 0) {
		return configured;
	}
	if (env.SSH_CONNECTION || env.SSH_TTY) {
		return DEFAULT_SSH_ESCAPE_TIMEOUT_MS;
	}
	return DEFAULT_ESCAPE_TIMEOUT_MS;
}

// log path

function resolveWriteLogPath(): string {
	const target = process.env.GAMA_TUI_WRITE_LOG || "";
	if (!target) {
		return "";
	}

	let isDirectory = false;
	try {
		isDirectory = fs.statSync(target).isDirectory();
	} catch {
		return target;
	}

	if (!isDirectory) {
		return target;
	}

	const now = new Date();
	const pad = (value: number): string => String(value).padStart(2, "0");
	const hours = pad(now.getHours());
	const minutes = pad(now.getMinutes());
	const seconds = pad(now.getSeconds());
	const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
	return path.join(
		target,
		`tui-${date}_${hours}-${minutes}-${seconds}-${process.pid}.log`,
	);
}

// BACKEND ---------------------------------------------------------------------

export class ProcessTerminal implements Terminal {
	private wasRaw = false;
	private inputHandler?: (data: string) => void;
	private resizeHandler?: () => void;
	private _kittyProtocolActive = false;
	private _modifyOtherKeysActive = false;
	private keyboardProtocolPushed = false;
	private pendingKeyboardProtocolDeviceAttributes = 0;
	private keyboardProtocolNegotiationBuffer = "";
	private keyboardProtocolBufferFlushTimer?: ReturnType<typeof setTimeout>;
	private stdinBuffer?: StdinBuffer;
	private stdinDataHandler?: (data: string) => void;
	private progressInterval?: ReturnType<typeof setInterval>;
	private writeLogPath = resolveWriteLogPath();

	get kittyProtocolActive(): boolean {
		return this._kittyProtocolActive;
	}

	get modifyOtherKeysActive(): boolean {
		return this._modifyOtherKeysActive;
	}

	// ----------------------------------------------------------------------------
	// TERMINAL LIFECYCLE
	// ----------------------------------------------------------------------------

	start(onInput: (data: string) => void, onResize: () => void): void {
		if (this.stdinDataHandler) return;

		this.inputHandler = onInput;
		this.resizeHandler = onResize;

		this.wasRaw = process.stdin.isRaw || false;
		if (process.stdin.setRawMode) {
			process.stdin.setRawMode(true);
		}
		process.stdin.setEncoding("utf8");
		process.stdin.resume();

		process.stdout.write(ENABLE_BRACKETED_PASTE);

		process.stdout.on("resize", this.resizeHandler);

		refreshTerminalDimensions();

		this.enableWindowsVTInput();

		this.queryAndEnableKittyProtocol();
	}

	private setupStdinBuffer(): void {
		this.stdinBuffer = new StdinBuffer({
			escapeTimeout: resolveEscapeTimeoutMs(),
		});

		this.stdinBuffer.on("data", (sequence) => {
			const negotiation =
				this.readKeyboardProtocolNegotiationSequence(sequence);
			if (negotiation === "pending") {
				this.scheduleKeyboardProtocolNegotiationBufferFlush();
				return;
			}
			if (
				negotiation &&
				this.handleKeyboardProtocolNegotiationSequence(negotiation.parsed)
			) {
				return;
			}

			this.forwardInputSequence(negotiation?.sequence ?? sequence);
		});

		this.stdinBuffer.on("paste", (content) => {
			if (this.inputHandler) {
				this.inputHandler(`${PASTE_START}${content}${PASTE_END}`);
			}
		});

		this.stdinDataHandler = (data: string) => {
			this.stdinBuffer!.process(data);
		};
	}

	private queryAndEnableKittyProtocol(): void {
		this.setupStdinBuffer();
		process.stdin.on("data", this.stdinDataHandler!);
		this.keyboardProtocolPushed = true;
		this.pendingKeyboardProtocolDeviceAttributes += 1;
		this.clearKeyboardProtocolNegotiationBuffer();
		process.stdout.write(KITTY_KEYBOARD_PROTOCOL_QUERY);
	}

	private handleKeyboardProtocolNegotiationSequence(
		negotiationSequence: KeyboardProtocolNegotiationSequence,
	): boolean {
		this.clearKeyboardProtocolNegotiationBuffer();
		if (negotiationSequence.type === "device-attributes") {
			if (this.pendingKeyboardProtocolDeviceAttributes === 0) {
				return false;
			}
			this.pendingKeyboardProtocolDeviceAttributes -= 1;
		}

		if (negotiationSequence.type === "kitty-flags") {
			if (negotiationSequence.flags !== 0) {
				this.disableModifyOtherKeys();
				if (!this._kittyProtocolActive) {
					this._kittyProtocolActive = true;
					setKittyProtocolActive(true);
				}
			} else {
				this.enableModifyOtherKeys();
			}
			return true;
		}

		if (!this._kittyProtocolActive) {
			this.enableModifyOtherKeys();
		}
		return true;
	}

	private readKeyboardProtocolNegotiationSequence(
		sequence: string,
	):
		| { parsed: KeyboardProtocolNegotiationSequence; sequence: string }
		| "pending"
		| undefined {
		if (this.keyboardProtocolNegotiationBuffer) {
			const bufferedSequence =
				this.keyboardProtocolNegotiationBuffer + sequence;
			const negotiationSequence =
				parseKeyboardProtocolNegotiationSequence(bufferedSequence);
			if (negotiationSequence) {
				this.clearKeyboardProtocolNegotiationBuffer();
				return { parsed: negotiationSequence, sequence: bufferedSequence };
			}
			if (isKeyboardProtocolNegotiationSequencePrefix(bufferedSequence)) {
				this.setKeyboardProtocolNegotiationBuffer(bufferedSequence);
				return "pending";
			}
			this.flushKeyboardProtocolNegotiationBufferAsInput();
		}

		const negotiationSequence =
			parseKeyboardProtocolNegotiationSequence(sequence);
		if (negotiationSequence) {
			return { parsed: negotiationSequence, sequence };
		}
		if (isKeyboardProtocolNegotiationSequencePrefix(sequence)) {
			this.setKeyboardProtocolNegotiationBuffer(sequence);
			return "pending";
		}
		return undefined;
	}

	private setKeyboardProtocolNegotiationBuffer(sequence: string): void {
		this.clearKeyboardProtocolNegotiationBufferFlushTimer();
		this.keyboardProtocolNegotiationBuffer = sequence;
	}

	private clearKeyboardProtocolNegotiationBuffer(): void {
		this.clearKeyboardProtocolNegotiationBufferFlushTimer();
		this.keyboardProtocolNegotiationBuffer = "";
	}

	private flushKeyboardProtocolNegotiationBufferAsInput(): void {
		if (!this.keyboardProtocolNegotiationBuffer) return;
		const sequence = this.keyboardProtocolNegotiationBuffer;
		this.clearKeyboardProtocolNegotiationBuffer();
		this.forwardInputSequence(sequence);
	}

	private scheduleKeyboardProtocolNegotiationBufferFlush(): void {
		if (
			!this.keyboardProtocolNegotiationBuffer ||
			this.keyboardProtocolBufferFlushTimer
		)
			return;
		this.keyboardProtocolBufferFlushTimer = setTimeout(() => {
			this.keyboardProtocolBufferFlushTimer = undefined;
			this.flushKeyboardProtocolNegotiationBufferAsInput();
		}, KEYBOARD_PROTOCOL_RESPONSE_FRAGMENT_TIMEOUT_MS);
	}

	private clearKeyboardProtocolNegotiationBufferFlushTimer(): void {
		if (!this.keyboardProtocolBufferFlushTimer) return;
		clearTimeout(this.keyboardProtocolBufferFlushTimer);
		this.keyboardProtocolBufferFlushTimer = undefined;
	}

	private forwardInputSequence(sequence: string): void {
		if (!this.inputHandler) return;

		const shouldDetectNativeShiftEnter =
			sequence === "\r" &&
			(isAppleTerminalSession() || process.platform === "win32");
		const input = normalizeNativeShiftEnterInput(
			sequence,
			shouldDetectNativeShiftEnter,
			shouldDetectNativeShiftEnter && isNativeModifierPressed("shift"),
		);
		this.inputHandler(input);
	}

	private disableKeyboardProtocol(): void {
		const shouldDisable =
			this.keyboardProtocolPushed || this._kittyProtocolActive;
		this.clearKeyboardProtocolNegotiationBuffer();
		if (!shouldDisable) {
			return;
		}
		process.stdout.write(POP_KEYBOARD_PROTOCOL);
		this.keyboardProtocolPushed = false;
		this._kittyProtocolActive = false;
		setKittyProtocolActive(false);
	}

	private enableModifyOtherKeys(): void {
		if (this._kittyProtocolActive || this._modifyOtherKeysActive) return;
		process.stdout.write(ENABLE_MODIFY_OTHER_KEYS);
		this._modifyOtherKeysActive = true;
	}

	private disableModifyOtherKeys(): void {
		if (!this._modifyOtherKeysActive) return;
		process.stdout.write(DISABLE_MODIFY_OTHER_KEYS);
		this._modifyOtherKeysActive = false;
	}

	private enableWindowsVTInput(): void {
		if (process.platform !== "win32") return;
		try {
			getNativePlatformHelper()?.enableVirtualTerminalInput?.();
		} catch {
			// best effort
		}
	}

	// api ------------------------------------------------------------------------

	async drainInput(
		maxMs = DEFAULT_DRAIN_MAX_MS,
		idleMs = DEFAULT_DRAIN_IDLE_MS,
	): Promise<void> {
		this.disableKeyboardProtocol();
		this.disableModifyOtherKeys();

		const previousHandler = this.inputHandler;
		this.inputHandler = undefined;

		let lastDataTime = Date.now();
		const onData = () => {
			lastDataTime = Date.now();
		};

		process.stdin.on("data", onData);
		const endTime = Date.now() + maxMs;

		try {
			while (true) {
				const now = Date.now();
				const timeLeft = endTime - now;
				if (timeLeft <= 0) break;
				if (now - lastDataTime >= idleMs) break;
				await new Promise((resolve) =>
					setTimeout(resolve, Math.min(idleMs, timeLeft)),
				);
			}
		} finally {
			process.stdin.removeListener("data", onData);
			this.inputHandler = previousHandler;
		}
	}

	stop(): void {
		if (this.clearProgressInterval()) {
			process.stdout.write(TERMINAL_PROGRESS_CLEAR_SEQUENCE);
		}

		process.stdout.write(DISABLE_BRACKETED_PASTE);

		this.disableKeyboardProtocol();
		this.disableModifyOtherKeys();

		if (this.stdinBuffer) {
			this.stdinBuffer.destroy();
			this.stdinBuffer = undefined;
		}

		if (this.stdinDataHandler) {
			process.stdin.removeListener("data", this.stdinDataHandler);
			this.stdinDataHandler = undefined;
		}
		this.inputHandler = undefined;
		if (this.resizeHandler) {
			process.stdout.removeListener("resize", this.resizeHandler);
			this.resizeHandler = undefined;
		}

		process.stdin.pause();

		if (process.stdin.setRawMode) {
			process.stdin.setRawMode(this.wasRaw);
		}
	}

	// writer ---------------------------------------------------------------------

	writeSync(data: string): void {
		try {
			fs.writeSync(1, data);
		} catch {
			this.write(data);
		}
	}

	write(data: string): void {
		process.stdout.write(data);
		if (this.writeLogPath) {
			try {
				fs.appendFileSync(this.writeLogPath, data, {
					encoding: "utf8",
					mode: 0o600,
				});
			} catch {
				// best effort
			}
		}
	}

	get columns(): number {
		return resolveTerminalDimension(
			process.stdout.columns,
			process.env.COLUMNS,
			DEFAULT_COLUMNS,
		);
	}

	get rows(): number {
		return resolveTerminalDimension(
			process.stdout.rows,
			process.env.LINES,
			DEFAULT_ROWS,
		);
	}

	moveBy(lines: number): void {
		if (lines > 0) {
			process.stdout.write(`\x1b[${lines}B`);
		} else if (lines < 0) {
			process.stdout.write(`\x1b[${-lines}A`);
		}
	}

	hideCursor(): void {
		process.stdout.write(HIDE_CURSOR);
	}

	showCursor(): void {
		process.stdout.write(SHOW_CURSOR);
	}

	clearLine(): void {
		process.stdout.write(CLEAR_LINE);
	}

	clearFromCursor(): void {
		process.stdout.write(CLEAR_FROM_CURSOR);
	}

	clearScreen(): void {
		process.stdout.write(CLEAR_SCREEN);
	}

	setTitle(title: string): void {
		const safe = title.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
		process.stdout.write(`\x1b]0;${safe}\x07`);
	}

	setProgress(active: boolean): void {
		if (active) {
			process.stdout.write(TERMINAL_PROGRESS_ACTIVE_SEQUENCE);
			if (!this.progressInterval) {
				this.progressInterval = setInterval(() => {
					process.stdout.write(TERMINAL_PROGRESS_ACTIVE_SEQUENCE);
				}, TERMINAL_PROGRESS_KEEPALIVE_MS);
			}
		} else {
			this.clearProgressInterval();
			process.stdout.write(TERMINAL_PROGRESS_CLEAR_SEQUENCE);
		}
	}

	private clearProgressInterval(): boolean {
		if (!this.progressInterval) {
			return false;
		}
		clearInterval(this.progressInterval);
		this.progressInterval = undefined;
		return true;
	}
}
