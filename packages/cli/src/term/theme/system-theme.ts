// SYSTEM THEME ----------------------------------------------------------------

import {
	colorToOkhsl,
	colorToOklch,
	colorToRgb,
	type OkhslChannels,
	okhslColor,
	oklabToOkhslLightness,
	oklchColor,
	type RgbColor,
	rgbColor,
} from "@huranth/gama-tui";
import type {
	ThemeAppearance,
	ThemeBg,
	ThemeColor,
	ThemeToken,
} from "./theme.ts";

// TYPES -----------------------------------------------------------------------

interface Family {
	hue: number;
	saturation: { min: number; max: number };
	slot: number;
}

// family name

type FamilyName = keyof typeof FAMILIES;

// curve

interface Curve {
	coefficients: number[];
	reachable: [number, number];
}

// level

type Level = keyof typeof LEVELS;

// surface

type Surface = ThemeBg | "background" | "scrollbarTrack";

// rule

interface Rule {
	token: ThemeToken;
	on: Surface[];
	level: Level;
}

// theme input

export interface SystemThemeInput {
	foreground?: RgbColor;
	background?: RgbColor;
	palette?: RgbColor[];
	saturation?: number;
	appearanceHint?: ThemeAppearance;
}

// theme colors

export interface SystemThemeColors {
	colors: Record<ThemeToken, string | number>;
	dim: ThemeColor[];
	appearance: ThemeAppearance | undefined;
}

// source color

interface SourceColor extends OkhslChannels {
	chroma: number;
}

// CONSTANTS -------------------------------------------------------------------

export const SYSTEM_THEME_NAME = "system";

const CHANNEL_MAX = 255;

const HEX_DIGITS = 2;

const PALETTE_SIZE = 16;

const BINARY_STEPS = 20;

const SRGB_THRESHOLD = 0.04045;

const SRGB_DIVISOR = 12.92;

const SRGB_OFFSET = 0.055;

const SRGB_SCALE = 1.055;

const SRGB_GAMMA = 2.4;

const LUMA_R = 0.2126;

const LUMA_G = 0.7152;

const LUMA_B = 0.0722;

const CONTRAST_OFFSET = 0.05;

const LIGHTNESS_GAP = 0.05;

const BELL_CENTER = 0.5;

const BELL_WIDTH = 0.25;

const FAMILIES = {
	neutral: { hue: 230, saturation: { min: 0.02, max: 0.06 }, slot: 8 },
	copper: { hue: 212, saturation: { min: 0.12, max: 0.58 }, slot: 3 },
	sage: { hue: 150, saturation: { min: 0.1, max: 0.48 }, slot: 2 },
	cyan: { hue: 195, saturation: { min: 0.28, max: 0.55 }, slot: 3 },
	brick: { hue: 10, saturation: { min: 0.1, max: 0.9 }, slot: 1 },
	gold: { hue: 70, saturation: { min: 0.4, max: 0.9 }, slot: 3 },
	clay: { hue: 222, saturation: { min: 0.08, max: 0.4 }, slot: 3 },
	iris: { hue: 275, saturation: { min: 0.12, max: 0.44 }, slot: 4 },
	sand: { hue: 85, saturation: { min: 0.06, max: 0.16 }, slot: 3 },
	thinkingSlate: { hue: 230, saturation: { min: 0.06, max: 0.16 }, slot: 3 },
	thinkingCopper: { hue: 222, saturation: { min: 0.14, max: 0.32 }, slot: 3 },
	thinkingAmber: { hue: 214, saturation: { min: 0.25, max: 0.5 }, slot: 3 },
	thinkingGold: { hue: 208, saturation: { min: 0.35, max: 0.65 }, slot: 3 },
	thinkingEmber: { hue: 202, saturation: { min: 0.45, max: 0.78 }, slot: 1 },
	thinkingBrick: { hue: 197, saturation: { min: 0.55, max: 0.88 }, slot: 1 },
} satisfies Record<string, Family>;

