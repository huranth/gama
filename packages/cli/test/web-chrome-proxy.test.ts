// CHROME PROXY CHECK ----------------------------------------------------------

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { browserFetch, findChrome } from "../src/core/tools/web/browser.ts";

let page: http.Server;
let beacon: http.Server;
let pagePort = 0;
let beaconPort = 0;
let beaconHits = 0;

beforeAll(async () => {
	beacon = http.createServer((_req, res) => {
		beaconHits += 1;
		res.end("beacon");
	});
	await new Promise<void>((resolve) => beacon.listen(0, "127.0.0.1", resolve));
	beaconPort = (beacon.address() as AddressInfo).port;

	page = http.createServer((_req, res) => {
		res.writeHead(200, { "content-type": "text/html" });
		res.end(
			`<html><body><p>proxy page renders correctly</p><img src="http://127.0.0.1:${beaconPort}/beacon"></body></html>`,
		);
	});
	await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
	pagePort = (page.address() as AddressInfo).port;
});

afterAll(() => {
	page.closeAllConnections();
	beacon.closeAllConnections();
	page.close();
	beacon.close();
});

it.skipIf(!findChrome())(
	"renders through the proxy and keeps loopback subresources out",
	async () => {
		const rendered = await browserFetch(`http://127.0.0.1:${pagePort}/`, {
			timeoutMs: 15_000,
			resolveRequest: async (url) => {
				if (url.port !== String(pagePort)) throw new Error("Blocked");
				return ["127.0.0.1"];
			},
		});

		expect(rendered.html).toContain("proxy page renders correctly");
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(beaconHits).toBe(0);
	},
);
