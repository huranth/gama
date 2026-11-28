// GAMA USER -------------------------------------------------------------------

import { BRAND } from "../config.ts";

// user agent

export function getGamaUserAgent(version: string): string {
	return BRAND.userAgent(version);
}
