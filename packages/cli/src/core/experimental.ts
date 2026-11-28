// EXPERIMENTAL ----------------------------------------------------------------

import { BRAND } from "../config.ts";

export function areExperimentalFeaturesEnabled(): boolean {
	return process.env[BRAND.env.experimental] === "1";
}
