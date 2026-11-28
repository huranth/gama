// BOILERPLATE -----------------------------------------------------------------

// CONSTANTS -------------------------------------------------------------------

const DROP_TAGS = [
	"head",
	"title",
	"script",
	"style",
	"svg",
	"canvas",
	"iframe",
	"noscript",
	"nav",
	"header",
	"footer",
	"aside",
	"form",
	"button",
	"select",
];

const RAW_TAGS: readonly string[] = ["script", "style"];

const ORPHAN_CLOSE_PATTERN = new RegExp(
	`</(?:${DROP_TAGS.join("|")})\\s*>`,
	"gi",
);

const READABLE_RATIO = 0.1;

const WIKI_PAGE =
	/id=["']mw-content-text|class=["'][^"']*\bmw-parser-output\b/i;

const JUNK_CLASS =
	/\b(?:infobox|taxobox|navbox|vertical-navbox|metadata|ambox|sistersitebox|side-box)\b/i;

// CLEANING --------------------------------------------------------------------

export function stripTags(html: string, replacement = " "): string {
	const lastClose = html.lastIndexOf(">");
	if (lastClose === -1) return html;

	const body = html
		.slice(0, lastClose + 1)
		.replace(/<[^>]*>/g, () => replacement);

	return `${body}${html.slice(lastClose + 1)}`;
}

// ascii lower

function asciiLower(value: string): string {
	return value.replace(/[A-Z]/g, (char) => char.toLowerCase());
}

// orphan closes

function stripOrphanCloses(html: string): string {
	return html.replace(ORPHAN_CLOSE_PATTERN, "\n");
}

// word char

function isWordChar(char: string): boolean {
	return /[a-z0-9_]/i.test(char);
}

// is space

function isSpace(char: string | undefined): boolean {
	return char === " " || char === "\t" || char === "\n" || char === "\r";
}

// like tag

function looksLikeTag(lower: string, position: number): boolean {
	if (lower[position] !== "<") return false;

	const next = lower[position + 1];

	return next === "!" || next === "/" || /[a-z]/i.test(next);
}

// find opener

function findOpener(lower: string, tagName: string, from: number): number {
	const open = `<${tagName}`;
	let index = lower.indexOf(open, from);

	while (index !== -1) {
		const next = lower[index + open.length];

		if (!next || !isWordChar(next)) return index;

		index = lower.indexOf(open, index + 1);
	}

	return -1;
}

// match close

function matchClose(lower: string, position: number, tagName: string): number {
	const close = `</${tagName}`;
	if (!lower.startsWith(close, position)) return -1;

	let index = position + close.length;
	while (isSpace(lower[index])) index += 1;

	return lower[index] === ">" ? index + 1 : -1;
}

// find close

function findClose(lower: string, tagName: string, from: number): number {
	const close = `</${tagName}`;
	let index = lower.indexOf(close, from);

	while (index !== -1) {
		const end = matchClose(lower, index, tagName);

		if (end !== -1) return end;

		index = lower.indexOf(close, index + 1);
	}

	return -1;
}

// find nested

function findNestedClose(lower: string, tagName: string, from: number): number {
	let depth = 1;
	let scan = from;

	while (depth > 0) {
		const open = findOpener(lower, tagName, scan);
		const close = findClose(lower, tagName, scan);
		if (close === -1) return -1;

		if (open !== -1 && open < close) {
			depth += 1;
			scan = open + 1;
		} else {
			depth -= 1;
			if (depth === 0) return close;
			scan = close;
		}
	}

	return -1;
}

// ELEMENTS --------------------------------------------------------------------

export function removeElement(
	html: string,
	tagName: string,
	shouldRemove?: (attrs: string) => boolean,
): string {
	const lower = asciiLower(html);
	let result = "";
	let copyFrom = 0;
	let scan = 0;

	for (;;) {
		const open = findOpener(lower, tagName, scan);
		if (open === -1) break;

		const gt = html.indexOf(">", open);
		if (gt === -1) break;

		const attrs = html.slice(open + tagName.length + 1, gt);
		if (shouldRemove && !shouldRemove(attrs)) {
			scan = open + 1;
			continue;
		}

		const closeEnd = findNestedClose(lower, tagName, gt + 1);
		if (closeEnd === -1) break;

		result += `${html.slice(copyFrom, open)}\n`;
		copyFrom = closeEnd;
		scan = closeEnd;
	}

	return result + html.slice(copyFrom);
}

// LOOSE -----------------------------------------------------------------------