const TOKEN_FAMILIES: Record<ThemeToken, FamilyName> = {
	selectedBg: "copper",
	searchMatchBg: "gold",
	promptBg: "sand",
	userMessageBg: "clay",
	customMessageBg: "clay",
	handBg: "iris",
	handChipBg: "copper",
	toolPendingBg: "cyan",
	toolSuccessBg: "sage",
	toolErrorBg: "brick",

	text: "neutral",
	userMessageText: "copper",
	promptText: "copper",
	customMessageText: "neutral",
	toolTitle: "neutral",
	syntaxOperator: "neutral",
	syntaxPunctuation: "neutral",
	muted: "neutral",
	dim: "neutral",
	thinkingText: "neutral",
	toolOutput: "neutral",
	toolCommand: "copper",
	mdLinkUrl: "neutral",
	mdQuote: "neutral",
	mdQuoteBorder: "neutral",
	mdHr: "neutral",
	mdCodeBlockBorder: "neutral",
	toolDiffContext: "neutral",
	syntaxComment: "neutral",
	scrollbarTrack: "neutral",
	scrollbarThumb: "neutral",
	selectionText: "sage",
	searchMatchText: "neutral",
	borderMuted: "neutral",

	accent: "copper",
	borderAccent: "copper",
	customMessageLabel: "gold",
	mdCode: "copper",
	mdListBullet: "copper",
	syntaxType: "copper",
	border: "copper",
	mdLink: "copper",
	syntaxKeyword: "copper",
	syntaxVariable: "copper",
	success: "sage",
	mdCodeBlock: "copper",
	toolDiffAdded: "sage",
	bashMode: "gold",
	syntaxNumber: "gold",
	error: "brick",
	toolDiffRemoved: "brick",
	warning: "gold",
	mdHeading: "copper",
	syntaxFunction: "copper",
	syntaxString: "sage",

	thinkingOff: "neutral",
	thinkingMinimal: "thinkingSlate",
	thinkingLow: "thinkingCopper",
	thinkingMedium: "thinkingAmber",
	thinkingHigh: "thinkingGold",
	thinkingXhigh: "thinkingEmber",
	thinkingMax: "thinkingBrick",
};

const TOKEN_SLOTS: Partial<Record<ThemeToken, number>> = {
	searchMatchBg: 3,
	syntaxNumber: 2,
	syntaxString: 11,
	syntaxFunction: 9,
	mdLink: 11,
	syntaxVariable: 11,
	handBg: 4,
};

// CONSTANTS -------------------------------------------------------------------

