// THEME -----------------------------------------------------------------------

import * as fs from "node:fs";
import * as path from "node:path";
import type { ThinkingLevel } from "@huranth/gama-agent-core";
import {
	backgroundAnsi,
	type Color,
	colorToHex,
	colorToOklch,
	type EditorTheme,
	foregroundAnsi,
	getTerminalColorMode,
	indexedColor,
	type MarkdownTheme,
	mixColors,
	parseColor,
	type RgbColor,
	rgbColor,
	type SelectListTheme,
	type SettingsListTheme,
	styleTextWithAnsi,
	type TerminalColorMode,
	type TerminalColors,
	type TextAttributes,
} from "@huranth/gama-tui";
import { getCustomThemesDir, getThemesDir } from "../../config.ts";
import type { SourceInfo } from "../../core/origin.ts";
import { errorMessage as toErrorMessage } from "../../utils/errors.ts";
import { closeWatcher, watchWithErrorHandler } from "../../utils/fs-watch.ts";
import { highlight, supportsLanguage } from "../../utils/syntax-highlight.ts";
import { stripBom } from "../../utils/text.ts";
import {
	generateSystemThemeColors,
	SYSTEM_THEME_NAME,
	terminalAppearance,
} from "./system-theme.ts";

import type {
	ThemeColorValue as ColorValue,
	ValidatedThemeJson as ThemeJson,
} from "./theme-json.ts";

// CONSTANTS -------------------------------------------------------------------

export const ANSI_RESET = "\x1b[0m";

export const ANSI_NO_BACKGROUND = "\x1b[49m";

const ANSI_NO_FOREGROUND = "\x1b[39m";

const ANSI_PALETTE_SIZE = 16;

const MID_LIGHTNESS = 0.5;

const DIM_MIX = 0.4;

const THEME_RELOAD_DELAY_MS = 100;

export { SYSTEM_THEME_NAME } from "./system-theme.ts";

export const DEFAULT_THEME_NAME = "dark";

export type { ValidatedThemeJson as ThemeJson } from "./theme-json.ts";

// TYPES -----------------------------------------------------------------------

export type ThemeJsonValidator = (label: string, json: unknown) => ThemeJson;

// theme color

export type ThemeColor =
	| "accent"
	| "border"
	| "borderAccent"
	| "borderMuted"
	| "success"
	| "error"
	| "warning"
	| "muted"
	| "dim"
	| "text"
	| "thinkingText"
	| "scrollbarTrack"
	| "scrollbarThumb"
	| "selectionText"
	| "searchMatchText"
	| "userMessageText"
	| "promptText"
	| "customMessageText"
	| "customMessageLabel"
	| "toolTitle"
	| "toolOutput"
	| "toolCommand"
	| "mdHeading"
	| "mdLink"
	| "mdLinkUrl"
	| "mdCode"
	| "mdCodeBlock"
	| "mdCodeBlockBorder"
	| "mdQuote"
	| "mdQuoteBorder"
	| "mdHr"
	| "mdListBullet"
	| "toolDiffAdded"
	| "toolDiffRemoved"
	| "toolDiffContext"
	| "syntaxComment"
	| "syntaxKeyword"
	| "syntaxFunction"
	| "syntaxVariable"
	| "syntaxString"
	| "syntaxNumber"
	| "syntaxType"
	| "syntaxOperator"
	| "syntaxPunctuation"
	| "thinkingOff"
	| "thinkingMinimal"
	| "thinkingLow"
	| "thinkingMedium"
	| "thinkingHigh"
	| "thinkingXhigh"
	| "thinkingMax"
	| "bashMode";

// theme bg

export type ThemeBg =
	| "promptBg"
	| "selectedBg"
	| "searchMatchBg"
	| "userMessageBg"
	| "customMessageBg"
	| "handBg"
	| "handChipBg"
	| "toolPendingBg"
	| "toolSuccessBg"
	| "toolErrorBg";

// theme token

export type ThemeToken = ThemeColor | ThemeBg;

// theme style

export interface ThemeStyle extends TextAttributes {
	fg?: ThemeColor | Color;
	bg?: ThemeBg | Color;
}

// theme color

type OptionalThemeColor =
	| "promptText"
	| "toolCommand"
	| "scrollbarTrack"
	| "scrollbarThumb"
	| "thinkingMax"
	| "selectionText"
	| "searchMatchText";

// theme bg

type OptionalThemeBg = "searchMatchBg" | "promptBg" | "handBg" | "handChipBg";

// theme appearance

export type ThemeAppearance = TerminalTheme;

// theme info

export interface ThemeInfo {
	name: string;
	path: string | undefined;
}

// terminal theme

export type TerminalTheme = "dark" | "light";

// highlight theme

type CliHighlightTheme = Record<string, (s: string) => string>;

let themeJsonValidator: ThemeJsonValidator | undefined;

// json validator

