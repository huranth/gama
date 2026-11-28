// COLORS ----------------------------------------------------------------------

import {
	linearSrgbToRgb,
	okhslToRgb,
	oklabToLinearSrgb,
	rgbToOkhsl,
	rgbToOklab,
} from "./oklab.ts";
import type { RgbColor } from "./terminal-colors.ts";

// ESCAPES ---------------------------------------------------------------------

export const ANSI_RESET = "\x1b[0m";

export const ANSI_FOREGROUND_RESET = "\x1b[39m";

export const ANSI_CELL_RESET = "\x1b[22;23;24;25;27;28;29;39m";

export const ANSI_BRIGHT_BLACK = "\x1b[90m";

export const ANSI_WHITE = "\x1b[37m";

const NUMBER_PATTERN = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;

const OKLCH_PATTERN = new RegExp(
	`^oklch\\(\\s*(${NUMBER_PATTERN})(%)?\\s+` +
		`(${NUMBER_PATTERN})\\s+(${NUMBER_PATTERN})(?:deg)?\\s*\\)$`,
	"i",
);

const OKHSL_PATTERN = new RegExp(
	`^okhsl\\(\\s*(${NUMBER_PATTERN})(?:deg)?\\s+` +
		`(${NUMBER_PATTERN})(%)?\\s+(${NUMBER_PATTERN})(%)?\\s*\\)$`,
	"i",
);

// COLOR PALETTE ---------------------------------------------------------------

const BASIC_COLORS: readonly RgbColor[] = [
	{ r: 0, g: 0, b: 0 },
	{ r: 128, g: 0, b: 0 },
	{ r: 0, g: 128, b: 0 },
	{ r: 128, g: 128, b: 0 },
	{ r: 0, g: 0, b: 128 },
	{ r: 128, g: 0, b: 128 },
	{ r: 0, g: 128, b: 128 },
	{ r: 192, g: 192, b: 192 },
	{ r: 128, g: 128, b: 128 },
	{ r: 255, g: 0, b: 0 },
	{ r: 0, g: 255, b: 0 },
	{ r: 255, g: 255, b: 0 },
	{ r: 0, g: 0, b: 255 },
	{ r: 255, g: 0, b: 255 },
	{ r: 0, g: 255, b: 255 },
	{ r: 255, g: 255, b: 255 },
];

const CUBE_VALUES = [0, 95, 135, 175, 215, 255] as const;

const GRAY_VALUES = Array.from({ length: 24 }, (_, index) => 8 + index * 10);

// COLOR TYPES -----------------------------------------------------------------

export interface IndexedColor {
	readonly kind: "indexed";
	readonly index: number;
}

// color value

export interface RgbColorValue {
	readonly kind: "rgb";
	readonly r: number;
	readonly g: number;
	readonly b: number;
}

// color value

export interface OklchColorValue {
	readonly kind: "oklch";
	readonly l: number;
	readonly c: number;
	readonly h: number;
}

// color

export type Color = IndexedColor | RgbColorValue | OklchColorValue;

// color mode

export type TerminalColorMode = "256color" | "truecolor";

// mix space

export type ColorMixSpace = "oklch" | "srgb";

// oklch channels

export interface OklchChannels {
	l: number;
	c: number;
	h: number;
}

// okhsl channels

export interface OkhslChannels {
	h: number;
	s: number;
	l: number;
}

// text attributes

export interface TextAttributes {
	bold?: boolean;
	dim?: boolean;
	italic?: boolean;
	underline?: boolean;
	inverse?: boolean;
	strikethrough?: boolean;
}

// text style

export interface TextStyle extends TextAttributes {
	fg?: Color;
	bg?: Color;
}

// CONVERSION AND STYLING ------------------------------------------------------

export function colorToOkhsl(color: Color): OkhslChannels {
	return rgbToOkhsl(colorToRgb(color));
}

// color hex

export function colorToHex(color: Color): string {
	const { r, g, b } = colorToRgb(color);
	const channel = (value: number) =>
		Math.round(value).toString(16).padStart(2, "0");
	return `#${channel(r)}${channel(g)}${channel(b)}`;
}

// color distance

function colorDistance(first: RgbColor, second: RgbColor): number {
	const dr = first.r - second.r;
	const dg = first.g - second.g;
	const db = first.b - second.b;
	return dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
}

// foreground ansi

export function foregroundAnsi(color: Color, mode: TerminalColorMode): string {
	return colorAnsi(color, mode, false);
}

// background ansi

export function backgroundAnsi(color: Color, mode: TerminalColorMode): string {
	return colorAnsi(color, mode, true);
}

// srgb gamut

function isInSrgbGamut(linear: number[]): boolean {
	const epsilon = 1e-7;
	return linear.every(
		(channel) => channel >= -epsilon && channel <= 1 + epsilon,
	);
}

// require finite

