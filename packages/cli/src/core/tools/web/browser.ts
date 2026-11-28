// BROWSER ---------------------------------------------------------------------

import { execFile, spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import {
	createServer,
	request as httpRequest,
	type IncomingHttpHeaders,
	type IncomingMessage,
	type OutgoingHttpHeaders,
	type ServerResponse,
} from "node:http";
import { isIP, connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { BRAND } from "../../../config.ts";
import { sleep } from "./util.ts";

// CONSTANTS -------------------------------------------------------------------

const LAUNCH_TIMEOUT_MS = 10_000;

const PAGE_TIMEOUT_MS = 20_000;

const MIN_TEXT = 20;

const POLL_MS = 150;

// TYPES -----------------------------------------------------------------------

interface SocketEvent {
	data: unknown;
}

// socket

interface Socket {
	addEventListener(
		type: "open" | "message" | "error" | "close",
		fn: (event: SocketEvent) => void,
	): void;
	close(): void;
	send(data: string): void;
}

// socket ctor

type SocketCtor = new (url: string) => Socket;

// cdp message

interface CdpMessage {
	id?: number;
	method?: string;
	params?: Record<string, unknown>;
	result?: Record<string, unknown>;
	error?: { message?: string };
	sessionId?: string;
}

// cdp handler

type CdpHandler = (params: Record<string, unknown>) => void;

// browser page

export interface BrowserPage {
	html: string;
	finalUrl: string;
	title?: string;
}

// DISCOVERY -------------------------------------------------------------------

function chromeCandidates(): string[] {
	const env = process.env;
	const paths: string[] = [];

	for (const key of [
		"CHROME_PATH",
		"CHROME_BIN",
		"PUPPETEER_EXECUTABLE_PATH",
	]) {
		const value = env[key]?.trim();
		if (value) paths.push(value);
	}

	if (process.platform === "win32") {
		for (const root of [
			env.PROGRAMFILES,
			env["PROGRAMFILES(X86)"],
			env.LOCALAPPDATA,
		]) {
			if (!root) continue;
			paths.push(
				join(root, "Google", "Chrome", "Application", "chrome.exe"),
			);
			paths.push(
				join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
			);
			paths.push(
				join(
					root,
					"BraveSoftware",
					"Brave-Browser",
					"Application",
					"brave.exe",
				),
			);
		}
	} else if (process.platform === "darwin") {
		paths.push(
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		);
		paths.push("/Applications/Chromium.app/Contents/MacOS/Chromium");
		paths.push(
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		);
		paths.push(
			"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
		);
	} else {
		paths.push("/usr/bin/google-chrome");
		paths.push("/usr/bin/google-chrome-stable");
		paths.push("/usr/bin/chromium");
		paths.push("/usr/bin/chromium-browser");
		paths.push("/usr/bin/microsoft-edge");
		paths.push("/usr/bin/brave-browser");
	}

	return paths;
}

// find chrome

export function findChrome(): string | undefined {
	return chromeCandidates().find((path) => path && existsSync(path));
}

// HELPERS ---------------------------------------------------------------------

function stopProcess(child: ReturnType<typeof spawn>): void {
	const pid = child.pid;
	if (!pid) return;

	if (process.platform === "win32") {
		execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => {});
		return;
	}

	try {
		child.kill("SIGKILL");
	} catch {
		// cleanup
	}
}

// PORT ------------------------------------------------------------------------

async function readPort(
	dir: string,
	child: ReturnType<typeof spawn>,
): Promise<number> {
	const file = join(dir, "DevToolsActivePort");
	const started = Date.now();

	while (Date.now() - started < LAUNCH_TIMEOUT_MS) {
		if (child.exitCode !== null) {
			throw new Error("Chrome failed");
		}

		const text = await readFile(file, "utf8").catch(() => "");
		const port = Number(text.split(/\r?\n/)[0]);

		if (Number.isInteger(port) && port > 0) return port;

		await sleep(POLL_MS);
	}

	throw new Error("Chrome failed");
}

// SOCKET ----------------------------------------------------------------------

async function browserSocket(port: number): Promise<string> {
	const endpoint = `http://127.0.0.1:${port}/json/version`;
	const response = await fetch(endpoint);
	if (!response.ok) throw new Error("DevTools failed");

	const data = (await response.json()) as { webSocketDebuggerUrl?: string };
	const url = data.webSocketDebuggerUrl;
	if (!url) throw new Error("DevTools failed");

	return url;
}

// CDP -------------------------------------------------------------------------

class Cdp {
	private readonly socket: Socket;
	private readonly pending = new Map<
		number,
		{
			resolve: (value: Record<string, unknown>) => void;
			reject: (error: Error) => void;
		}
	>();
	private readonly handlers = new Map<string, Set<CdpHandler>>();
	private nextId = 1;

	private constructor(socket: Socket) {
		this.socket = socket;

		socket.addEventListener("message", (event) => {
			if (typeof event.data !== "string") return;

			let message: CdpMessage;
			try {
				message = JSON.parse(event.data) as CdpMessage;
			} catch {
				// bad json
				return;
			}

			if (message.id !== undefined) {
				const pending = this.pending.get(message.id);
				if (!pending) return;

				this.pending.delete(message.id);
				if (message.error)
					pending.reject(new Error(message.error.message ?? "CDP error"));
				else pending.resolve(message.result ?? {});
				return;
			}

			if (message.method) {
				for (const handler of this.handlers.get(message.method) ?? []) {
					handler(message.params ?? {});
				}
			}
		});

		socket.addEventListener("close", () => {
			for (const pending of this.pending.values())
				pending.reject(new Error("CDP socket closed"));
			this.pending.clear();
		});
	}

	static async connect(url: string): Promise<Cdp> {
		const Ctor = (globalThis as { WebSocket?: SocketCtor }).WebSocket;
		if (!Ctor) throw new Error("No WebSocket");

		const socket = new Ctor(url);
		await new Promise<void>((resolve, reject) => {
			socket.addEventListener("open", () => resolve());
			socket.addEventListener("error", () =>
				reject(new Error("CDP socket failed")),
			);
		});

		return new Cdp(socket);
	}

	send(
		method: string,
		params: Record<string, unknown> = {},
		sessionId?: string,
	): Promise<Record<string, unknown>> {
		const id = this.nextId++;
		const message: Record<string, unknown> = { id, method, params };
		if (sessionId) message.sessionId = sessionId;

		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			try {
				this.socket.send(JSON.stringify(message));
			} catch (error) {
				this.pending.delete(id);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	on(method: string, handler: CdpHandler): () => void {
		let handlers = this.handlers.get(method);
		if (!handlers) {
			handlers = new Set();
			this.handlers.set(method, handlers);
		}
		handlers.add(handler);

		return () => handlers?.delete(handler);
	}

	close(): void {
		try {
			this.socket.close();
		} catch {
			// cleanup
		}
	}
}

// WAIT ------------------------------------------------------------------------

function waitForLoad(
	cdp: Cdp,
	sessionId: string,
	timeoutMs: number,
): Promise<void> {
	return new Promise((resolve) => {
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			offLoad();
			offIdle();
			resolve();
		};

		const offLoad = cdp.on("Page.loadEventFired", finish);
		const offIdle = cdp.on("Page.lifecycleEvent", (params) => {
			const name = params.name;
			if (name === "networkIdle" || name === "networkAlmostIdle") finish();
		});
		const timer = setTimeout(finish, timeoutMs);

		void cdp
			.send(
				"Runtime.evaluate",
				{ expression: "document.readyState", returnByValue: true },
				sessionId,
			)
			.then((result) => {
				const state = (result.result as { value?: string } | undefined)
					?.value;
				if (state === "complete") finish();
			})
			.catch(() => {});
	});
}

// for text

async function waitForText(
	cdp: Cdp,
	sessionId: string,
	timeoutMs: number,
): Promise<void> {
	const started = Date.now();

	while (Date.now() - started < timeoutMs) {
		const result = await cdp
			.send(
				"Runtime.evaluate",
				{
					expression: "document.body ? document.body.innerText.length : 0",
					returnByValue: true,
				},
				sessionId,
			)
			.catch(() => undefined);

		const length =
			(result?.result as { value?: number } | undefined)?.value ?? 0;
		if (length >= MIN_TEXT) return;

		await sleep(POLL_MS);
	}
}

// EVALUATE --------------------------------------------------------------------

async function evaluateString(
	cdp: Cdp,
	sessionId: string,
	expression: string,
): Promise<string> {
	const result = await cdp.send(
		"Runtime.evaluate",
		{ expression, returnByValue: true, awaitPromise: true },
		sessionId,
	);
	const value = (result.result as { value?: unknown } | undefined)?.value;

	return typeof value === "string" ? value : "";
}

// META ------------------------------------------------------------------------

async function pageMeta(
	cdp: Cdp,
	sessionId: string,
): Promise<{ title?: string; finalUrl: string }> {
	const raw = await evaluateString(
		cdp,
		sessionId,
		"JSON.stringify({title: document.title, url: location.href})",
	);

	try {
		const data = JSON.parse(raw) as { title?: string; url?: string };
		return {
			...(data.title ? { title: data.title } : {}),
			finalUrl: data.url ?? "",
		};
	} catch {
		// bad json
		return { finalUrl: "" };
	}
}

// PROXY -----------------------------------------------------------------------

export type ResolveRequest = (url: URL) => Promise<string[]>;

export interface BrowserProxy {
	port: number;
	close: () => void;
}

const HTTP_PORT = 80;

const HTTPS_PORT = 443;

const HOP_BY_HOP = new Set([
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
]);

// lookup

async function lookupAddresses(hostname: string): Promise<string[]> {
	const host = hostname.replace(/^\[|\]$/g, "");
	const addresses = await lookup(host, { all: true, verbatim: true });
	const values = addresses.map((entry) => entry.address);
	if (values.length === 0) throw new Error("Unknown host");

	return values;
}

// target

async function resolveTarget(
	url: URL,
	resolveRequest?: ResolveRequest,
): Promise<{ addresses: string[]; port: number }> {
	const port = url.port
		? Number(url.port)
		: url.protocol === "https:"
			? HTTPS_PORT
			: HTTP_PORT;
	const addresses = resolveRequest
		? await resolveRequest(url)
		: await lookupAddresses(url.hostname);
	if (addresses.length === 0) throw new Error("Unknown host");

	return { addresses, port };
}

// connect

function connectAddress(addresses: string[], port: number): Promise<Duplex> {
	return new Promise((resolve, reject) => {
		let index = 0;
		const attempt = () => {
			const address = addresses[index];
			if (!address) {
				reject(new Error("Unknown host"));
				return;
			}

			const socket = netConnect({ host: address, port });
			socket.once("connect", () => resolve(socket));
			socket.once("error", (error) => {
				socket.destroy();
				index += 1;
				if (index < addresses.length) attempt();
				else reject(error);
			});
		};
		attempt();
	});
}

// hop headers

function hopHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
	const copy: OutgoingHttpHeaders = {};

	for (const [name, value] of Object.entries(headers)) {
		if (value === undefined || HOP_BY_HOP.has(name)) continue;
		copy[name] = value;
	}

	return copy;
}

// forward

async function forward(
	req: IncomingMessage,
	res: ServerResponse,
	resolveRequest?: ResolveRequest,
): Promise<void> {
	let url: URL;
	let target: { addresses: string[]; port: number };
	try {
		url = new URL(req.url ?? "");
		target = await resolveTarget(url, resolveRequest);
	} catch {
		// bad target
		res.writeHead(403);
		res.end();
		return;
	}

	const headers = hopHeaders(req.headers);
	headers.host = url.host;

	const upstream = httpRequest({
		host: url.hostname.replace(/^\[|\]$/g, ""),
		port: target.port,
		path: `${url.pathname}${url.search}`,
		method: req.method,
		headers,
		agent: false,
		lookup: (_hostname, options, callback) => {
			const addresses = target.addresses.map((address) => ({
				address,
				family: isIP(address) === 6 ? 6 : 4,
			}));
			const first = addresses[0];

			if (!first) {
				callback(new Error("Unknown host"), "", 0);
				return;
			}

			if (options.all) callback(null, addresses);
			else callback(null, first.address, first.family);
		},
	});

	req.on("error", () => upstream.destroy());
	res.on("error", () => upstream.destroy());
	req.pipe(upstream);

	upstream.on("response", (response) => {
		response.on("error", () => res.destroy());
		res.writeHead(response.statusCode ?? 502, hopHeaders(response.headers));
		response.pipe(res);
	});
	upstream.on("error", () => {
		if (!res.headersSent) res.writeHead(502);
		res.end();
	});
}

// tunnel

async function tunnel(
	req: IncomingMessage,
	socket: Duplex,
	head: Buffer | undefined,
	resolveRequest?: ResolveRequest,
): Promise<void> {
	const url = new URL(`https://${req.url ?? ""}/`);
	const target = await resolveTarget(url, resolveRequest);
	const upstream = await connectAddress(target.addresses, target.port);

	socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
	if (head && head.length > 0) upstream.write(head);

	socket.pipe(upstream);
	upstream.pipe(socket);
	socket.on("close", () => upstream.destroy());
	socket.on("error", () => upstream.destroy());
	upstream.on("error", () => socket.destroy());
}

// proxy

export function startProxy(
	resolveRequest?: ResolveRequest,
): Promise<BrowserProxy> {
	const server = createServer((req, res) => {
		void forward(req, res, resolveRequest).catch(() => res.destroy());
	});

	server.on("connect", (req, socket, head) => {
		void tunnel(req, socket, head, resolveRequest).catch(() =>
			socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"),
		);
	});

	const sockets = new Set<Duplex>();
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.on("error", () => socket.destroy());
		socket.on("close", () => sockets.delete(socket));
	});

	server.on("clientError", (_error, socket) => socket.destroy());

	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;

			resolve({
				port,
				close: () => {
					server.close();
					for (const socket of sockets) socket.destroy();
				},
			});
		});
	});
}

