// NODE HTTP -------------------------------------------------------------------

import type { ProviderEnv } from "../types.ts";
import { getProviderEnvValue } from "./provider-env.ts";

// CONSTANTS -------------------------------------------------------------------

const DEFAULT_PROXY_PORTS: Record<string, number> = {
	ftp: 21,
	gopher: 70,
	http: 80,
	https: 443,
	ws: 80,
	wss: 443,
};

// RESOLVE ---------------------------------------------------------------------

export const UNSUPPORTED_PROXY_PROTOCOL_MESSAGE = "Unsupported proxy protocol";

// HELPERS ---------------------------------------------------------------------

function stripBrackets(host: string): string {
	return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

// INTERNAL --------------------------------------------------------------------

function parseProxyTargetUrl(targetUrl: string | URL): URL | undefined {
	if (targetUrl instanceof URL) {
		return targetUrl;
	}

	try {
		return new URL(targetUrl);
	} catch {
		// bad url
		return undefined;
	}
}

// proxy env

function getProxyEnv(key: string, env?: ProviderEnv): string {
	const lowercaseKey = key.toLowerCase();
	const uppercaseKey = key.toUpperCase();
	return (
		env?.[lowercaseKey] ||
		env?.[uppercaseKey] ||
		getProviderEnvValue(lowercaseKey) ||
		getProviderEnvValue(uppercaseKey) ||
		""
	);
}

// API -------------------------------------------------------------------------

export function resolveHttpProxyUrlForTarget(
	targetUrl: string | URL,
	env?: ProviderEnv,
): URL | undefined {
	const proxy = getProxyForUrl(targetUrl, env);
	if (!proxy) {
		return undefined;
	}

	let proxyUrl: URL;
	try {
		proxyUrl = new URL(proxy);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`Invalid proxy: ${reason}`);
	}

	if (proxyUrl.protocol !== "http:" && proxyUrl.protocol !== "https:") {
		throw new Error(
			`${UNSUPPORTED_PROXY_PROTOCOL_MESSAGE}: ${proxyUrl.protocol}`,
		);
	}

	return proxyUrl;
}

// PARSE -----------------------------------------------------------------------

function getProxyForUrl(targetUrl: string | URL, env?: ProviderEnv): string {
	const parsedUrl = parseProxyTargetUrl(targetUrl);
	if (!parsedUrl?.protocol || !parsedUrl.host) {
		return "";
	}

	const protocol = parsedUrl.protocol.split(":", 1)[0]!;
	const rawHostname =
		parsedUrl.hostname || parsedUrl.host.replace(/:\d*$/, "");
	const hostname = stripBrackets(rawHostname);
	const requestedPort = Number.parseInt(parsedUrl.port, 10);
	const port = requestedPort || DEFAULT_PROXY_PORTS[protocol] || 0;

	if (!shouldProxyHostname(hostname, port, env)) {
		return "";
	}

	let proxy =
		getProxyEnv(`${protocol}_proxy`, env) || getProxyEnv("all_proxy", env);
	if (proxy && !proxy.includes("://")) {
		proxy = `${protocol}://${proxy}`;
	}
	return proxy;
}

// proxy entry

function parseNoProxyEntry(
	entry: string,
): { host: string; port: number } | undefined {
	const trimmed = entry.trim().toLowerCase();
	if (!trimmed) return undefined;

	if (trimmed.startsWith("[")) {
		const closingBracket = trimmed.indexOf("]");
		if (closingBracket !== -1) {
			const host = trimmed.slice(1, closingBracket);
			const rest = trimmed.slice(closingBracket + 1);

			if (rest.startsWith(":")) {
				const port = Number.parseInt(rest.slice(1), 10);
				return { host, port: Number.isNaN(port) ? 0 : port };
			}

			return { host, port: 0 };
		}
	}

	const isBareIpv6 = trimmed.includes(":") && trimmed.split(":").length > 2;
	if (isBareIpv6) {
		return { host: trimmed, port: 0 };
	}

	const colonIndex = trimmed.lastIndexOf(":");
	if (colonIndex !== -1 && colonIndex === trimmed.indexOf(":")) {
		const host = trimmed.slice(0, colonIndex);
		const port = Number.parseInt(trimmed.slice(colonIndex + 1), 10);

		if (!Number.isNaN(port)) {
			return { host, port };
		}
	}

	return { host: trimmed, port: 0 };
}

// GUARDS ----------------------------------------------------------------------

function shouldProxyHostname(
	hostname: string,
	port: number,
	env?: ProviderEnv,
): boolean {
	const noProxy = getProxyEnv("no_proxy", env).toLowerCase();
	if (!noProxy) {
		return true;
	}

	const entries = noProxy.split(/[,\s]/).filter(Boolean);
	if (entries.includes("*")) return false;

	const normalizedTargetHost = stripBrackets(hostname.toLowerCase());

	return entries.every((entry) => {
		const parsed = parseNoProxyEntry(entry);
		if (!parsed) {
			return true;
		}

		if (parsed.port && parsed.port !== port) {
			return true;
		}

		let domain = stripBrackets(parsed.host);
		if (domain.startsWith("*.")) {
			domain = domain.slice(2);
		} else if (domain.startsWith(".") || domain.startsWith("*")) {
			domain = domain.slice(1);
		}

		if (!domain) {
			return true;
		}

		if (normalizedTargetHost === domain) {
			return false;
		}

		if (normalizedTargetHost.endsWith(`.${domain}`)) {
			return false;
		}

		return true;
	});
}
