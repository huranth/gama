// GLYPHS ----------------------------------------------------------------------

export type GlyphSetName = "unicode" | "ascii";

// glyph set

export interface GlyphSet {
	horizontal: string;
	vertical: string;
	topLeft: string;
	topRight: string;
	bottomLeft: string;
	bottomRight: string;
	teeDown: string;
	teeUp: string;
	teeRight: string;
	teeLeft: string;
	cross: string;
	bullet: string;
	scrollbarThumb: string;
	scrollbarThumbActive: string;
	scrollbarTrack: string;
}

export const UNICODE_GLYPHS: GlyphSet = {
	horizontal: "─",
	vertical: "│",
	topLeft: "┌",
	topRight: "┐",
	bottomLeft: "└",
	bottomRight: "┘",
	teeDown: "┬",
	teeUp: "┴",
	teeRight: "├",
	teeLeft: "┤",
	cross: "┼",
	bullet: "•",
	scrollbarThumb: "┃",
	scrollbarThumbActive: "█",
	scrollbarTrack: "│",
};

export const ASCII_GLYPHS: GlyphSet = {
	horizontal: "-",
	vertical: "|",
	topLeft: "+",
	topRight: "+",
	bottomLeft: "+",
	bottomRight: "+",
	teeDown: "+",
	teeUp: "+",
	teeRight: "+",
	teeLeft: "+",
	cross: "+",
	bullet: "*",
	scrollbarThumb: "|",
	scrollbarThumbActive: "#",
	scrollbarTrack: "|",
};

// glyph choice

export type GlyphChoice = GlyphSetName | GlyphSet;

// HELPERS ---------------------------------------------------------------------

function supportsUnicode(env: NodeJS.ProcessEnv): boolean {
	const term = env.TERM?.toLowerCase() ?? "";
	if (term === "dumb" || term.startsWith("linux")) return false;
	const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
	if (locale === undefined || locale === "") return true;
	return /utf-?8/i.test(locale);
}

// glyph name

export function detectGlyphSetName(
	env: NodeJS.ProcessEnv = process.env,
): GlyphSetName {
	const explicit = env.GAMA_GLYPHS?.toLowerCase();
	if (explicit === "ascii" || explicit === "unicode") return explicit;
	return supportsUnicode(env) ? "unicode" : "ascii";
}

// glyph

export function getGlyphSet(
	choice?: GlyphChoice,
	env: NodeJS.ProcessEnv = process.env,
): GlyphSet {
	if (choice === "ascii") return ASCII_GLYPHS;
	if (choice === "unicode") return UNICODE_GLYPHS;
	if (choice) return choice;
	return detectGlyphSetName(env) === "ascii" ? ASCII_GLYPHS : UNICODE_GLYPHS;
}