export function setThemeJsonValidator(validator: ThemeJsonValidator): void {
	themeJsonValidator = validator;
}

// READER ----------------------------------------------------------------------

function resolveVarRefs(
	value: ColorValue,
	vars: Record<string, ColorValue>,
	visited = new Set<string>(),
): string | number {
	if (
		typeof value === "number" ||
		value === "" ||
		value.startsWith("#") ||
		/^ok(lch|hsl)\(/i.test(value)
	) {
		return value;
	}
	if (visited.has(value)) {
		throw new Error(`Circular variable: ${value}`);
	}
	if (!(value in vars)) {
		throw new Error(`Missing variable: ${value}`);
	}
	visited.add(value);
	return resolveVarRefs(vars[value], vars, visited);
}

// theme colors

function resolveThemeColors<T extends Record<string, ColorValue>>(
	colors: T,
	vars: Record<string, ColorValue> = {},
): Record<keyof T, string | number> {
	const resolved: Record<string, string | number> = {};
	for (const [key, value] of Object.entries(colors)) {
		resolved[key] = resolveVarRefs(value, vars);
	}
	return resolved as Record<keyof T, string | number>;
}

// color fallbacks

function withThemeColorFallbacks(
	colors: ThemeJson["colors"],
): ThemeJson["colors"] & {
	scrollbarTrack: ColorValue;
	scrollbarThumb: ColorValue;
	thinkingMax: ColorValue;
	searchMatchBg: ColorValue;
	searchMatchText: ColorValue;
	selectionText: ColorValue;
	promptBg: ColorValue;
	handBg: ColorValue;
	handChipBg: ColorValue;
} {
	return {
		...colors,
		scrollbarTrack: colors.scrollbarTrack ?? colors.muted,
		scrollbarThumb: colors.scrollbarThumb ?? colors.text,
		thinkingMax: colors.thinkingMax ?? colors.thinkingXhigh,
		searchMatchBg: colors.searchMatchBg ?? colors.selectedBg,
		searchMatchText: colors.searchMatchText ?? colors.text,
		selectionText: colors.selectionText ?? colors.success,
		promptBg: colors.promptBg ?? colors.userMessageBg,
		handBg: colors.handBg ?? colors.customMessageBg,
		handChipBg: colors.handChipBg ?? colors.customMessageBg,
	};
}

// STATE -----------------------------------------------------------------------

let terminalColors: TerminalColors = {};

let terminalColorsPending = false;

let terminalColorScheme: TerminalTheme | undefined;

// WRITER ----------------------------------------------------------------------

export function setTerminalColors(colors: TerminalColors): void {
	terminalColors = { ...colors };
	terminalColorsPending = false;
}

// color scheme

export function setTerminalColorScheme(
	scheme: TerminalTheme | undefined,
): void {
	terminalColorScheme = scheme;
}

// colors pending

export function markTerminalColorsPending(): void {
	terminalColorsPending = true;
}

const GUESSED_DEFAULT_COLORS: Record<
	ThemeAppearance,
	{ foreground: Color; background: Color }
> = {
	dark: {
		foreground: parseColor("#e5e5e7"),
		background: parseColor("#000000"),
	},
	light: {
		foreground: parseColor("#000000"),
		background: parseColor("#ffffff"),
	},
};

// HELPERS ---------------------------------------------------------------------

function averageLightness(colors: Color[]): number | undefined {
	const fixed = colors.filter(
		(color) => color.kind !== "indexed" || color.index >= ANSI_PALETTE_SIZE,
	);
	if (fixed.length === 0) return undefined;
	return (
		fixed.reduce((sum, color) => sum + colorToOklch(color).l, 0) /
		fixed.length
	);
}

// detect appearance

function detectAppearance(
	foregrounds: Color[],
	backgrounds: Color[],
): ThemeAppearance | undefined {
	const fg = averageLightness(foregrounds);
	const bg = averageLightness(backgrounds);
	if (fg !== undefined && bg !== undefined) return bg < fg ? "dark" : "light";
	if (bg !== undefined) return bg < MID_LIGHTNESS ? "dark" : "light";
	if (fg !== undefined) return fg > MID_LIGHTNESS ? "dark" : "light";
	return undefined;
}

// theme setting

export function parseAutoThemeSetting(
	themeSetting: string | undefined,
): { lightTheme: string; darkTheme: string } | undefined {
	if (!themeSetting) return undefined;
	const slashIndex = themeSetting.indexOf("/");
	if (slashIndex === -1 || themeSetting.indexOf("/", slashIndex + 1) !== -1) {
		return undefined;
	}

	const lightTheme = themeSetting.slice(0, slashIndex).trim();
	const darkTheme = themeSetting.slice(slashIndex + 1).trim();
	if (!lightTheme || !darkTheme) {
		return undefined;
	}
	return { lightTheme, darkTheme };
}

// theme setting

export function resolveThemeSetting(
	themeSetting: string | undefined,
	terminalTheme: TerminalTheme,
): string | undefined {
	const autoTheme = parseAutoThemeSetting(themeSetting);
	if (autoTheme) {
		return terminalTheme === "light"
			? autoTheme.lightTheme
			: autoTheme.darkTheme;
	}
	if (themeSetting?.includes("/")) return undefined;
	if (typeof themeSetting === "string") return themeSetting;
	return undefined;
}

// bg theme

export function detectColorFgBgTheme(
	env: NodeJS.ProcessEnv = process.env,
): TerminalTheme | undefined {
	const bg = env.COLORFGBG?.split(";").at(-1)?.trim();
	if (!bg || !/^\d{1,2}$/.test(bg)) return undefined;
	const index = Number(bg);
	if (index >= ANSI_PALETTE_SIZE) return undefined;
	return index <= 6 || index === 8 ? "dark" : "light";
}

// terminal theme

export function detectTerminalTheme(
	colors: TerminalColors = {},
	reportedScheme?: TerminalTheme,
	env: NodeJS.ProcessEnv = process.env,
): TerminalTheme {
	const { background, foreground } = colors;
	if (background) return terminalAppearance(background, foreground);
	return reportedScheme ?? detectColorFgBgTheme(env) ?? "dark";
}

// terminal theme

export function getTerminalTheme(): TerminalTheme {
	return detectTerminalTheme(terminalColors, terminalColorScheme);
}

// THEME TYPES -----------------------------------------------------------------

export class Theme {
	readonly name?: string;
	readonly sourcePath?: string;
	sourceInfo?: SourceInfo;
	private mode: TerminalColorMode;
	private readonly fgAnsi = new Map<ThemeColor, string>();
	private readonly bgAnsi = new Map<ThemeBg, string>();
	private readonly concreteColors: Partial<Record<ThemeToken, Color>> = {};
	private readonly defaultForegroundTokens: ThemeToken[] = [];
	private readonly defaultBackgroundTokens: ThemeToken[] = [];
	private readonly dimTokens: ReadonlySet<ThemeColor>;
	private readonly ownAppearance: ThemeAppearance | undefined;
	private resolvedColors:
		| {
				terminal: TerminalColors;
				colors: Readonly<Record<ThemeToken, Color>>;
		  }
		| undefined;

	constructor(
		fgColors: Record<
			Exclude<ThemeColor, OptionalThemeColor>,
			string | number
		> &
			Partial<Record<OptionalThemeColor, string | number>>,
		bgColors: Record<Exclude<ThemeBg, OptionalThemeBg>, string | number> &
			Partial<Record<OptionalThemeBg, string | number>>,
		mode: TerminalColorMode,
		options: {
			name?: string;
			sourcePath?: string;
			sourceInfo?: SourceInfo;
			appearance?: ThemeAppearance;
			dim?: readonly ThemeColor[];
		} = {},
	) {
		this.name = options.name;
		this.sourcePath = options.sourcePath;
		this.sourceInfo = options.sourceInfo;
		this.mode = mode;
		this.dimTokens = new Set(options.dim);
		const foregrounds = {
			...fgColors,
			toolCommand: fgColors.toolCommand ?? fgColors.accent,
			scrollbarTrack: fgColors.scrollbarTrack ?? fgColors.muted,
			scrollbarThumb: fgColors.scrollbarThumb ?? fgColors.text,
			thinkingMax: fgColors.thinkingMax ?? fgColors.thinkingXhigh,
			searchMatchText: fgColors.searchMatchText ?? fgColors.text,
			selectionText: fgColors.selectionText ?? fgColors.success,
			promptText: fgColors.promptText ?? fgColors.userMessageText,
		};
		const backgrounds = {
			...bgColors,
			searchMatchBg: bgColors.searchMatchBg ?? bgColors.selectedBg,
			promptBg: bgColors.promptBg ?? bgColors.userMessageBg,
			handBg: bgColors.handBg ?? bgColors.customMessageBg,
			handChipBg: bgColors.handChipBg ?? bgColors.customMessageBg,
		};
		const concreteForegrounds: Color[] = [];
		const concreteBackgrounds: Color[] = [];
		const addToken = (
			token: ThemeToken,
			value: string | number,
			isBackground: boolean,
		): string => {
			if (value === "") {
				(isBackground
					? this.defaultBackgroundTokens
					: this.defaultForegroundTokens
				).push(token);
				return isBackground ? ANSI_NO_BACKGROUND : ANSI_NO_FOREGROUND;
			}
			const color = parseColor(value);
			this.concreteColors[token] = color;
			(isBackground ? concreteBackgrounds : concreteForegrounds).push(color);
			return isBackground
				? backgroundAnsi(color, mode)
				: foregroundAnsi(color, mode);
		};
		for (const [token, value] of Object.entries(foregrounds) as [
			ThemeColor,
			string | number,
		][]) {
			this.fgAnsi.set(token, addToken(token, value, false));
		}
		for (const [token, value] of Object.entries(backgrounds) as [
			ThemeBg,
			string | number,
		][]) {
			this.bgAnsi.set(token, addToken(token, value, true));
		}
		this.ownAppearance =
			options.appearance ??
			detectAppearance(concreteForegrounds, concreteBackgrounds);
	}

	get appearance(): ThemeAppearance {
		return this.ownAppearance ?? getTerminalTheme();
	}

	get colors(): Readonly<Record<ThemeToken, Color>> {
		const terminal = terminalColors;
		if (this.resolvedColors?.terminal !== terminal) {
			const guess = GUESSED_DEFAULT_COLORS[this.appearance];
			const toColor = (rgb: RgbColor | undefined, fallback: Color) =>
				rgb ? rgbColor(rgb.r, rgb.g, rgb.b) : fallback;
			const foreground = toColor(terminal.foreground, guess.foreground);
			const background = toColor(terminal.background, guess.background);
			const colors = { ...this.concreteColors };
			for (const token of this.defaultForegroundTokens) {
				colors[token] = foreground;
			}
			for (const token of this.defaultBackgroundTokens) {
				colors[token] = background;
			}
			for (const token of this.dimTokens) {
				const color = colors[token];
				if (color) colors[token] = mixColors(color, background, DIM_MIX);
			}
			this.resolvedColors = {
				terminal,
				colors: Object.freeze(colors as Record<ThemeToken, Color>),
			};
		}
		return this.resolvedColors.colors;
	}

	style(text: string, options: ThemeStyle): string {
		const { fg, bg } = options;
		if (typeof fg === "string" && this.dimTokens.has(fg))
			options = { ...options, dim: true };
		return styleTextWithAnsi(
			text,
			fg === undefined
				? undefined
				: typeof fg === "string"
					? this.tokenAnsi(this.fgAnsi, fg)
					: foregroundAnsi(fg, this.mode),
			bg === undefined
				? undefined
				: typeof bg === "string"
					? this.tokenAnsi(this.bgAnsi, bg)
					: backgroundAnsi(bg, this.mode),
			options,
		);
	}

	fg(color: ThemeColor, text: string): string {
		const ansi = this.tokenAnsi(this.fgAnsi, color);
		if (this.dimTokens.has(color)) return `${ansi}\x1b[2m${text}\x1b[22;39m`;
		return `${ansi}${text}${ANSI_NO_FOREGROUND}`;
	}

	bg(color: ThemeBg, text: string): string {
		const ansi = this.tokenAnsi(this.bgAnsi, color);
		return `${ansi}${text}${ANSI_NO_BACKGROUND}`;
	}

	private tokenAnsi<T extends ThemeToken>(
		ansi: Map<T, string>,
		token: T,
	): string {
		const value = ansi.get(token);
		if (value === undefined) throw new Error(`Unknown color: ${token}`);
		return value;
	}

	bold(text: string): string {
		return `\x1b[1m${text}\x1b[22m`;
	}

	italic(text: string): string {
		return `\x1b[3m${text}\x1b[23m`;
	}

	inverse(text: string): string {
		return `\x1b[7m${text}\x1b[27m`;
	}

	strikethrough(text: string): string {
		return `\x1b[9m${text}\x1b[29m`;
	}

	getFgAnsi(color: ThemeColor): string {
		const ansi = this.tokenAnsi(this.fgAnsi, color);
		return this.dimTokens.has(color) ? `${ansi}\x1b[2m` : ansi;
	}

	getBgAnsi(color: ThemeBg): string {
		return this.tokenAnsi(this.bgAnsi, color);
	}

	getColorMode(): TerminalColorMode {
		return this.mode;
	}

	getThinkingBorderColor(level: ThinkingLevel): (str: string) => string {
		switch (level) {
			case "off":
				return (str: string) => this.fg("thinkingOff", str);
			case "minimal":
				return (str: string) => this.fg("thinkingMinimal", str);
			case "low":
				return (str: string) => this.fg("thinkingLow", str);
			case "medium":
				return (str: string) => this.fg("thinkingMedium", str);
			case "high":
				return (str: string) => this.fg("thinkingHigh", str);
			case "xhigh":
				return (str: string) => this.fg("thinkingXhigh", str);
			case "max":
				return (str: string) => this.fg("thinkingMax", str);
			default:
				return (str: string) => this.fg("thinkingOff", str);
		}
	}

	getBashModeBorderColor(): (str: string) => string {
		return (str: string) => this.fg("bashMode", str);
	}
}

let BUILTIN_THEMES: Record<string, ThemeJson> | undefined;

// builtin themes

function getBuiltinThemes(): Record<string, ThemeJson> {
	if (!BUILTIN_THEMES) {
		const themesDir = getThemesDir();
		const darkPath = path.join(themesDir, "dark.json");
		const lightPath = path.join(themesDir, "light.json");
		BUILTIN_THEMES = {
			dark: JSON.parse(
				stripBom(fs.readFileSync(darkPath, "utf-8")),
			) as ThemeJson,
			light: JSON.parse(
				stripBom(fs.readFileSync(lightPath, "utf-8")),
			) as ThemeJson,
		};
	}
	return BUILTIN_THEMES;
}

// available themes

export function getAvailableThemes(): string[] {
	return getAvailableThemesWithPaths().map(({ name }) => name);
}

// themes paths

export function getAvailableThemesWithPaths(): ThemeInfo[] {
	const themesDir = getThemesDir();
	const result: ThemeInfo[] = [];
	const seen = new Set<string>();
	const addTheme = (themeInfo: ThemeInfo) => {
		if (seen.has(themeInfo.name)) {
			return;
		}
		seen.add(themeInfo.name);
		result.push(themeInfo);
	};

	addTheme({ name: SYSTEM_THEME_NAME, path: undefined });
	for (const name of Object.keys(getBuiltinThemes())) {
		addTheme({ name, path: path.join(themesDir, `${name}.json`) });
	}

	for (const themeInfo of getCustomThemeInfos()) {
		addTheme(themeInfo);
	}

	for (const [name, theme] of registeredThemes.entries()) {
		addTheme({ name, path: theme.sourcePath });
	}

	return result.sort((a, b) =>
		a.name === SYSTEM_THEME_NAME
			? -1
			: b.name === SYSTEM_THEME_NAME
				? 1
				: a.name.localeCompare(b.name),
	);
}

// theme infos

function getCustomThemeInfos(): ThemeInfo[] {
	const customThemesDir = getCustomThemesDir();
	const result: ThemeInfo[] = [];
	if (!fs.existsSync(customThemesDir)) {
		return result;
	}

	for (const file of fs.readdirSync(customThemesDir)) {
		if (!file.endsWith(".json")) {
			continue;
		}
		const themePath = path.join(customThemesDir, file);
		try {
			const customTheme = loadThemeFromPath(themePath);
			if (customTheme.name) {
				result.push({ name: customTheme.name, path: themePath });
			}
		} catch {
			// best effort
		}
	}
	return result;
}

// name valid

function assertThemeNameIsValid(name: string): void {
	if (name.includes("/")) {
		throw new Error(`Invalid theme name "${name}"`);
	}
}

// PARSE -----------------------------------------------------------------------

function parseThemeJson(label: string, json: unknown): ThemeJson {
	if (themeJsonValidator) return themeJsonValidator(label, json);
	if (typeof json !== "object" || json === null || !("colors" in json)) {
		throw new Error(`Invalid theme: ${label}`);
	}
	return json as ThemeJson;
}

// json content

function parseThemeJsonContent(label: string, content: string): ThemeJson {
	let json: unknown;
	try {
		json = JSON.parse(stripBom(content));
	} catch {
		throw new Error(`Invalid theme: ${label}`);
	}
	return parseThemeJson(label, json);
}

// theme json

function loadThemeJson(name: string): ThemeJson {
	const builtinThemes = getBuiltinThemes();
	if (name in builtinThemes) {
		return builtinThemes[name];
	}
	const registeredTheme = registeredThemes.get(name);
	if (registeredTheme?.sourcePath) {
		const content = fs.readFileSync(registeredTheme.sourcePath, "utf-8");
		return parseThemeJsonContent(registeredTheme.sourcePath, content);
	}
	if (registeredTheme) {
		throw new Error(`Theme not exportable: ${name}`);
	}
	const customThemesDir = getCustomThemesDir();
	const themePath = path.join(customThemesDir, `${name}.json`);
	if (!fs.existsSync(themePath)) {
		throw new Error(`Theme not found: ${name}`);
	}
	const content = fs.readFileSync(themePath, "utf-8");
	return parseThemeJsonContent(name, content);
}

const BACKGROUND_TOKENS: ReadonlySet<string> = new Set<ThemeBg>([
	"promptBg",
	"selectedBg",
	"searchMatchBg",
	"userMessageBg",
	"customMessageBg",
	"handBg",
	"handChipBg",
	"toolPendingBg",
	"toolSuccessBg",
	"toolErrorBg",
]);

// theme colors

function splitThemeColors(colors: Record<string, string | number>): {
	fgColors: Record<ThemeColor, string | number>;
	bgColors: Record<ThemeBg, string | number>;
} {
	const fgColors = {} as Record<ThemeColor, string | number>;
	const bgColors = {} as Record<ThemeBg, string | number>;
	for (const [key, value] of Object.entries(colors)) {
		if (BACKGROUND_TOKENS.has(key)) {
			bgColors[key as ThemeBg] = value;
		} else {
			fgColors[key as ThemeColor] = value;
		}
	}
	return { fgColors, bgColors };
}

// create theme

function createTheme(
	themeJson: ThemeJson,
	mode?: TerminalColorMode,
	sourcePath?: string,
): Theme {
	const colorMode = mode ?? getTerminalColorMode();
	const resolvedColors = resolveThemeColors(
		withThemeColorFallbacks(themeJson.colors),
		themeJson.vars,
	);
	const { fgColors, bgColors } = splitThemeColors(resolvedColors);
	return new Theme(fgColors, bgColors, colorMode, {
		name: themeJson.name,
		sourcePath,
		appearance: themeJson.appearance,
	});
}

// system theme

function createSystemTheme(mode?: TerminalColorMode): Theme {
	const generated = generateSystemThemeColors({
		...terminalColors,
		saturation: terminalColorsPending ? 0 : 1,
		appearanceHint: getTerminalTheme(),
	});
	const { fgColors, bgColors } = splitThemeColors(generated.colors);
	return new Theme(fgColors, bgColors, mode ?? getTerminalColorMode(), {
		name: SYSTEM_THEME_NAME,
		appearance: generated.appearance,
		dim: generated.dim,
	});
}

// theme path

export function loadThemeFromPath(
	themePath: string,
	mode?: TerminalColorMode,
): Theme {
	const content = fs.readFileSync(themePath, "utf-8");
	const themeJson = parseThemeJsonContent(themePath, content);
	return createTheme(themeJson, mode, themePath);
}

// load theme

function loadTheme(name: string, mode?: TerminalColorMode): Theme {
	if (name === SYSTEM_THEME_NAME) return createSystemTheme(mode);
	const registeredTheme = registeredThemes.get(name);
	if (registeredTheme) {
		return registeredTheme;
	}
	const themeJson = loadThemeJson(name);
	return createTheme(themeJson, mode);
}

// theme name

export function getThemeByName(name: string): Theme | undefined {
	try {
		return loadTheme(name);
	} catch {
		// missing
		return undefined;
	}
}

const THEME_KEY = Symbol.for("@huranth/gama-harness:theme");

export const theme: Theme = new Proxy({} as Theme, {
	get(_target, prop) {
		const current = (globalThis as Record<symbol, Theme>)[THEME_KEY];
		if (!current) throw new Error("Theme not initialized");

		return (current as unknown as Record<string | symbol, unknown>)[prop];
	},
});

// WRITERS ---------------------------------------------------------------------

function setGlobalTheme(t: Theme): void {
	(globalThis as Record<symbol, Theme>)[THEME_KEY] = t;
}

let currentThemeName: string | undefined;

let themeWatcher: fs.FSWatcher | undefined;

let themeReloadTimer: NodeJS.Timeout | undefined;

let onThemeChangeCallback: (() => void) | undefined;

const registeredThemes = new Map<string, Theme>();

// registered themes

export function setRegisteredThemes(themes: Theme[]): void {
	registeredThemes.clear();
	for (const theme of themes) {
		if (theme.name) {
			assertThemeNameIsValid(theme.name);
			registeredThemes.set(theme.name, theme);
		}
	}
}

// SELECTION -------------------------------------------------------------------

export function initTheme(
	themeName?: string,
	enableWatcher: boolean = false,
): void {
	const name = themeName ?? DEFAULT_THEME_NAME;
	currentThemeName = name;
	try {
		setGlobalTheme(loadTheme(name));
		if (enableWatcher) {
			startThemeWatcher();
		}
	} catch {
		// fallback
		currentThemeName = SYSTEM_THEME_NAME;
		setGlobalTheme(loadTheme(SYSTEM_THEME_NAME));
	}
}

// set theme

export function setTheme(
	name: string,
	enableWatcher: boolean = false,
): { success: boolean; error?: string } {
	currentThemeName = name;
	try {
		setGlobalTheme(loadTheme(name));
		if (enableWatcher) {
			startThemeWatcher();
		}
		if (onThemeChangeCallback) {
			onThemeChangeCallback();
		}
		return { success: true };
	} catch (error) {
		currentThemeName = SYSTEM_THEME_NAME;
		setGlobalTheme(loadTheme(SYSTEM_THEME_NAME));
		return {
			success: false,
			error: toErrorMessage(error),
		};
	}
}

// theme instance

export function setThemeInstance(themeInstance: Theme): void {
	setGlobalTheme(themeInstance);
	currentThemeName = "<in-memory>";
	stopThemeWatcher();
	if (onThemeChangeCallback) {
		onThemeChangeCallback();
	}
}

// theme change

export function onThemeChange(callback: () => void): void {
	onThemeChangeCallback = callback;
}

// theme watcher

function startThemeWatcher(): void {
	stopThemeWatcher();

	if (
		!currentThemeName ||
		currentThemeName === "dark" ||
		currentThemeName === "light" ||
		currentThemeName === SYSTEM_THEME_NAME
	) {
		return;
	}

	const customThemesDir = getCustomThemesDir();
	const watchedThemeName = currentThemeName;
	const watchedFileName = `${watchedThemeName}.json`;
	const themeFile = path.join(customThemesDir, watchedFileName);

	if (!fs.existsSync(themeFile)) {
		return;
	}

	const scheduleReload = () => {
		if (themeReloadTimer) {
			clearTimeout(themeReloadTimer);
		}
		themeReloadTimer = setTimeout(() => {
			themeReloadTimer = undefined;

			if (currentThemeName !== watchedThemeName) {
				return;
			}

			if (!fs.existsSync(themeFile)) {
				return;
			}

			try {
				const reloadedTheme = loadThemeFromPath(themeFile);
				registeredThemes.set(watchedThemeName, reloadedTheme);
				setGlobalTheme(reloadedTheme);
				if (onThemeChangeCallback) {
					onThemeChangeCallback();
				}
			} catch {
				// best effort
			}
		}, THEME_RELOAD_DELAY_MS);
	};

	themeWatcher =
		watchWithErrorHandler(
			customThemesDir,
			(_eventType, filename) => {
				if (currentThemeName !== watchedThemeName) {
					return;
				}
				if (!filename) {
					scheduleReload();
					return;
				}
				if (filename !== watchedFileName) {
					return;
				}
				scheduleReload();
			},
			() => {
				closeWatcher(themeWatcher);
				themeWatcher = undefined;
			},
		) ?? undefined;
}

// theme watcher

export function stopThemeWatcher(): void {
	if (themeReloadTimer) {
		clearTimeout(themeReloadTimer);
		themeReloadTimer = undefined;
	}
	closeWatcher(themeWatcher);
	themeWatcher = undefined;
}

// theme colors

export function getResolvedThemeColors(
	themeName?: string,
): Record<string, string> {
	const colors = loadTheme(
		themeName ?? currentThemeName ?? SYSTEM_THEME_NAME,
	).colors;
	return Object.fromEntries(
		Object.entries(colors).map(([token, color]) => [
			token,
			colorToHex(color),
		]),
	);
}

// export colors

export function getThemeExportColors(themeName?: string): {
	pageBg?: string;
	cardBg?: string;
	infoBg?: string;
} {
	const name = themeName ?? currentThemeName ?? SYSTEM_THEME_NAME;
	if (name === SYSTEM_THEME_NAME) return {};
	try {
		const themeJson = loadThemeJson(name);
		const exportSection = themeJson.export;
		if (!exportSection) return {};

		const vars = themeJson.vars ?? {};
		const resolve = (value: ColorValue | undefined): string | undefined => {
			if (value === undefined) return undefined;
			const resolved = resolveVarRefs(value, vars);
			if (typeof resolved === "number")
				return colorToHex(indexedColor(resolved));
			if (resolved === "") return undefined;
			if (/^okhsl\(/i.test(resolved))
				return colorToHex(parseColor(resolved));
			return resolved;
		};

		return {
			pageBg: resolve(exportSection.pageBg),
			cardBg: resolve(exportSection.cardBg),
			infoBg: resolve(exportSection.infoBg),
		};
	} catch {
		return {};
	}
}

let cachedHighlightThemeFor: Theme | undefined;

let cachedCliHighlightTheme: CliHighlightTheme | undefined;

// highlight theme

function buildCliHighlightTheme(t: Theme): CliHighlightTheme {
	return {
		keyword: (s: string) => t.fg("syntaxKeyword", s),
		built_in: (s: string) => t.fg("syntaxType", s),
		literal: (s: string) => t.fg("syntaxNumber", s),
		number: (s: string) => t.fg("syntaxNumber", s),
		regexp: (s: string) => t.fg("syntaxString", s),
		string: (s: string) => t.fg("syntaxString", s),
		comment: (s: string) => t.fg("syntaxComment", s),
		doctag: (s: string) => t.fg("syntaxComment", s),
		meta: (s: string) => t.fg("muted", s),
		function: (s: string) => t.fg("syntaxFunction", s),
		title: (s: string) => t.fg("syntaxFunction", s),
		class: (s: string) => t.fg("syntaxType", s),
		type: (s: string) => t.fg("syntaxType", s),
		tag: (s: string) => t.fg("syntaxPunctuation", s),
		name: (s: string) => t.fg("syntaxKeyword", s),
		attr: (s: string) => t.fg("syntaxVariable", s),
		variable: (s: string) => t.fg("syntaxVariable", s),
		params: (s: string) => t.fg("syntaxVariable", s),
		operator: (s: string) => t.fg("syntaxOperator", s),
		punctuation: (s: string) => t.fg("syntaxPunctuation", s),
		emphasis: (s: string) => t.italic(s),
		strong: (s: string) => t.bold(s),
		link: (s: string) => s,
		addition: (s: string) => t.fg("toolDiffAdded", s),
		deletion: (s: string) => t.fg("toolDiffRemoved", s),
	};
}

// highlight theme

function getCliHighlightTheme(t: Theme): CliHighlightTheme {
	if (cachedHighlightThemeFor !== t || !cachedCliHighlightTheme) {
		cachedHighlightThemeFor = t;
		cachedCliHighlightTheme = buildCliHighlightTheme(t);
	}
	return cachedCliHighlightTheme;
}

// highlight lines

function highlightCodeLines(
	code: string,
	lang: string | undefined,
	coloredFallback: boolean,
): string[] {
	const fallback = () =>
		coloredFallback
			? code.split("\n").map((line) => theme.fg("mdCodeBlock", line))
			: code.split("\n");
	const validLang = lang && supportsLanguage(lang) ? lang : undefined;
	if (!validLang) return fallback();

	const opts = {
		language: validLang,
		ignoreIllegals: true,
		theme: getCliHighlightTheme(theme),
	};
	try {
		return highlight(code, opts).split("\n");
	} catch {
		// bad syntax
		return fallback();
	}
}

// highlight code

export function highlightCode(code: string, lang?: string): string[] {
	return highlightCodeLines(code, lang, false);
}

// language path

export function getLanguageFromPath(filePath: string): string | undefined {
	const ext = filePath.split(".").pop()?.toLowerCase();
	if (!ext) return undefined;

	const extToLang: Record<string, string> = {
		ts: "typescript",
		tsx: "typescript",
		js: "javascript",
		jsx: "javascript",
		mjs: "javascript",
		cjs: "javascript",
		py: "python",
		rb: "ruby",
		rs: "rust",
		go: "go",
		java: "java",
		kt: "kotlin",
		swift: "swift",
		c: "c",
		h: "c",
		cpp: "cpp",
		cc: "cpp",
		cxx: "cpp",
		hpp: "cpp",
		cs: "csharp",
		php: "php",
		sh: "bash",
		bash: "bash",
		zsh: "bash",
		fish: "fish",
		ps1: "powershell",
		sql: "sql",
		html: "html",
		htm: "html",
		css: "css",
		scss: "scss",
		sass: "sass",
		less: "less",
		json: "json",
		yaml: "yaml",
		yml: "yaml",
		toml: "toml",
		xml: "xml",
		md: "markdown",
		markdown: "markdown",
		dockerfile: "dockerfile",
		makefile: "makefile",
		cmake: "cmake",
		lua: "lua",
		perl: "perl",
		r: "r",
		scala: "scala",
		clj: "clojure",
		ex: "elixir",
		exs: "elixir",
		erl: "erlang",
		hs: "haskell",
		ml: "ocaml",
		vim: "vim",
		graphql: "graphql",
		proto: "protobuf",
		tf: "hcl",
		hcl: "hcl",
	};

	return extToLang[ext];
}

// STYLES ----------------------------------------------------------------------

export function getMarkdownTheme(): MarkdownTheme {
	return {
		heading: (text: string) => theme.fg("mdHeading", text),
		link: (text: string) => theme.fg("mdLink", text),
		linkUrl: (text: string) => theme.fg("mdLinkUrl", text),
		code: (text: string) => theme.fg("mdCode", text),
		codeBlock: (text: string) => theme.fg("mdCodeBlock", text),
		codeBlockBorder: (text: string) => theme.fg("mdCodeBlockBorder", text),
		quote: (text: string) => theme.fg("mdQuote", text),
		quoteBorder: (text: string) => theme.fg("mdQuoteBorder", text),
		hr: (text: string) => theme.fg("mdHr", text),
		listBullet: (text: string) => theme.fg("mdListBullet", text),
		bold: (text: string) => theme.bold(text),
		italic: (text: string) => theme.italic(text),
		underline: (text: string) => text,
		strikethrough: (text: string) => theme.strikethrough(text),
		highlightCode: (code: string, lang?: string): string[] =>
			highlightCodeLines(code, lang, true),
	};
}

// list theme

export function getSelectListTheme(): SelectListTheme {
	return {
		selectedPrefix: (text: string) => theme.fg("accent", text),
		selectedText: (text: string) =>
			theme.bg("selectedBg", theme.bold(theme.fg("accent", text))),
		currentText: (text: string) => theme.fg("selectionText", text),
		description: (text: string) => theme.fg("muted", text),
		scrollInfo: (text: string) => theme.fg("muted", text),
		noMatch: (text: string) => theme.fg("muted", text),
	};
}

// editor theme

export function getEditorTheme(): EditorTheme {
	return {
		borderColor: (text: string) => theme.fg("borderMuted", text),
		selectList: getSelectListTheme(),
	};
}

// list theme

export function getSettingsListTheme(): SettingsListTheme {
	return {
		label: (text: string, selected: boolean) =>
			selected ? theme.fg("accent", text) : text,
		value: (text: string, selected: boolean) =>
			selected ? theme.fg("accent", text) : theme.fg("muted", text),
		description: (text: string) => theme.fg("dim", text),
		selectedRow: (text: string) => theme.fg("accent", text),
		hint: (text: string) => theme.fg("dim", text),
	};
}
