#!/usr/bin/env node

// CHECK COMMENTS --------------------------------------------------------------

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";

// CONSTANTS -------------------------------------------------------------------

const root = process.cwd();

const skipDirectories = new Set([
	".agents",
	".claude",
	".coverage",
	".git",
	".freebuff",
	"coverage",
	"dist",
	"install-lock",
	"node_modules",
	"vendor",
]);

const extensions = new Set([
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".mjs",
	".cjs",
	".c",
	".h",
	".m",
	".css",
	".html",
	".ps1",
	".sh",
	".grit",
]);

const hashNames = new Set([
	".gitattributes",
	".gitignore",
	".dockerignore",
	"Dockerfile",
]);

const RULE = /^[-=]{4,}$/;

const LABEL = /^[A-Za-z0-9][A-Za-z0-9 &/()'_:+-]{0,31}$/;

const TITLE = /^[A-Z][A-Z0-9 &/()'_:+-]{0,31}$/;

const MAX_BADGE_WORDS = 3;

const DIRECTIVE =
	/^(?:\/?\s*<reference|@ts-|@type\b|@vitest-|@jest-|@vite-|@webpack|@rollup|biome-ignore|eslint-|prettier-|istanbul|shellcheck|c8 ignore|v8 ignore|#?\s*sourceMappingURL|#\s*region|#\s*endregion|@__PURE__|__PURE__)/;

const failures = [];

// LEXER -----------------------------------------------------------------------

const REGEX_AFTER = new Set([
	"(",
	"[",
	"{",
	",",
	";",
	"=",
	":",
	"!",
	"&",
	"|",
	"?",
	"+",
	"-",
	"*",
	"%",
	"^",
	"~",
	"<",
	">",
]);

const REGEX_KEYWORDS = new Set([
	"return",
	"case",
	"throw",
	"typeof",
	"void",
	"delete",
	"new",
	"in",
	"of",
	"yield",
	"await",
	"instanceof",
]);

// is ident

function isIdent(char) {
	return /[A-Za-z0-9_$]/.test(char);
}

// code comments
function findCodeComments(text) {
	const comments = [];
	let index = 0;
	let state = "code";
	let quote = "";
	let previous = "";
	let commentStart = 0;
	const templates = [];

	const add = (kind, start, end) => {
		comments.push({
			kind,
			start,
			end,
			body: commentBody(text, start, end, kind),
		});
	};

	while (index < text.length) {
		const char = text[index];
		const next = text[index + 1];

		if (state === "line") {
			if (char === "\n") {
				add("line", commentStart, index);
				state = "code";
				previous = "";
			}
			index++;
			continue;
		}

		if (state === "block") {
			if (char === "*" && next === "/") {
				index += 2;
				add("block", commentStart, index);
				state = "code";
				previous = "";
				continue;
			}
			index++;
			continue;
		}

		if (state === "string") {
			if (char === "\\") index += 2;
			else if (char === quote) {
				state = "code";
				previous = "value";
				index++;
			} else if (char === "\n") {
				state = "code";
				previous = "value";
			} else index++;
			continue;
		}

		if (state === "template") {
			if (char === "\\") {
				index += 2;
			} else if (char === "`") {
				state = "code";
				previous = "value";
				index++;
			} else if (char === "$" && next === "{") {
				templates.push(0);
				state = "code";
				previous = "{";
				index += 2;
			} else {
				index++;
			}
			continue;
		}

		if (state === "regex") {
			if (char === "\\") {
				index += 2;
			} else if (char === "[") {
				state = "class";
				index++;
			} else if (char === "/") {
				state = "code";
				previous = "value";
				index++;
				while (index < text.length && /[a-z]/i.test(text[index])) index++;
			} else if (char === "\n") {
				state = "code";
				previous = "value";
			} else {
				index++;
			}
			continue;
		}

		if (state === "class") {
			if (char === "\\") index += 2;
			else if (char === "]") {
				state = "regex";
				index++;
			} else index++;
			continue;
		}

		if (char === "/" && next === "/") {
			state = "line";
			commentStart = index;
			index += 2;
			continue;
		}

		if (char === "/" && next === "*") {
			state = "block";
			commentStart = index;
			index += 2;
			continue;
		}

		if (char === '"' || char === "'") {
			state = "string";
			quote = char;
			index++;
			continue;
		}

		if (char === "`") {
			state = "template";
			index++;
			continue;
		}

		if (
			char === "/" &&
			(previous === "" ||
				REGEX_AFTER.has(previous) ||
				REGEX_KEYWORDS.has(previous))
		) {
			state = "regex";
			index++;
			continue;
		}

		if (templates.length > 0) {
			if (char === "{") templates[templates.length - 1]++;
			else if (char === "}") {
				if (templates[templates.length - 1] === 0) {
					templates.pop();
					state = "template";
					index++;
					continue;
				}
				templates[templates.length - 1]--;
			}
		}

		if (isIdent(char)) {
			const start = index;
			while (index < text.length && isIdent(text[index])) index++;
			const word = text.slice(start, index);
			previous = REGEX_KEYWORDS.has(word) ? word : "value";
			continue;
		}

		if (!/\s/.test(char)) previous = char;
		index++;
	}

	return comments;
}

// comment body
function commentBody(text, start, end, kind) {
	const raw =
		kind === "line"
			? text.slice(start + 2, end)
			: text.slice(start + 2, end - 2);
	return raw.trim();
}

// markup comments
function findMarkupComments(text, html) {
	const comments = [];
	const open = html ? "<!--" : "/*";
	const close = html ? "-->" : "*/";
	let index = 0;
	while ((index = text.indexOf(open, index)) !== -1) {
		const end = text.indexOf(close, index + open.length);
		if (end === -1) break;
		comments.push({
			kind: "block",
			start: index,
			end: end + close.length,
			body: text.slice(index + open.length, end).trim(),
		});
		index = end + close.length;
	}
	return comments;
}

// hash comments
function findHashComments(text) {
	const comments = [];
	let index = 0;
	let quote = "";
	while (index < text.length) {
		const char = text[index];
		if (quote) {
			if (char === "\\") index += 2;
			else {
				if (char === quote) quote = "";
				index++;
			}
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			index++;
			continue;
		}
		if (char === "#" && (index === 0 || /[\s;|&(]/.test(text[index - 1]))) {
			if (index === 0 && text[1] === "!") {
				const newline = text.indexOf("\n", index);
				index = newline === -1 ? text.length : newline + 1;
				continue;
			}
			const newline = text.indexOf("\n", index);
			const end = newline === -1 ? text.length : newline;
			comments.push({
				kind: "line",
				start: index,
				end,
				body: text.slice(index + 1, end).trim(),
			});
			index = end;
			continue;
		}
		index++;
	}
	return comments;
}

// CHECK -----------------------------------------------------------------------

function isHeaderComment(text, comment, comments) {
	let prefix = text.slice(0, comment.start);
	const earlier = comments
		.filter((item) => item.end <= comment.start)
		.sort((a, b) => b.start - a.start);
	for (const item of earlier)
		prefix = prefix.slice(0, item.start) + prefix.slice(item.end);
	prefix = prefix.replace(/^\uFEFF/, "").replace(/^#![^\n]*\n?/, "");
	return prefix.trim() === "";
}

// comments for
function commentsFor(path, text) {
	const extension = extname(path);
	if (extension === ".css") return findMarkupComments(text, false);
	if (extension === ".html") return findMarkupComments(text, true);
	if (
		extension === ".sh" ||
		extension === ".ps1" ||
		hashNames.has(basename(path))
	) {
		return findHashComments(text);
	}
	return findCodeComments(text);
}

// short label
function shortLabel(value) {
	return LABEL.test(value) && value.split(/\s+/).length <= MAX_BADGE_WORDS;
}

// is micro
function isMicro(comment) {
	if (comment.kind !== "line") return false;
	const body = comment.body;
	return LABEL.test(body) && body.split(/\s+/).length <= 2;
}

// is badge
function isBadge(comment, comments, index) {
	const body = comment.body;
	if (RULE.test(body)) return true;

	const trailing = /^(.+?)\s+[-=]{4,}$/.exec(body);
	if (trailing && shortLabel(trailing[1])) return true;

	const centered = /^[-=]{4,}\s+(.+?)\s+[-=]{4,}$/.exec(body);
	if (centered && shortLabel(centered[1])) return true;

	if (!TITLE.test(body)) return false;
	const previous = comments[index - 1];
	const next = comments[index + 1];
	return (
		(previous !== undefined && RULE.test(previous.body)) ||
		(next !== undefined && RULE.test(next.body))
	);
}

// check file
function checkFile(path, text) {
	const comments = commentsFor(path, text);
	for (let index = 0; index < comments.length; index++) {
		const comment = comments[index];
		if (comment.kind === "block" && isHeaderComment(text, comment, comments))
			continue;
		if (isBadge(comment, comments, index)) continue;
		if (DIRECTIVE.test(comment.body)) continue;
		if (isMicro(comment)) continue;
		const line = text.slice(0, comment.start).split("\n").length;
		failures.push(
			`${path}:${line}: comment must be a banner or badge: ${comment.body
				.replace(/\s+/g, " ")
				.slice(0, 100)}`,
		);
	}
}

// WALK ------------------------------------------------------------------------

function walk(directory) {
	if (!existsSync(directory)) return;
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			if (!skipDirectories.has(entry.name)) walk(path);
			continue;
		}
		const extension = extname(path);
		if (!extensions.has(extension) && !hashNames.has(entry.name)) continue;
		if (!statSync(path).isFile()) continue;
		checkFile(
			relative(root, path).split("\\").join("/"),
			readFileSync(path, "utf8"),
		);
	}
}

// MAIN ------------------------------------------------------------------------

walk(root);

if (failures.length === 0) {
	console.log("Comment audit passed");
	process.exit(0);
}

console.error(`Comment audit failed (${failures.length}):`);
for (const failure of failures.slice(0, 100)) console.error(`  ${failure}`);
if (failures.length > 100)
	console.error(`  ... and ${failures.length - 100} more`);
process.exit(1);