const LEVELS = {
	panel: {
		dark: {
			coefficients: [0.29131, -0.39746, 2.33185, -0.85524, -1.2076, 0.86276],
			reachable: [0, 0.979],
		},
		light: {
			coefficients: [
				-3.74073, 27.94549, -78.44258, 112.6798, -79.60015, 22.11277,
			],
			reachable: [0.348, 1],
		},
	},
	track: {
		dark: {
			coefficients: [0.39028, -0.23015, 0.83573, 2.43829, -4.38292, 2.01582],
			reachable: [0, 0.946],
		},
		light: {
			coefficients: [
				-5.24921, 38.37322, -107.28833, 152.10005, -106.17127, 29.18061,
			],
			reachable: [0.368, 1],
		},
	},
	thinking0: {
		dark: {
			coefficients: [
				0.52988, -0.05809, -0.30924, 4.63567, -6.52933, 2.89108,
			],
			reachable: [0, 0.873],
		},
		light: {
			coefficients: [
				-28.27749, 182.85284, -469.62416, 603.15916, -384.59976, 97.35147,
			],
			reachable: [0.51, 1],
		},
	},
	thinking1: {
		dark: {
			coefficients: [0.55278, -0.03667, -0.45659, 4.95347, -6.90265, 3.0706],
			reachable: [0, 0.858],
		},
		light: {
			coefficients: [
				-37.10484, 235.86282, -596.62344, 754.3633, -474.00763, 118.3551,
			],
			reachable: [0.535, 1],
		},
	},
	thinking2: {
		dark: {
			coefficients: [
				0.57486, -0.01765, -0.58987, 5.25227, -7.27175, 3.25532,
			],
			reachable: [0, 0.842],
		},
		light: {
			coefficients: [
				-59.89653, 377.05024, -945.07843, 1182.03145, -734.96375, 181.68658,
			],
			reachable: [0.556, 1],
		},
	},
	thinking3: {
		dark: {
			coefficients: [0.59621, -0.00062, -0.71148, 5.53588, -7.6392, 3.44606],
			reachable: [0, 0.827],
		},
		light: {
			coefficients: [
				-72.07122, 445.84082, -1099.57352, 1353.88793, -829.53392,
				202.26164,
			],
			reachable: [0.58, 1],
		},
	},
	thinking4: {
		dark: {
			coefficients: [0.61691, 0.01462, -0.82288, 5.80651, -8.00641, 3.64333],
			reachable: [0, 0.811],
		},
		light: {
			coefficients: [
				-110.14338, 674.21488, -1645.75941, 2004.32367, -1215.15899,
				293.3183,
			],
			reachable: [0.6, 1],
		},
	},
	thinking5: {
		dark: {
			coefficients: [0.63702, 0.02826, -0.92498, 6.06465, -8.37246, 3.84651],
			reachable: [0, 0.795],
		},
		light: {
			coefficients: [
				-175.47701, 1063.54495, -2570.70594, 3098.80776, -1860.15527,
				444.76392,
			],
			reachable: [0.62, 1],
		},
	},
	thinking6: {
		dark: {
			coefficients: [0.65658, 0.04044, -1.01835, 6.30989, -8.73529, 4.05439],
			reachable: [0, 0.779],
		},
		light: {
			coefficients: [
				-183.81712, 1094.70055, -2602.68539, 3088.71276, -1826.91131,
				430.75931,
			],
			reachable: [0.643, 1],
		},
	},
	subtle: {
		dark: {
			coefficients: [0.56762, -0.02475, -0.5383, 5.12628, -7.10931, 3.17324],
			reachable: [0, 0.848],
		},
		light: {
			coefficients: [
				-232.85459, 1376.54473, -3249.11801, 3827.91186, -2248.29472,
				526.55751,
			],
			reachable: [0.657, 1],
		},
	},
	thumb: {
		dark: {
			coefficients: [0.60323, 0.00278, -0.73328, 5.57157, -7.68067, 3.46933],
			reachable: [0, 0.823],
		},
		light: {
			coefficients: [
				-82.89897, 511.01355, -1255.98095, 1540.76821, -940.68087,
				228.58523,
			],
			reachable: [0.586, 1],
		},
	},
	readable: {
		dark: {
			coefficients: [0.66937, 0.04704, -1.06871, 6.43941, -8.9332, 4.17229],
			reachable: [0, 0.77],
		},
		light: {
			coefficients: [
				-1554.52576, 8733.56817, -19604.93507, 21977.72696, -12300.99599,
				2749.81288,
			],
			reachable: [0.751, 1],
		},
	},
	emphasis: {
		dark: {
			coefficients: [0.7303, 0.07695, -1.31626, 7.1681, -10.14436, 4.92846],
			reachable: [0, 0.712],
		},
		light: {
			coefficients: [
				-4948.31942, 26870.91986, -58334.48399, 63280.17197, -34298.01053,
				7430.30146,
			],
			reachable: [0.811, 1],
		},
	},
	textOnPanel: {
		dark: {
			coefficients: [0.86713, 0.05232, -0.89428, 4.79014, -5.5432, 1.75023],
			reachable: [0, 0.542],
		},
		light: {
			coefficients: [
				-8570.89457, 43954.60805, -90084.00702, 92220.6791, -47152.15802,
				9632.27113,
			],
			reachable: [0.867, 1],
		},
	},
	text: {
		dark: {
			coefficients: [
				0.89242, 0.02311, -0.44862, 2.34417, -0.06084, -2.63844,
			],
			reachable: [0, 0.5],
		},
		light: {
			coefficients: [
				-2004.67048, 6664.47299, -6060.70202, -1792.61209, 5133.82359,
				-1939.85583,
			],
			reachable: [0.894, 1],
		},
	},
} satisfies Record<string, Record<ThemeAppearance, Curve>>;