function requireFinite(value: number, name: string): void {
	if (!Number.isFinite(value))
		throw new Error(`Bad value for ${name}: ${value}`);
}

// color rgb

export function colorToRgb(color: Color): RgbColor {
	switch (color.kind) {
		case "indexed":
			return indexedToRgb(color.index);
		case "rgb":
			return { r: color.r, g: color.g, b: color.b };
		case "oklch":
			return oklchToRgb(color);
	}
}

// color oklch

export function colorToOklch(color: Color): OklchChannels {
	if (color.kind === "oklch") return { l: color.l, c: color.c, h: color.h };

	const [l, a, b] = rgbToOklab(colorToRgb(color));
	return {
		l,
		c: Math.hypot(a, b),
		h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360,
	};
}

// style text

export function styleText(
	text: string,
	options: TextStyle,
	mode: TerminalColorMode,
): string {
	return styleTextWithAnsi(
		text,
		options.fg && foregroundAnsi(options.fg, mode),
		options.bg && backgroundAnsi(options.bg, mode),
		options,
	);
}

// ANSI ------------------------------------------------------------------------

function rgbToAnsi256(color: RgbColor): number {
	const rIndex = findClosest(CUBE_VALUES, color.r);
	const gIndex = findClosest(CUBE_VALUES, color.g);
	const bIndex = findClosest(CUBE_VALUES, color.b);
	const cubeColor = {
		r: CUBE_VALUES[rIndex],
		g: CUBE_VALUES[gIndex],
		b: CUBE_VALUES[bIndex],
	};
	const cubeIndex = 16 + 36 * rIndex + 6 * gIndex + bIndex;

	const gray = Math.round(0.299 * color.r + 0.587 * color.g + 0.114 * color.b);
	const grayOffset = findClosest(GRAY_VALUES, gray);
	const grayValue = GRAY_VALUES[grayOffset];
	const spread =
		Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b);
	if (
		spread < 10 &&
		colorDistance(color, { r: grayValue, g: grayValue, b: grayValue }) <
			colorDistance(color, cubeColor)
	) {
		return 232 + grayOffset;
	}
	return cubeIndex;
}

// indexed color

export function indexedColor(index: number): IndexedColor {
	if (!Number.isInteger(index) || index < 0 || index > 255) {
		throw new Error(`Bad color index`);
	}
	return Object.freeze({ kind: "indexed", index });
}

// indexed rgb

function indexedToRgb(index: number): RgbColor {
	if (index < 16) return { ...BASIC_COLORS[index] };

	if (index < 232) {
		const cubeIndex = index - 16;
		return {
			r: CUBE_VALUES[Math.floor(cubeIndex / 36)],
			g: CUBE_VALUES[Math.floor((cubeIndex % 36) / 6)],
			b: CUBE_VALUES[cubeIndex % 6],
		};
	}

	const gray = 8 + (index - 232) * 10;
	return { r: gray, g: gray, b: gray };
}

// find closest

function findClosest(values: readonly number[], target: number): number {
	let closestIndex = 0;
	let closestDistance = Infinity;
	for (let index = 0; index < values.length; index++) {
		const distance = Math.abs(target - values[index]);
		if (distance < closestDistance) {
			closestIndex = index;
			closestDistance = distance;
		}
	}
	return closestIndex;
}

// color ansi

function colorAnsi(
	color: Color,
	mode: TerminalColorMode,
	background: boolean,
): string {
	if (color.kind === "indexed")
		return `\x1b[${background ? 48 : 38};5;${color.index}m`;

	const rgb = colorToRgb(color);
	if (mode === "truecolor") {
		const modeCode = background ? 48 : 38;
		const r = Math.round(rgb.r);
		const g = Math.round(rgb.g);
		const b = Math.round(rgb.b);
		return `\x1b[${modeCode};2;${r};${g};${b}m`;
	}
	return `\x1b[${background ? 48 : 38};5;${rgbToAnsi256(rgb)}m`;
}

// CONSTRUCTORS ----------------------------------------------------------------

export function rgbColor(r: number, g: number, b: number): RgbColorValue {
	for (const [name, value] of [
		["r", r],
		["g", g],
		["b", b],
	] as const) {
		requireFinite(value, name);
		if (value < 0 || value > 255) {
			throw new Error(`Bad value: ${value}`);
		}
	}
	return Object.freeze({ kind: "rgb", r, g, b });
}

// oklch color

export function oklchColor(l: number, c: number, h: number): OklchColorValue {
	requireFinite(l, "l");
	requireFinite(c, "c");
	requireFinite(h, "h");
	if (l < 0 || l > 1) throw new Error(`Bad value: ${l}`);
	if (c < 0) throw new Error(`Bad value: ${c}`);
	return Object.freeze({ kind: "oklch", l, c, h: ((h % 360) + 360) % 360 });
}

