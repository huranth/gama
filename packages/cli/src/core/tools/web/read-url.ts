// READ URL --------------------------------------------------------------------

import { readBodyWithin } from "../../../utils/body-limit.ts";
import { stripBom } from "../../../utils/text.ts";
import { MAX_BODY_BYTES } from "./const.ts";
import { pinnedFetch } from "./pinned-fetch.ts";
import type { AddressPolicy, HostLookup, HostPolicy } from "./security/ssrf.ts";

export { isSupportedContentType } from "./content-types.ts";

// CONSTANTS -------------------------------------------------------------------

export const MIN_MAX_CHARS = 1_000;

export const MAX_MAX_CHARS = MAX_BODY_BYTES;

export const FETCH_TIMEOUT_MS = 30_000;

const CHARSET_PATTERN = /charset\s*=\s*["']?([^;"'\s]+)/i;

// TYPES -----------------------------------------------------------------------

export type FetchLike = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

// url result

export interface ReadUrlResult {
	url: string;
	finalUrl: string;
	status: number;
	contentType?: string;
	title?: string;
	description?: string;
	text: string;
	truncated: boolean;
}

export const FETCH_KINDS = {
	blocked: "blocked",
	cancelled: "cancelled",
	contentType: "content-type",
	empty: "empty",
	http: "http",
	invalidUrl: "invalid-url",
	redirectLocation: "redirect-location",
	redirects: "redirects",
	scheme: "scheme",
	timeout: "timeout",
	tooLarge: "too-large",
} as const;

// ERRORS ----------------------------------------------------------------------

export class FetchError extends Error {
	readonly kind: string;

	constructor(kind: string, message: string) {
		super(message);
		this.name = "FetchError";
		this.kind = kind;
	}
}

// header

export function header(headers: Headers, name: string): string | undefined {
	return headers.get(name) ?? undefined;
}

// discard body

export async function discardBody(response: Response): Promise<void> {
	await response.body?.cancel().catch(() => {
		// closed
	});
}

export { stripBom };

// charset

export function charsetOf(contentType: string): string | undefined {
	return CHARSET_PATTERN.exec(contentType)?.[1];
}

// DECODE ----------------------------------------------------------------------

export function decodeBody(body: Uint8Array, contentType: string): string {
	const charset = charsetOf(contentType);
	let text: string;

	try {
		text = new TextDecoder(charset).decode(body);
	} catch {
		// bad charset
		text = new TextDecoder().decode(body);
	}

	return stripBom(text);
}

// BODY ------------------------------------------------------------------------

export async function readResponseBody(
	response: Response,
	maxBytes: number,
): Promise<Uint8Array> {
	const result = await readBodyWithin(response, maxBytes);
	if (result.ok) return result.bytes;

	const detail =
		result.reportedBytes === undefined
			? `Response exceeded ${maxBytes} bytes`
			: `Response is too large (${result.reportedBytes} bytes)`;
	throw new FetchError(
		FETCH_KINDS.tooLarge,
		`${detail}; no partial body is returned`,
	);
}

// header record

function headerRecord(
	headers: RequestInit["headers"],
): Record<string, string> | undefined {
	if (!headers) return undefined;

	const record: Record<string, string> = {};
	new Headers(headers).forEach((value, key) => {
		record[key] = value;
	});

	return record;
}

// TRANSPORT -------------------------------------------------------------------

export function defaultTransport(options: {
	lookupHost?: HostLookup;
	isBlocked?: AddressPolicy;
	trustedHosts?: HostPolicy;
}): FetchLike {
	return async (input, init) =>
		pinnedFetch(String(input), {
			headers: headerRecord(init?.headers),
			signal: init?.signal ?? undefined,
			...options,
		});
}