// IMPLEMENTATION --------------------------------------------------------------

export async function browserFetch(
	url: string,
	options: {
		signal?: AbortSignal;
		timeoutMs?: number;
		resolveRequest?: ResolveRequest;
	} = {},
): Promise<BrowserPage> {
	const chrome = findChrome();
	if (!chrome) throw new Error("No browser");

	const dir = await mkdtemp(join(tmpdir(), `${BRAND.slug}-chrome-`));
	const timeoutMs = options.timeoutMs ?? PAGE_TIMEOUT_MS;
	const deadline = Date.now() + timeoutMs;
	const remaining = () => Math.max(1, deadline - Date.now());
	let stderr = "";
	let proxy: BrowserProxy | undefined;
	let child: ReturnType<typeof spawn> | undefined;
	let cdp: Cdp | undefined;
	let targetId: string | undefined;
	let cancelWait: (error: Error) => void = () => {};
	const cancelled = new Promise<never>((_, reject) => {
		cancelWait = reject;
	});

	const abort = () => {
		cancelWait(new Error("Cancelled"));
		if (child) stopProcess(child);
	};

	options.signal?.addEventListener("abort", abort, { once: true });

	try {
		if (options.signal?.aborted) throw new Error("Cancelled");
		proxy = await startProxy(options.resolveRequest);
		child = spawn(
			chrome,
			[
				"--headless=new",
				"--remote-debugging-port=0",
				`--user-data-dir=${dir}`,
				"--no-first-run",
				"--no-default-browser-check",
				"--disable-gpu",
				"--disable-background-networking",
				"--disable-component-update",
				"--disable-sync",
				"--disable-extensions",
				"--disable-default-apps",
				`--proxy-server=http://127.0.0.1:${proxy.port}`,
				"--proxy-bypass-list=<-loopback>",
				"--disable-quic",
				"--mute-audio",
				"--hide-scrollbars",
				"--window-size=1280,720",
				"about:blank",
			],
			{ stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
		);

		child.stderr?.on("data", (chunk: Buffer) => {
			stderr = `${stderr}${chunk.toString("utf8")}`.slice(-2_000);
		});

		const port = await Promise.race([readPort(dir, child), cancelled]);
		const socketUrl = await Promise.race([browserSocket(port), cancelled]);
		cdp = await Promise.race([Cdp.connect(socketUrl), cancelled]);

		const created = await Promise.race([
			cdp.send("Target.createTarget", { url: "about:blank" }),
			cancelled,
		]);
		targetId = String(created.targetId ?? "");
		if (!targetId) throw new Error("Chrome failed");

		const attached = await Promise.race([
			cdp.send("Target.attachToTarget", {
				targetId,
				flatten: true,
			}),
			cancelled,
		]);
		const sessionId = String(attached.sessionId ?? "");
		if (!sessionId) throw new Error("Chrome failed");

		await Promise.race([cdp.send("Page.enable", {}, sessionId), cancelled]);
		await Promise.race([
			cdp.send("Runtime.enable", {}, sessionId),
			cancelled,
		]);
		await Promise.race([
			cdp.send(
				"Page.setLifecycleEventsEnabled",
				{ enabled: true },
				sessionId,
			),
			cancelled,
		]);

		const navigation = await Promise.race([
			cdp.send("Page.navigate", { url }, sessionId),
			cancelled,
		]);

		if (typeof navigation.errorText === "string" && navigation.errorText) {
			throw new Error("Navigation failed");
		}

		const loaded = waitForLoad(cdp, sessionId, remaining());
		await Promise.race([loaded, cancelled]);
		await Promise.race([waitForText(cdp, sessionId, remaining()), cancelled]);

		const html = await Promise.race([
			evaluateString(cdp, sessionId, "document.documentElement.outerHTML"),
			cancelled,
		]);
		const meta = await Promise.race([pageMeta(cdp, sessionId), cancelled]);

		if (!html) throw new Error("Empty document");

		return {
			html,
			finalUrl: meta.finalUrl || url,
			...(meta.title ? { title: meta.title } : {}),
		};
	} finally {
		options.signal?.removeEventListener("abort", abort);

		if (cdp && targetId) {
			await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
		}
		cdp?.close();

		if (child) stopProcess(child);

		proxy?.close();

		await sleep(100);
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}
