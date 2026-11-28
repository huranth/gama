// ENDPOINTS -------------------------------------------------------------------

import { BRAND } from "../config.ts";
import { isRecord } from "../utils/json.ts";
import { readUrl } from "./brand.ts";

// service endpoints

export interface GamaServiceEndpoints {
	updateCheck: string;
	installPing: string;
	shareViewer: string;
	releasesPage: string;
}

declare const GAMA_SERVICE_ENDPOINTS: string | undefined;

const DEFAULT_ENDPOINTS: GamaServiceEndpoints = {
	updateCheck: BRAND.urls.updateCheck,
	installPing: BRAND.urls.installPing,
	shareViewer: BRAND.urls.shareViewer,
	releasesPage: BRAND.urls.releases,
};

const ENDPOINT_KEYS = Object.keys(
	DEFAULT_ENDPOINTS,
) as (keyof GamaServiceEndpoints)[];

let resolvedEndpoints: Readonly<GamaServiceEndpoints> | undefined;

// injected endpoints

function injectedEndpoints(): Partial<GamaServiceEndpoints> {
	if (typeof GAMA_SERVICE_ENDPOINTS === "undefined") return {};

	let parsed: unknown;
	try {
		parsed = JSON.parse(GAMA_SERVICE_ENDPOINTS);
	} catch {
		// bad data
		return {};
	}

	if (!isRecord(parsed)) return {};

	const source = parsed;
	const result: Partial<GamaServiceEndpoints> = {};

	for (const key of ENDPOINT_KEYS) {
		const url = readUrl(source[key]);
		if (url) result[key] = url;
	}

	return result;
}

// READER ----------------------------------------------------------------------

export function getServiceEndpoints(): Readonly<GamaServiceEndpoints> {
	if (!resolvedEndpoints) {
		const merged = { ...DEFAULT_ENDPOINTS, ...injectedEndpoints() };
		resolvedEndpoints = Object.freeze(merged);
	}

	return resolvedEndpoints;
}

// update url

export function getUpdateCheckUrl(): string {
	const override = readUrl(process.env[BRAND.env.updateUrl]);
	return override ?? getServiceEndpoints().updateCheck;
}

// releases url

export function getReleasesUrl(): string {
	const override = readUrl(process.env[BRAND.env.releasesUrl]);
	return override ?? getServiceEndpoints().releasesPage;
}

// base url

export function getShareViewerBaseUrl(): string {
	const override = readUrl(process.env[BRAND.env.shareViewerUrl]);
	return override ?? getServiceEndpoints().shareViewer;
}

// ping url

export function getInstallPingUrl(version: string): string {
	const override = readUrl(process.env[BRAND.env.installPingUrl]);
	const rawBase = (override ?? getServiceEndpoints().installPing).replace(
		/[?&]+$/,
		"",
	);
	const fragmentIndex = rawBase.indexOf("#");
	const base =
		fragmentIndex === -1 ? rawBase : rawBase.slice(0, fragmentIndex);
	const fragment = fragmentIndex === -1 ? "" : rawBase.slice(fragmentIndex);
	const separator = base.includes("?") ? "&" : "?";

	return `${base}${separator}version=${encodeURIComponent(version)}${fragment}`;
}
