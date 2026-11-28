// CONST -----------------------------------------------------------------------

import { BRAND, VERSION } from "../../../config.ts";

export const USER_AGENT = `Mozilla/5.0 (compatible; ${BRAND.appName}ResearchBot/${VERSION})`;

export const MAX_REDIRECTS = 5;

export const MAX_BODY_BYTES = 2_000_000;

export const DEFAULT_MAX_CHARS = MAX_BODY_BYTES;

export const ACCEPT_ENCODING = "gzip, deflate, br";

export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
