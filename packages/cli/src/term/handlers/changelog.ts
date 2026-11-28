// CHANGELOG -------------------------------------------------------------------

// IMPORTS ---------------------------------------------------------------------

import { PACKAGE_NAME, VERSION } from "../../config.ts";
import {
	fetchChangelogForVersion,
	findChangelogEntry,
	getChangelogPath,
	normalizeChangelogLinks,
	parseChangelog,
} from "../../utils/changelog.ts";
import type { TermApp } from "../app.ts";

// API -------------------------------------------------------------------------

export async function runChangelogCommand(app: TermApp): Promise<void> {
	const release = app.availableRelease;
	const version = release?.version;

	const entries = parseChangelog(getChangelogPath());
	let markdown = release?.note?.trim();
	if (!markdown && version) {
		const localEntry = findChangelogEntry(entries, version);
		if (localEntry)
			markdown = normalizeChangelogLinks(localEntry.content, localEntry);
	}
	if (!markdown && version) {
		markdown = await fetchChangelogForVersion(PACKAGE_NAME, version);
	}
	if (!markdown && !version) {
		const currentEntry = findChangelogEntry(entries, VERSION);
		if (currentEntry)
			markdown = normalizeChangelogLinks(currentEntry.content, currentEntry);
	}

	if (!markdown) {
		app.showWarning(version ? `No changelog: ${version}` : "No changelog");
		return;
	}

	app.showChangelogPanel(version, markdown);
}