const TOOL_PANELS: Surface[] = [
	"toolPendingBg",
	"toolSuccessBg",
	"toolErrorBg",
	"handBg",
];

const MESSAGE_PANELS: Surface[] = ["userMessageBg", "customMessageBg"];

const PANELS: ThemeBg[] = [
	"promptBg",
	"userMessageBg",
	"toolPendingBg",
	"toolSuccessBg",
	"toolErrorBg",
	"selectedBg",
	"searchMatchBg",
	"customMessageBg",
	"handBg",
];

const THINKING: ThemeColor[] = [
	"thinkingOff",
	"thinkingMinimal",
	"thinkingLow",
	"thinkingMedium",
	"thinkingHigh",
	"thinkingXhigh",
	"thinkingMax",
];

const THINKING_LEVELS: Level[] = [
	"thinking0",
	"thinking1",
	"thinking2",
	"thinking3",
	"thinking4",
	"thinking5",
	"thinking6",
];

// STATE -----------------------------------------------------------------------

const rulesFor = (tokens: ThemeToken[], on: Surface[], level: Level): Rule[] =>
	tokens.map((token) => ({ token, on, level }));

const RULES: Rule[] = [
	...rulesFor(PANELS, ["background"], "panel"),
	{ token: "text", on: ["background"], level: "text" },
	{ token: "text", on: ["selectedBg"], level: "textOnPanel" },
	{
		token: "userMessageText",
		on: ["background", "userMessageBg", "promptBg"],
		level: "readable",
	},
	{ token: "promptText", on: ["promptBg"], level: "readable" },
	{ token: "toolTitle", on: TOOL_PANELS, level: "textOnPanel" },
	...rulesFor(
		["accent", "success", "error", "warning"],
		["background", "selectedBg", ...TOOL_PANELS],
		"readable",
	),
	{
		token: "muted",
		on: ["background", "selectedBg", "customMessageBg", ...TOOL_PANELS],
		level: "readable",
	},
	{
		token: "dim",
		on: ["background", "selectedBg", "customMessageBg", ...TOOL_PANELS],
		level: "subtle",
	},
	{ token: "thinkingText", on: ["background"], level: "readable" },
	{
		token: "customMessageText",
		on: ["customMessageBg", ...TOOL_PANELS],
		level: "readable",
	},
	{
		token: "customMessageLabel",
		on: ["background", "customMessageBg", "selectedBg", ...TOOL_PANELS],
		level: "readable",
	},
	{
		token: "toolOutput",
		on: ["background", ...TOOL_PANELS],
		level: "readable",
	},
	...rulesFor(
		[
			"mdHeading",
			"mdLink",
			"mdLinkUrl",
			"mdCode",
			"mdQuote",
			"mdCodeBlockBorder",
			"mdListBullet",
		],
		["background", ...MESSAGE_PANELS],
		"readable",
	),
	{
		token: "mdCodeBlock",
		on: ["background", ...MESSAGE_PANELS, ...TOOL_PANELS],
		level: "readable",
	},
	...rulesFor(
		["toolDiffAdded", "toolDiffRemoved", "toolDiffContext"],
		["background", ...TOOL_PANELS],
		"readable",
	),
	...rulesFor(
		[
			"syntaxComment",
			"syntaxKeyword",
			"syntaxFunction",
			"syntaxVariable",
			"syntaxString",
			"syntaxNumber",
			"syntaxType",
			"syntaxOperator",
			"syntaxPunctuation",
		],
		["background", ...MESSAGE_PANELS, ...TOOL_PANELS],
		"readable",
	),
	{ token: "selectionText", on: ["background"], level: "readable" },
	{ token: "searchMatchText", on: ["searchMatchBg"], level: "readable" },
	...rulesFor(
		["bashMode", "border", "borderAccent"],
		["background"],
		"readable",
	),
	{ token: "borderMuted", on: ["background"], level: "subtle" },
	...rulesFor(
		["mdQuoteBorder", "mdHr"],
		["background", ...MESSAGE_PANELS, ...TOOL_PANELS],
		"readable",
	),
	{ token: "scrollbarTrack", on: ["background"], level: "track" },
	{ token: "scrollbarThumb", on: ["scrollbarTrack"], level: "thumb" },
	...THINKING.map(
		(token, index): Rule => ({
			token,
			on: ["background"],
			level: THINKING_LEVELS[index],
		}),
	),
];