function removeLoose(html: string, tagName: string): string {
	const lower = asciiLower(html);
	let result = "";
	let copyFrom = 0;
	let scan = 0;

	for (;;) {
		const open = findOpener(lower, tagName, scan);
		if (open === -1) break;

		const gt = html.indexOf(">", open);
		if (gt === -1) break;

		let stop = gt + 1;
		while (stop < html.length && !looksLikeTag(lower, stop)) stop += 1;

		const closeEnd = matchClose(lower, stop, tagName);
		if (closeEnd !== -1) stop = closeEnd;

		result += `${html.slice(copyFrom, open)}\n`;
		copyFrom = stop;
		scan = stop;
	}

	return result + html.slice(copyFrom);
}

// is unclosed

function isUnclosed(html: string, tagName: string): boolean {
	const lower = asciiLower(html);
	let opens = 0;
	let scan = 0;

	let gt = lower.indexOf(">");
	for (;;) {
		const open = findOpener(lower, tagName, scan);
		if (open === -1) break;

		const need = open + tagName.length + 1;
		while (gt !== -1 && gt < need) gt = lower.indexOf(">", gt + 1);
		if (gt !== -1) opens += 1;

		scan = open + 1;
	}

	let closes = 0;
	let closeScan = 0;
	for (;;) {
		const closeEnd = findClose(lower, tagName, closeScan);
		if (closeEnd === -1) break;

		closes += 1;
		closeScan = closeEnd;
	}

	return opens > closes;
}

// loose removal

function needsLooseRemoval(html: string, tag: string): boolean {
	if (!RAW_TAGS.includes(tag)) return false;

	return isUnclosed(html, tag);
}

// raw text

function insideRawText(html: string, position: number): boolean {
	const lower = asciiLower(html.slice(0, position));

	for (const tag of RAW_TAGS) {
		let lastOpen = -1;
		let scan = 0;
		for (;;) {
			const found = findOpener(lower, tag, scan);
			if (found === -1) break;

			lastOpen = found;
			scan = found + 1;
		}

		if (lastOpen !== -1 && findClose(lower, tag, lastOpen) === -1)
			return true;
	}

	return false;
}

// tag attribute

function insideTagAttribute(html: string, position: number): boolean {
	let inTag = false;
	let quote = "";

	for (let index = 0; index < position; index += 1) {
		const char = html[index];

		if (!inTag) {
			if (char === "<") {
				inTag = true;
				quote = "";
			}
			continue;
		}

		if (quote) {
			if (char === quote) quote = "";
		} else if (char === '"' || char === "'") {
			quote = char;
		} else if (char === ">") {
			inTag = false;
		}
	}

	return inTag;
}

// NOISE -----------------------------------------------------------------------

function stripDataMw(html: string): string {
	return html.replace(/\sdata-mw\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
}

// strip noise

function stripNoise(html: string): string {
	const cleaned = stripDataMw(html)
		.replace(/<!--[\s\S]*?-->/g, "\n")
		.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "\n")
		.replace(/<!doctype[^>]*>/gi, "\n");

	const unterminated = cleaned.indexOf("<!--");
	const isAttribute =
		unterminated !== -1 && insideTagAttribute(cleaned, unterminated);
	if (
		unterminated !== -1 &&
		!isAttribute &&
		!insideRawText(cleaned, unterminated)
	) {
		return `${cleaned.slice(0, unterminated)}\n`;
	}

	return cleaned;
}

// junk blocks

function dropJunkBlocks(html: string): string {
	if (!WIKI_PAGE.test(html) || !JUNK_CLASS.test(html)) return html;

	let cleaned = html;

	for (const tag of ["table", "div"]) {
		cleaned = removeElement(cleaned, tag, (attrs) => JUNK_CLASS.test(attrs));
	}

	return cleaned;
}

// STRIPPING -------------------------------------------------------------------

function dropBoilerplateTags(html: string): string {
	let cleaned = dropJunkBlocks(html);

	for (const tag of DROP_TAGS) {
		cleaned = needsLooseRemoval(cleaned, tag)
			? removeLoose(cleaned, tag)
			: removeElement(cleaned, tag);
	}

	return stripOrphanCloses(cleaned);
}

// boilerplate loose

function removeBoilerplateLoose(raw: string): string {
	return dropBoilerplateTags(stripNoise(raw));
}

// against unclosed

function guardAgainstUnclosed(raw: string, cleaned: string): string {
	const readable = stripTags(cleaned).length;
	if (readable >= raw.length * READABLE_RATIO) return cleaned;

	return removeBoilerplateLoose(raw);
}

// API -------------------------------------------------------------------------

export function removeBoilerplate(html: string): string {
	const cleaned = dropBoilerplateTags(stripNoise(html));

	return guardAgainstUnclosed(html, cleaned);
}