// mix colors

export function mixColors(
	first: Color,
	second: Color,
	amount: number,
	space: ColorMixSpace = "oklch",
): Color {
	requireFinite(amount, "amount");
	if (amount < 0 || amount > 1) throw new Error(`Bad value: ${amount}`);

	if (space === "srgb") {
		const a = colorToRgb(first);
		const b = colorToRgb(second);
		return rgbColor(
			a.r + (b.r - a.r) * amount,
			a.g + (b.g - a.g) * amount,
			a.b + (b.b - a.b) * amount,
		);
	}

	const a = colorToOklch(first);
	const b = colorToOklch(second);
	const firstHue = a.c < 1e-7 ? b.h : a.h;
	const secondHue = b.c < 1e-7 ? firstHue : b.h;
	const hueDelta = ((secondHue - firstHue + 540) % 360) - 180;
	return oklchColor(
		a.l + (b.l - a.l) * amount,
		a.c + (b.c - a.c) * amount,
		firstHue + hueDelta * amount,
	);
}

// okhsl color

export function okhslColor(h: number, s: number, l: number): RgbColorValue {
	requireFinite(h, "h");
	requireFinite(s, "s");
	requireFinite(l, "l");
	if (s < 0 || s > 1) throw new Error(`Bad value: ${s}`);
	if (l < 0 || l > 1) throw new Error(`Bad value: ${l}`);
	const { r, g, b } = okhslToRgb(h, s, l);
	return rgbColor(r, g, b);
}

// oklch rgb

function oklchToRgb({ l, c, h }: OklchChannels): RgbColor {
	const radians = (h * Math.PI) / 180;
	const cos = Math.cos(radians);
	const sin = Math.sin(radians);
	const atChroma = (chroma: number) =>
		oklabToLinearSrgb([l, chroma * cos, chroma * sin]);

	const direct = atChroma(c);
	if (isInSrgbGamut(direct)) return linearSrgbToRgb(direct);

	let linear = atChroma(0);
	let low = 0;
	let high = c;
	for (let index = 0; index < 20; index++) {
		const chroma = (low + high) / 2;
		const candidate = atChroma(chroma);
		if (isInSrgbGamut(candidate)) {
			low = chroma;
			linear = candidate;
		} else {
			high = chroma;
		}
	}
	return linearSrgbToRgb(linear);
}

// PARSE -----------------------------------------------------------------------

export function parseColor(value: string | number): Color {
	if (typeof value === "number") return indexedColor(value);

	const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value);

	if (hex) {
		const digits =
			hex[1].length === 3
				? [...hex[1]].map((digit) => digit + digit).join("")
				: hex[1];
		return rgbColor(
			Number.parseInt(digits.slice(0, 2), 16),
			Number.parseInt(digits.slice(2, 4), 16),
			Number.parseInt(digits.slice(4, 6), 16),
		);
	}

	const oklch = OKLCH_PATTERN.exec(value);
	if (oklch) {
		const lightness = Number.parseFloat(oklch[1]) / (oklch[2] ? 100 : 1);
		return oklchColor(
			lightness,
			Number.parseFloat(oklch[3]),
			Number.parseFloat(oklch[4]),
		);
	}

	const okhsl = OKHSL_PATTERN.exec(value);
	if (okhsl) {
		const saturation = Number.parseFloat(okhsl[2]) / (okhsl[3] ? 100 : 1);
		const lightness = Number.parseFloat(okhsl[4]) / (okhsl[5] ? 100 : 1);
		return okhslColor(Number.parseFloat(okhsl[1]), saturation, lightness);
	}

	throw new Error(`Bad color`);
}

// text ansi

export function styleTextWithAnsi(
	text: string,
	fgAnsi: string | undefined,
	bgAnsi: string | undefined,
	options: TextAttributes,
): string {
	let prefix = "";
	let suffix = "";
	if (fgAnsi) {
		prefix += fgAnsi;
		suffix = ANSI_FOREGROUND_RESET;
	}
	if (bgAnsi) {
		prefix += bgAnsi;
		suffix = `\x1b[49m${suffix}`;
	}
	if (options.bold) prefix += "\x1b[1m";
	if (options.dim) prefix += "\x1b[2m";
	if (options.bold || options.dim) suffix = `\x1b[22m${suffix}`;
	if (options.italic) {
		prefix += "\x1b[3m";
		suffix = `\x1b[23m${suffix}`;
	}
	if (options.underline) {
		prefix += "\x1b[4m";
		suffix = `\x1b[24m${suffix}`;
	}
	if (options.inverse) {
		prefix += "\x1b[7m";
		suffix = `\x1b[27m${suffix}`;
	}
	if (options.strikethrough) {
		prefix += "\x1b[9m";
		suffix = `\x1b[29m${suffix}`;
	}
	return `${prefix}${text}${suffix}`;
}