const READABLE_FLOOR: Record<ThemeAppearance, Level> = {
	dark: "readable",
	light: "subtle",
};

const FOREGROUND_LEVEL: Level = "emphasis";

const FOREGROUND_TOKENS: ThemeColor[] = ["text", "toolTitle"];

const MIN_TEXT_CONTRAST = 4.5;

// solve order

const SOLVE_ORDER: ThemeToken[] = (() => {
	const order: ThemeToken[] = [];
	const visit = (token: ThemeToken): void => {
		if (order.includes(token)) return;
		for (const rule of RULES) {
			if (rule.token !== token) continue;
			for (const surface of rule.on) {
				if (surface !== "background") visit(surface);
			}
		}
		order.push(token);
	};
	for (const rule of RULES) {
		visit(rule.token);
	}
	return order;
})();

// HELPERS ---------------------------------------------------------------------

function oklabLightness(color: RgbColor): number {
	return colorToOklch(rgbColor(color.r, color.g, color.b)).l;
}

// API -------------------------------------------------------------------------

export function relativeLuminance({ r, g, b }: RgbColor): number {
	const linear = (channel: number) => {
		const value = channel / CHANNEL_MAX;
		if (value <= SRGB_THRESHOLD) return value / SRGB_DIVISOR;
		return ((value + SRGB_OFFSET) / SRGB_SCALE) ** SRGB_GAMMA;
	};
	return LUMA_R * linear(r) + LUMA_G * linear(g) + LUMA_B * linear(b);
}

// PUBLIC API ------------------------------------------------------------------

export function wcagContrast(first: RgbColor, second: RgbColor): number {
	const firstLuminance = relativeLuminance(first);
	const secondLuminance = relativeLuminance(second);

	return (
		(Math.max(firstLuminance, secondLuminance) + CONTRAST_OFFSET) /
		(Math.min(firstLuminance, secondLuminance) + CONTRAST_OFFSET)
	);
}

// terminal appearance

export function terminalAppearance(
	background: RgbColor,
	foreground?: RgbColor,
): ThemeAppearance {
	const white = { r: CHANNEL_MAX, g: CHANNEL_MAX, b: CHANNEL_MAX };
	const black = { r: 0, g: 0, b: 0 };
	const whiteContrast = wcagContrast(white, background);
	const blackContrast = wcagContrast(black, background);
	if (foreground) {
		const foregroundL = oklabLightness(foreground);
		const backgroundL = oklabLightness(background);
		if (Math.abs(foregroundL - backgroundL) > LIGHTNESS_GAP) {
			const appearance = foregroundL > backgroundL ? "dark" : "light";
			const best = appearance === "dark" ? whiteContrast : blackContrast;
			if (best >= MIN_TEXT_CONTRAST) return appearance;
		}
	}
	return whiteContrast >= blackContrast ? "dark" : "light";
}

// clamp

const clamp = (value: number, min: number, max: number) =>
	Math.min(max, Math.max(min, value));

// hex of

function hexOf({ r, g, b }: RgbColor): string {
	const hex = [r, g, b].map((channel) =>
		Math.round(channel).toString(16).padStart(HEX_DIGITS, "0"),
	);
	return `#${hex.join("")}`;
}

// bell weight

function bellWeight(lightness: number): number {
	const gaussian = (x: number): number =>
		Math.exp(-((x - BELL_CENTER) ** 2) / (2 * BELL_WIDTH ** 2));
	return (gaussian(lightness) - gaussian(0)) / (1 - gaussian(0));
}

// saturation curve

function saturationCurve(
	{ saturation: { min, max } }: Family,
	lightness: number,
): number {
	const floor = max > 0 ? min / max : 1;
	return floor + (1 - floor) * bellWeight(lightness);
}

// level target

