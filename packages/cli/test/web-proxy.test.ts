// WEB PROXY -------------------------------------------------------------------

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	type BrowserProxy,
	startProxy,
} from "../src/core/tools/web/browser.ts";

// CONSTANTS -------------------------------------------------------------------

const TARGET = "pinned.example";

// STATE -----------------------------------------------------------------------

let target: http.Server;
let targetPort = 0;
let hits: { host?: string; path?: string }[] = [];
let proxy: BrowserProxy;

// server
beforeAll(async () => {
	target = http.createServer((req, res) => {
		hits.push({ host: req.headers.host, path: req.url });
		res.writeHead(200, { "content-type": "text/plain" });
		res.end("pinned body");
	});
	await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
	targetPort = (target.address() as AddressInfo).port;
	proxy = await startProxy(async () => ["127.0.0.1"]);
});

afterAll(() => {
	proxy.close();
	target.close();
});

// proxy get

function proxyGet(
	path: string,
	server: BrowserProxy = proxy,
): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const request = http.request(
			{
				host: "127.0.0.1",
				port: server.port,
				path,
				headers: { host: `${TARGET}:${targetPort}` },
			},
			(response) => {
				let body = "";
				response.setEncoding("utf8");
				response.on("data", (chunk: string) => {
					body += chunk;
				});
				response.on("end", () =>
					resolve({ status: response.statusCode ?? 0, body }),
				);
			},
		);
		request.on("error", reject);
		request.end();
	});
}

// tunnel get

function tunnelGet(path: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const request = http.request({
			host: "127.0.0.1",
			port: proxy.port,
			method: "CONNECT",
			path: `${TARGET}:${targetPort}`,
		});

		request.on("connect", (response, socket) => {
			if (response.statusCode !== 200) {
				reject(new Error(`CONNECT ${response.statusCode}`));
				return;
			}

			let body = "";
			socket.setEncoding("utf8");
			socket.on("data", (chunk: string) => {
				body += chunk;
			});
			socket.on("end", () => resolve(body));
			socket.write(
				`GET ${path} HTTP/1.1\r\nHost: ${TARGET}:${targetPort}\r\nConnection: close\r\n\r\n`,
			);
		});
		request.on("error", reject);
		request.end();
	});
}

describe("browser proxy", () => {
	it("forwards http to the resolved address", async () => {
		hits = [];
		const result = await proxyGet(`http://${TARGET}:${targetPort}/page?q=1`);

		expect(result).toEqual({ status: 200, body: "pinned body" });
		expect(hits).toEqual([
			{ host: `${TARGET}:${targetPort}`, path: "/page?q=1" },
		]);
	});

	it("refuses a rejected target", async () => {
		const blocked = await startProxy(async () => {
			throw new Error("Blocked");
		});

		try {
			const result = await proxyGet(
				`http://${TARGET}:${targetPort}/secret`,
				blocked,
			);
			expect(result.status).toBe(403);
		} finally {
			blocked.close();
		}
	});

	it("tunnels connect requests", async () => {
		const body = await tunnelGet("/tunnel");

		expect(body).toContain("pinned body");
	});
});