function levelTarget(
	level: Level,
	appearance: ThemeAppearance,
	surfaceL: number,
): number | undefined {
	const curve: Curve = LEVELS[level][appearance];
	if (surfaceL < curve.reachable[0] || surfaceL > curve.reachable[1])
		return undefined;
	return curve.coefficients.reduce(
		(sum, coefficient, power) => sum + coefficient * surfaceL ** power,
		0,
	);
}

// okhsl of

function okhslOf({ r, g, b }: RgbColor): OkhslChannels {
	return colorToOkhsl(rgbColor(r, g, b));
}

// source of

function sourceOf(color: RgbColor): SourceColor {
	return {
		...okhslOf(color),
		chroma: colorToOklch(rgbColor(color.r, color.g, color.b)).c,
	};
}

// anchored

function anchored(
	source: SourceColor,
	family: Family,
	lightness: number,
	saturation: number,
): RgbColor {
	const anchor = saturationCurve(family, source.l);
	const falloff =
		anchor > 0 ? Math.min(1, saturationCurve(family, lightness) / anchor) : 1;
	const color = okhslColor(
		source.h,
		source.s * falloff * saturation,
		lightness,
	);
	const cap = source.chroma * falloff * saturation;
	const { l, c } = colorToOklch(color);
	return c <= cap ? color : colorToRgb(oklchColor(l, cap, source.h));
}

// text contrast

function withTextContrast(
	color: RgbColor,
	surfaces: RgbColor[],
	lighter: boolean,
): RgbColor {
	const meets = (candidate: RgbColor) =>
		surfaces.every(
			(surface) => wcagContrast(candidate, surface) >= MIN_TEXT_CONTRAST,
		);
	if (meets(color)) return color;
	const { h, s, l } = okhslOf(color);
	const at = (lightness: number) => okhslColor(h, s, lightness);
	const extreme = lighter ? 1 : 0;
	if (!meets(at(extreme))) return at(extreme);
	let [low, high] = [l, extreme];
	for (let index = 0; index < BINARY_STEPS; index++) {
		const middle = (low + high) / 2;
		if (meets(at(middle))) high = middle;
		else low = middle;
	}
	return at(high);
}

// indexed colors

function indexedColors(
	saturation: number,
	appearance: ThemeAppearance | undefined,
): SystemThemeColors {
	const colors = {} as Record<ThemeToken, string | number>;
	const dim: ThemeColor[] = [];
	for (const [token, familyName] of Object.entries(TOKEN_FAMILIES) as [
		ThemeToken,
		FamilyName,
	][]) {
		if (PANELS.includes(token as ThemeBg)) {
			colors[token] = "";
			continue;
		}
		const neutral = familyName === "neutral";
		colors[token] =
			!neutral && saturation > 0
				? (TOKEN_SLOTS[token] ?? FAMILIES[familyName].slot)
				: "";
		if (neutral && !FOREGROUND_TOKENS.includes(token as ThemeColor))
			dim.push(token as ThemeColor);
	}
	return { colors, dim, appearance };
}

// GENERATION ------------------------------------------------------------------

export function generateSystemThemeColors(
	input: SystemThemeInput,
): SystemThemeColors {
	const saturation = clamp(input.saturation ?? 1, 0, 1);
	const { background, foreground } = input;
	if (!background) return indexedColors(saturation, input.appearanceHint);
	const palette =
		input.palette?.length === PALETTE_SIZE
			? input.palette.map(sourceOf)
			: undefined;

	const appearance = terminalAppearance(background, foreground);
	const lighter = appearance === "dark";
	const extreme = lighter ? 1 : 0;
	const backgroundL = oklabLightness(background);

	const paint = (token: ThemeToken, oklabL: number): RgbColor => {
		const lightness = oklabToOkhslLightness(oklabL);
		const family: Family = FAMILIES[TOKEN_FAMILIES[token]];
		if (!palette) {
			const { min, max } = family.saturation;
			return okhslColor(
				family.hue,
				(min + (max - min) * bellWeight(lightness)) * saturation,
				lightness,
			);
		}
		return anchored(
			palette[TOKEN_SLOTS[token] ?? family.slot],
			family,
			lightness,
			saturation,
		);
	};

	const target = (
		level: Level,
		surfaceL: number,
		t: number,
	): number | undefined => {
		const reached = levelTarget(level, appearance, surfaceL);
		if (reached === undefined && t === 0) return undefined;
		const distance = (reached ?? extreme) - surfaceL;
		const floor =
			(levelTarget(READABLE_FLOOR[appearance], appearance, surfaceL) ??
				extreme) - surfaceL;
		const compressed =
			Math.abs(distance) > Math.abs(floor)
				? distance - (distance - floor) * Math.min(t, 1)
				: distance;
		return surfaceL + compressed * (1 - Math.max(0, t - 1));
	};

	const extremeText = lighter
		? { r: CHANNEL_MAX, g: CHANNEL_MAX, b: CHANNEL_MAX }
		: { r: 0, g: 0, b: 0 };
	const readable = (color: RgbColor) =>
		wcagContrast(extremeText, color) >= MIN_TEXT_CONTRAST;
	const limitPanel = (token: ThemeToken, l: number): RgbColor => {
		const color = paint(token, l);
		if (readable(color)) return color;
		let [low, high] = [backgroundL, l];
		for (let index = 0; index < BINARY_STEPS; index++) {
			const middle = (low + high) / 2;
			if (readable(paint(token, middle))) low = middle;
			else high = middle;
		}
		return paint(token, low);
	};

	const solve = (
		t: number,
	): Map<Surface | ThemeToken, RgbColor> | undefined => {
		const colors = new Map<Surface | ThemeToken, RgbColor>([
			["background", background],
		]);
		for (const token of SOLVE_ORDER) {
			const targets: number[] = [];
			for (const rule of RULES) {
				if (rule.token !== token) continue;
				for (const surface of rule.on) {
					const value = target(
						rule.level,
						oklabLightness(colors.get(surface) ?? background),
						t,
					);
					if (value === undefined || value < 0 || value > 1)
						return undefined;
					targets.push(value);
				}
			}
			const level = lighter ? Math.max(...targets) : Math.min(...targets);
			const color = PANELS.includes(token as ThemeBg)
				? limitPanel(token, level)
				: paint(token, level);

			colors.set(token, color);
		}
		return colors;
	};

	let relaxation = 0;
	let colors = solve(0);
	if (!colors) {
		let [low, high] = [0, 2];
		colors = solve(high);
		for (let index = 0; index < BINARY_STEPS; index++) {
			const middle = (low + high) / 2;
			const attempt = solve(middle);
			if (attempt) [high, colors] = [middle, attempt];
			else low = middle;
		}
		relaxation = high;
	}
	const solved = colors ?? new Map<Surface | ThemeToken, RgbColor>();
	const surfacesOf = (token: ThemeToken) =>
		RULES.filter((rule) => rule.token === token).flatMap((rule) =>
			rule.on.map((surface) => solved.get(surface) ?? background),
		);

	const result = {} as Record<ThemeToken, string | number>;
	for (const token of Object.keys(TOKEN_FAMILIES) as ThemeToken[]) {
		const color = solved.get(token);
		result[token] = color ? hexOf(color) : "";
	}

	for (const token of FOREGROUND_TOKENS) {
		const surfaces = surfacesOf(token);
		let text = solved.get(token);
		if (foreground) {
			const targets = surfaces.map((surface) =>
				target(FOREGROUND_LEVEL, oklabLightness(surface), relaxation),
			);
			if (
				targets.every(
					(value) => value !== undefined && value >= 0 && value <= 1,
				)
			) {
				const needed = lighter
					? Math.max(...(targets as number[]))
					: Math.min(...(targets as number[]));
				const foregroundL = oklabLightness(foreground);
				if (lighter ? foregroundL >= needed : foregroundL <= needed) {
					result[token] = "";
					continue;
				}
				text = anchored(
					sourceOf(foreground),
					FAMILIES.neutral,
					oklabToOkhslLightness(needed),
					saturation,
				);
			}
		}
		if (text)
			result[token] = hexOf(withTextContrast(text, surfaces, lighter));
	}
	return { colors: result, dim: [], appearance };
}
