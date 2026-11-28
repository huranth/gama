// TERMINAL IMAGE --------------------------------------------------------------

import { execSync } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { TerminalColorMode } from "./colors.ts";
import { stripControlChars } from "./utils.ts";

// CONSTANTS -------------------------------------------------------------------

const TMUX_PROBE_TIMEOUT_MS = 250;

const MAX_KITTY_IMAGES = 1000;

const MAX_IMAGE_ID = 0xfffffffe;

const DEFAULT_RENDER_WIDTH = 80;

const KITTY_CHUNK_SIZE = 4096;

export const KITTY_PREFIX = "\x1b_G";

const KITTY_CONTROL_PATTERN = /\x1b_G([^;]*);/;

const ITERM2_PREFIX = "\x1b]1337;File=";

// CAPABILITIES ----------------------------------------------------------------

export type ImageProtocol = string | null;

// protocol context

export interface ImageProtocolContext {
	env: NodeJS.ProcessEnv;
	term: string;
	termProgram: string;
}

// encode options

export interface ImageEncodeOptions {
	columns?: number;
	rows?: number;
	imageId?: number;
	moveCursor?: boolean;
	width?: number | string;
	height?: number | string;
	preserveAspectRatio?: boolean;
}

// protocol definition

export interface ImageProtocolDefinition {
	detect: (context: ImageProtocolContext) => boolean;
	encode: (base64Data: string, options: ImageEncodeOptions) => string;
}

// terminal capabilities

export interface TerminalCapabilities {
	images: ImageProtocol;
	trueColor: boolean;
	hyperlinks: boolean;
}

// cell dimensions

export interface CellDimensions {
	widthPx: number;
	heightPx: number;
}

// image dimensions

export interface ImageDimensions {
	widthPx: number;
	heightPx: number;
}

// image options

export interface ImageRenderOptions {
	maxWidthCells?: number;
	maxHeightCells?: number;
	preserveAspectRatio?: boolean;
	imageId?: number;
	moveCursor?: boolean;
	cellDimensions?: CellDimensions;
}

// cell size

export interface ImageCellSize {
	columns: number;
	rows: number;
}

// image metadata

export interface KittyImageMetadata extends ImageCellSize {
	imageId: number;
	widthPx: number;
	heightPx: number;
}

// image metadata

interface RegisteredKittyImageMetadata extends KittyImageMetadata {
	transmissionGeneration: number;
}

// image placement

export interface KittyImagePlacement {
	imageId: number;
	transmissionGeneration: number;
	transmissionBytes: number;
	estimatedDecodedBytes: number;
	rows: number;
	sequence: string;
	replacementLine: string;
}

// STATE -----------------------------------------------------------------------

let cachedCapabilities: TerminalCapabilities | null = null;

let capabilityOverrides: Partial<TerminalCapabilities> = {};

const DEFAULT_CELL_DIMENSIONS: CellDimensions = { widthPx: 9, heightPx: 18 };

let cellDimensions: CellDimensions = { ...DEFAULT_CELL_DIMENSIONS };

// DETECTION AND STATE ---------------------------------------------------------

export function getCellDimensions(): CellDimensions {
	return cellDimensions;
}

// cell dimensions

export function setCellDimensions(dims: CellDimensions): void {
	cellDimensions = dims;
}

const imageProtocols = new Map<string, ImageProtocolDefinition>();

// image protocol

export function registerImageProtocol(
	name: string,
	definition: ImageProtocolDefinition,
): void {
	imageProtocols.set(name.toLowerCase(), definition);
}

// image protocol

export function unregisterImageProtocol(name: string): void {
	imageProtocols.delete(name.toLowerCase());
}

// protocol definition

export function getImageProtocolDefinition(
	name: string,
): ImageProtocolDefinition | undefined {
	return imageProtocols.get(name.toLowerCase());
}

// DETECT ----------------------------------------------------------------------

function detectImageProtocolFromEnvironment(
	env: NodeJS.ProcessEnv,
): ImageProtocol {
	const context: ImageProtocolContext = {
		env,
		term: env.TERM?.toLowerCase() ?? "",
		termProgram: env.TERM_PROGRAM?.toLowerCase() ?? "",
	};
	for (const [name, definition] of imageProtocols) {
		try {
			if (definition.detect(context)) return name;
		} catch {
			// best effort
		}
	}
	return null;
}

// protocol override

function resolveImageProtocolOverride(
	value: string | undefined,
): ImageProtocol | undefined {
	if (value === undefined) return undefined;
	const name = value.toLowerCase();
	if (name === "" || name === "auto") return undefined;
	if (name === "none" || name === "0" || name === "off") return null;
	return imageProtocols.has(name) ? name : undefined;
}

// tmux hyperlinks

function probeTmuxHyperlinks(): boolean {
	try {
		const termfeatures = execSync(
			"tmux display-message -p '#{client_termfeatures}'",
			{
				encoding: "utf8",
				timeout: TMUX_PROBE_TIMEOUT_MS,
				stdio: ["ignore", "pipe", "ignore"],
			},
		);
		return termfeatures
			.split(",")
			.map((feature) => feature.trim())
			.includes("hyperlinks");
	} catch {
		// best effort
		return false;
	}
}

// capabilities environment

function detectCapabilitiesFromEnvironment(
	tmuxForwardsHyperlink: () => boolean,
): TerminalCapabilities {
	const termProgram = process.env.TERM_PROGRAM?.toLowerCase() || "";
	const terminalEmulator = process.env.TERMINAL_EMULATOR?.toLowerCase() || "";
	const term = process.env.TERM?.toLowerCase() || "";
	const colorTerm = process.env.COLORTERM?.toLowerCase() || "";
	const hasTrueColorHint =
		colorTerm === "truecolor" ||
		colorTerm === "24bit" ||
		term.endsWith("-direct");
	const isWindowsConsole = process.platform === "win32";
	const imageCapabilities = () => ({
		images: detectImageProtocolFromEnvironment(process.env),
		trueColor: true,
		hyperlinks: true,
	});

	if (process.env.TMUX || term.startsWith("tmux")) {
		return {
			images: null,
			trueColor: hasTrueColorHint,
			hyperlinks: tmuxForwardsHyperlink(),
		};
	}

	if (term.startsWith("screen")) {
		return { images: null, trueColor: hasTrueColorHint, hyperlinks: false };
	}

	if (process.env.KITTY_WINDOW_ID || termProgram === "kitty") {
		return imageCapabilities();
	}

	if (
		termProgram === "ghostty" ||
		term.includes("ghostty") ||
		process.env.GHOSTTY_RESOURCES_DIR
	) {
		return imageCapabilities();
	}

	if (process.env.WEZTERM_PANE || termProgram === "wezterm") {
		return imageCapabilities();
	}

	if (
		termProgram === "warpterminal" ||
		process.env.WARP_SESSION_ID ||
		process.env.WARP_TERMINAL_SESSION_UUID
	) {
		return imageCapabilities();
	}

	if (process.env.ITERM_SESSION_ID || termProgram === "iterm.app") {
		return imageCapabilities();
	}

	if (process.env.WT_SESSION) {
		return { images: null, trueColor: true, hyperlinks: true };
	}

	if (
		termProgram === "alacritty" ||
		termProgram === "vscode" ||
		termProgram === "zed"
	) {
		return { images: null, trueColor: true, hyperlinks: true };
	}

	if (terminalEmulator === "jetbrains-jediterm") {
		return { images: null, trueColor: true, hyperlinks: false };
	}

	if (isWindowsConsole) {
		return { images: null, trueColor: true, hyperlinks: false };
	}

	return {
		images: detectImageProtocolFromEnvironment(process.env),
		trueColor: hasTrueColorHint,
		hyperlinks: false,
	};
}

// capability override

function parseBooleanCapabilityOverride(
	value: string | undefined,
): boolean | undefined {
	if (value === "1") return true;
	if (value === "0") return false;
	return undefined;
}

// DETECTION -------------------------------------------------------------------

export function detectCapabilities(
	tmuxForwardsHyperlink: () => boolean = probeTmuxHyperlinks,
): TerminalCapabilities {
	const hyperlinks = parseBooleanCapabilityOverride(
		process.env.GAMA_HYPERLINKS,
	);
	const detected = detectCapabilitiesFromEnvironment(
		hyperlinks === undefined ? tmuxForwardsHyperlink : () => hyperlinks,
	);
	const images = resolveImageProtocolOverride(process.env.GAMA_IMAGE_PROTOCOL);
	const trueColor = parseBooleanCapabilityOverride(
		process.env.GAMA_TRUE_COLOR,
	);
	return {
		...detected,
		...(images !== undefined ? { images } : {}),
		...(trueColor !== undefined ? { trueColor } : {}),
		...(hyperlinks !== undefined ? { hyperlinks } : {}),
	};
}

// get capabilities

export function getCapabilities(): TerminalCapabilities {
	if (!cachedCapabilities) {
		const hyperlinks = capabilityOverrides.hyperlinks;
		cachedCapabilities = {
			...detectCapabilities(
				hyperlinks === undefined ? undefined : () => hyperlinks,
			),
			...capabilityOverrides,
		};
	}
	return cachedCapabilities;
}

// color mode

export function getTerminalColorMode(
	capabilities: TerminalCapabilities = getCapabilities(),
): TerminalColorMode {
	return capabilities.trueColor ? "truecolor" : "256color";
}

// capabilities cache

export function resetCapabilitiesCache(): void {
	cachedCapabilities = null;
}

// capability overrides

export function setCapabilityOverrides(
	overrides: Partial<TerminalCapabilities>,
): void {
	if (
		capabilityOverrides.images === overrides.images &&
		capabilityOverrides.trueColor === overrides.trueColor &&
		capabilityOverrides.hyperlinks === overrides.hyperlinks
	) {
		return;
	}
	capabilityOverrides = { ...overrides };
	cachedCapabilities = null;
}

// set capabilities

export function setCapabilities(caps: TerminalCapabilities): void {
	cachedCapabilities = caps;
}

// ENCODING AND LINES ----------------------------------------------------------

export function isImageLine(line: string): boolean {
	return line.includes(KITTY_PREFIX) || line.includes(ITERM2_PREFIX);
}

// ENCODE ----------------------------------------------------------------------

export function allocateImageId(): number {
	return Math.floor(Math.random() * MAX_IMAGE_ID) + 1;
}

// encode kitty

export function encodeKitty(
	base64Data: string,
	options: {
		columns?: number;
		rows?: number;
		imageId?: number;
		moveCursor?: boolean;
	} = {},
): string {
	const params: string[] = ["a=T", "f=100", "q=2"];

	if (options.moveCursor === false) params.push("C=1");
	if (options.columns) params.push(`c=${options.columns}`);
	if (options.rows) params.push(`r=${options.rows}`);
	if (options.imageId) params.push(`i=${options.imageId}`);

	if (base64Data.length <= KITTY_CHUNK_SIZE) {
		return `\x1b_G${params.join(",")};${base64Data}\x1b\\`;
	}

	const chunks: string[] = [];
	let offset = 0;
	let isFirst = true;

	while (offset < base64Data.length) {
		const chunk = base64Data.slice(offset, offset + KITTY_CHUNK_SIZE);
		const isLast = offset + KITTY_CHUNK_SIZE >= base64Data.length;

		if (isFirst) {
			chunks.push(`\x1b_G${params.join(",")},m=1;${chunk}\x1b\\`);
			isFirst = false;
		} else if (isLast) {
			chunks.push(`\x1b_Gm=0;${chunk}\x1b\\`);
		} else {
			chunks.push(`\x1b_Gm=1;${chunk}\x1b\\`);
		}

		offset += KITTY_CHUNK_SIZE;
	}

	return chunks.join("");
}

// kitty image

export function deleteKittyImage(imageId: number): string {
	return `\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`;
}

// kitty images

export function deleteAllKittyImages(): string {
	return "\x1b_Ga=d,d=A,q=2\x1b\\";
}

// kitty placements

export function deleteAllKittyPlacements(): string {
	return "\x1b_Ga=d,d=a,q=2\x1b\\";
}

// encode iterm2

export function encodeITerm2(
	base64Data: string,
	options: {
		width?: number | string;
		height?: number | string;
		name?: string;
		preserveAspectRatio?: boolean;
		inline?: boolean;
	} = {},
): string {
	const params: string[] = [
		`inline=${options.inline !== false ? 1 : 0}`,
		`size=${Buffer.byteLength(base64Data, "base64")}`,
	];

	if (options.width !== undefined) params.push(`width=${options.width}`);
	if (options.height !== undefined) params.push(`height=${options.height}`);
	if (options.name) {
		const nameBase64 = Buffer.from(options.name).toString("base64");
		params.push(`name=${nameBase64}`);
	}
	if (options.preserveAspectRatio === false) {
		params.push("preserveAspectRatio=0");
	}

	return `\x1b]1337;File=${params.join(";")}:${base64Data}\x07`;
}

// CACHE -----------------------------------------------------------------------

const kittyImageMetadata = new Map<number, RegisteredKittyImageMetadata>();

let kittyTransmissionGeneration = 0;

// image metadata

export function registerKittyImageMetadata(metadata: KittyImageMetadata): void {
	kittyTransmissionGeneration += 1;
	kittyImageMetadata.delete(metadata.imageId);
	kittyImageMetadata.set(metadata.imageId, {
		...metadata,
		transmissionGeneration: kittyTransmissionGeneration,
	});
	if (kittyImageMetadata.size > MAX_KITTY_IMAGES) {
		const oldestImageId = kittyImageMetadata.keys().next().value;
		if (oldestImageId !== undefined) kittyImageMetadata.delete(oldestImageId);
	}
}

// metadata controls

function getRegisteredKittyImageMetadataFromControls(
	controls: string,
): RegisteredKittyImageMetadata | undefined {
	const imageId = /(?:^|,)i=(\d+)(?:,|$)/.exec(controls)?.[1];
	return imageId === undefined
		? undefined
		: kittyImageMetadata.get(Number.parseInt(imageId, 10));
}

// image metadata

function getRegisteredKittyImageMetadata(
	line: string,
): RegisteredKittyImageMetadata | undefined {
	const controls = KITTY_CONTROL_PATTERN.exec(line)?.[1];
	return controls === undefined
		? undefined
		: getRegisteredKittyImageMetadataFromControls(controls);
}

// image rows

function getExplicitKittyImageRows(controls: string): number | undefined {
	const value = /(?:^|,)r=(\d+)(?:,|$)/.exec(controls)?.[1];
	if (value === undefined) return undefined;
	const rows = Number.parseInt(value, 10);
	return rows > 0 ? rows : undefined;
}

// rows controls

function getKittyImageRowsFromControls(
	controls: string,
	fallbackRows: number,
): number {
	return getExplicitKittyImageRows(controls) ?? fallbackRows;
}

// image metadata

export function getKittyImageMetadata(
	line: string,
): KittyImageMetadata | undefined {
	const metadata = getRegisteredKittyImageMetadata(line);
	if (!metadata) return undefined;
	return {
		imageId: metadata.imageId,
		columns: metadata.columns,
		rows: metadata.rows,
		widthPx: metadata.widthPx,
		heightPx: metadata.heightPx,
	};
}

// PLACEMENT -------------------------------------------------------------------

const KITTY_PLACEMENT_CONTROL_KEYS = new Set([
	"i",
	"p",
	"x",
	"y",
	"w",
	"h",
	"X",
	"Y",
	"c",
	"r",
	"C",
	"U",
	"z",
	"P",
	"Q",
	"H",
	"V",
]);

// placement rows

export function getKittyImagePlacementRows(line: string): number | undefined {
	const controls = KITTY_CONTROL_PATTERN.exec(line)?.[1];
	if (controls === undefined) return undefined;
	const explicitRows = getExplicitKittyImageRows(controls);
	if (explicitRows !== undefined) return explicitRows;
	return getRegisteredKittyImageMetadataFromControls(controls)?.rows;
}

// image placement

export function getKittyImagePlacement(
	line: string,
): KittyImagePlacement | undefined {
	const match = KITTY_CONTROL_PATTERN.exec(line);
	if (!match) return undefined;
	const metadata = getRegisteredKittyImageMetadataFromControls(match[1]);
	if (!metadata) return undefined;

	let commandStart = match.index;
	let commandControls = match[1];
	let transmissionEnd: number;
	while (true) {
		const terminator = line.indexOf(
			"\x1b\\",
			commandStart + KITTY_PREFIX.length,
		);
		if (terminator === -1) return undefined;
		transmissionEnd = terminator + 2;
		if (!/(?:^|,)m=1(?:,|$)/.test(commandControls)) break;
		commandStart = transmissionEnd;
		if (!line.startsWith(KITTY_PREFIX, commandStart)) return undefined;
		const controlsEnd = line.indexOf(";", commandStart + KITTY_PREFIX.length);
		if (controlsEnd === -1) return undefined;
		commandControls = line.slice(
			commandStart + KITTY_PREFIX.length,
			controlsEnd,
		);
	}

	const controls = match[1]
		.split(",")
		.filter((control) =>
			KITTY_PLACEMENT_CONTROL_KEYS.has(control.split("=", 1)[0] ?? ""),
		);
	const sequence = `\x1b_Ga=p,q=2,${controls.join(",")}\x1b\\`;
	return {
		imageId: metadata.imageId,
		transmissionGeneration: metadata.transmissionGeneration,
		transmissionBytes: transmissionEnd - match.index,
		estimatedDecodedBytes: metadata.widthPx * metadata.heightPx * 4,
		rows: getKittyImageRowsFromControls(match[1], metadata.rows),
		sequence,
		replacementLine: `${line.slice(0, match.index)}${sequence}${line.slice(transmissionEnd)}`,
	};
}

// image line

export function cropKittyImageLine(
	line: string,
	hiddenRows: number,
	visibleRows: number,
): string {
	const metadata = getKittyImageMetadata(line);
	const match = KITTY_CONTROL_PATTERN.exec(line);
	if (
		!metadata ||
		!match ||
		hiddenRows < 0 ||
		hiddenRows >= metadata.rows ||
		visibleRows <= 0
	)
		return line;
	const croppedRows = Math.min(visibleRows, metadata.rows - hiddenRows);
	if (hiddenRows === 0 && croppedRows === metadata.rows) return line;
	const sourceY = Math.floor((metadata.heightPx * hiddenRows) / metadata.rows);
	const sourceEnd = Math.ceil(
		(metadata.heightPx * (hiddenRows + croppedRows)) / metadata.rows,
	);
	const sourceHeight = Math.max(
		1,
		Math.min(metadata.heightPx, sourceEnd) - sourceY,
	);
	const controls = match[1]
		.split(",")
		.filter((control) => !/^[yhr]=/.test(control));
	controls.push(`y=${sourceY}`, `h=${sourceHeight}`, `r=${croppedRows}`);
	const prefix = line.slice(0, match.index);
	const suffix = line.slice(match.index + match[0].length);
	return `${prefix}\x1b_G${controls.join(",")};${suffix}`;
}

// cell count

function chooseLessDistortedCellCount(
	upperCount: number,
	idealCount: number,
): number {
	if (upperCount <= 1) return upperCount;

	const lowerCount = upperCount - 1;
	const upperDistortion = Math.max(
		upperCount / idealCount,
		idealCount / upperCount,
	);
	const lowerDistortion = Math.max(
		lowerCount / idealCount,
		idealCount / lowerCount,
	);
	return lowerDistortion < upperDistortion ? lowerCount : upperCount;
}

// SIZE ------------------------------------------------------------------------

export function calculateImageCellSize(
	imageDimensions: ImageDimensions,
	maxWidthCells: number,
	maxHeightCells?: number,
	cellDimensions: CellDimensions = DEFAULT_CELL_DIMENSIONS,
	optimizeAspectRatio = false,
): ImageCellSize {
	const maxWidth = Math.max(1, Math.floor(maxWidthCells));
	const maxHeight =
		maxHeightCells === undefined
			? undefined
			: Math.max(1, Math.floor(maxHeightCells));
	const imageWidth = Math.max(1, imageDimensions.widthPx);
	const imageHeight = Math.max(1, imageDimensions.heightPx);

	const widthScale = (maxWidth * cellDimensions.widthPx) / imageWidth;
	const heightScale =
		maxHeight === undefined
			? widthScale
			: (maxHeight * cellDimensions.heightPx) / imageHeight;
	const scale = Math.min(widthScale, heightScale);

	const scaledWidthPx = imageWidth * scale;
	const scaledHeightPx = imageHeight * scale;
	let columns = Math.max(
		1,
		Math.min(maxWidth, Math.ceil(scaledWidthPx / cellDimensions.widthPx)),
	);
	const heightRows = scaledHeightPx / cellDimensions.heightPx;
	let rows = Math.max(1, Math.ceil(heightRows));
	if (maxHeight !== undefined) {
		rows = Math.min(maxHeight, rows);
	}

	if (!optimizeAspectRatio) {
		return { columns, rows };
	}

	if (widthScale <= heightScale) {
		const idealRows =
			(columns * cellDimensions.widthPx * imageHeight) /
			(imageWidth * cellDimensions.heightPx);
		rows = chooseLessDistortedCellCount(rows, idealRows);
	} else {
		const idealColumns =
			(rows * cellDimensions.heightPx * imageWidth) /
			(imageHeight * cellDimensions.widthPx);
		columns = chooseLessDistortedCellCount(columns, idealColumns);
	}

	return { columns, rows };
}

// image rows

export function calculateImageRows(
	imageDimensions: ImageDimensions,
	targetWidthCells: number,
	cellDimensions: CellDimensions = DEFAULT_CELL_DIMENSIONS,
): number {
	return calculateImageCellSize(
		imageDimensions,
		targetWidthCells,
		undefined,
		cellDimensions,
	).rows;
}

// PARSE -----------------------------------------------------------------------

export function getPngDimensions(base64Data: string): ImageDimensions | null {
	try {
		const buffer = Buffer.from(base64Data, "base64");

		if (buffer.length < 24) {
			return null;
		}

		if (
			buffer[0] !== 0x89 ||
			buffer[1] !== 0x50 ||
			buffer[2] !== 0x4e ||
			buffer[3] !== 0x47
		) {
			return null;
		}

		const width = buffer.readUInt32BE(16);
		const height = buffer.readUInt32BE(20);

		return { widthPx: width, heightPx: height };
	} catch {
		// best effort
		return null;
	}
}

// jpeg dimensions

export function getJpegDimensions(base64Data: string): ImageDimensions | null {
	try {
		const buffer = Buffer.from(base64Data, "base64");

		if (buffer.length < 2) {
			return null;
		}

		if (buffer[0] !== 0xff || buffer[1] !== 0xd8) {
			return null;
		}

		let offset = 2;
		while (offset < buffer.length - 9) {
			if (buffer[offset] !== 0xff) {
				offset++;
				continue;
			}

			const marker = buffer[offset + 1];

			if (marker >= 0xc0 && marker <= 0xc2) {
				const height = buffer.readUInt16BE(offset + 5);
				const width = buffer.readUInt16BE(offset + 7);
				return { widthPx: width, heightPx: height };
			}

			if (offset + 3 >= buffer.length) {
				return null;
			}
			const length = buffer.readUInt16BE(offset + 2);
			if (length < 2) {
				return null;
			}
			offset += 2 + length;
		}

		return null;
	} catch {
		// best effort
		return null;
	}
}

// gif dimensions

export function getGifDimensions(base64Data: string): ImageDimensions | null {
	try {
		const buffer = Buffer.from(base64Data, "base64");

		if (buffer.length < 10) {
			return null;
		}

		const sig = buffer.slice(0, 6).toString("ascii");
		if (sig !== "GIF87a" && sig !== "GIF89a") {
			return null;
		}

		const width = buffer.readUInt16LE(6);
		const height = buffer.readUInt16LE(8);

		return { widthPx: width, heightPx: height };
	} catch {
		// best effort
		return null;
	}
}

// webp dimensions

export function getWebpDimensions(base64Data: string): ImageDimensions | null {
	try {
		const buffer = Buffer.from(base64Data, "base64");

		if (buffer.length < 30) {
			return null;
		}

		const riff = buffer.slice(0, 4).toString("ascii");
		const webp = buffer.slice(8, 12).toString("ascii");
		if (riff !== "RIFF" || webp !== "WEBP") {
			return null;
		}

		const chunk = buffer.slice(12, 16).toString("ascii");
		if (chunk === "VP8 ") {
			const width = buffer.readUInt16LE(26) & 0x3fff;
			const height = buffer.readUInt16LE(28) & 0x3fff;
			return { widthPx: width, heightPx: height };
		} else if (chunk === "VP8L") {
			if (buffer.length < 25) return null;
			const bits = buffer.readUInt32LE(21);
			const width = (bits & 0x3fff) + 1;
			const height = ((bits >> 14) & 0x3fff) + 1;
			return { widthPx: width, heightPx: height };
		} else if (chunk === "VP8X") {
			const width =
				(buffer[24] | (buffer[25] << 8) | (buffer[26] << 16)) + 1;
			const height =
				(buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)) + 1;
			return { widthPx: width, heightPx: height };
		}

		return null;
	} catch {
		// best effort
		return null;
	}
}

// image dimensions

export function getImageDimensions(
	base64Data: string,
	mimeType: string,
): ImageDimensions | null {
	if (mimeType === "image/png") {
		return getPngDimensions(base64Data);
	}
	if (mimeType === "image/jpeg") {
		return getJpegDimensions(base64Data);
	}
	if (mimeType === "image/gif") {
		return getGifDimensions(base64Data);
	}
	if (mimeType === "image/webp") {
		return getWebpDimensions(base64Data);
	}
	return null;
}

// IMAGE RENDERING -------------------------------------------------------------

export function renderImage(
	base64Data: string,
	imageDimensions: ImageDimensions,
	options: ImageRenderOptions = {},
): {
	sequence: string;
	columns: number;
	rows: number;
	imageId?: number;
} | null {
	const caps = getCapabilities();
	const protocol = caps.images
		? getImageProtocolDefinition(caps.images)
		: undefined;

	if (!caps.images || !protocol) {
		return null;
	}

	const isKitty = caps.images === "kitty";
	const maxWidth = options.maxWidthCells ?? DEFAULT_RENDER_WIDTH;
	const size = calculateImageCellSize(
		imageDimensions,
		maxWidth,
		options.maxHeightCells,
		options.cellDimensions ?? getCellDimensions(),
		isKitty,
	);

	if (isKitty && options.imageId !== undefined) {
		registerKittyImageMetadata({
			imageId: options.imageId,
			columns: size.columns,
			rows: size.rows,
			widthPx: imageDimensions.widthPx,
			heightPx: imageDimensions.heightPx,
		});
	}

	const sequence = protocol.encode(base64Data, {
		columns: size.columns,
		rows: size.rows,
		imageId: options.imageId,
		moveCursor: options.moveCursor,
		width: size.columns,
		height: "auto",
		preserveAspectRatio: options.preserveAspectRatio ?? true,
	});
	return {
		sequence,
		columns: size.columns,
		rows: size.rows,
		...(isKitty ? { imageId: options.imageId } : {}),
	};
}

// hyperlink

export function hyperlink(text: string, url: string): string {
	return `\x1b]8;;${stripControlChars(url)}\x1b\\${text}\x1b]8;;\x1b\\`;
}

// image path

function shortenImagePath(filename: string): string {
	const home = resolve(homedir());
	const file = isAbsolute(filename) ? resolve(filename) : filename;
	if (file.startsWith(`${home}/`) || file.startsWith(`${home}\\`)) {
		const suffix = file.slice(home.length);
		return `~${process.platform === "win32" ? suffix.replaceAll("\\", "/") : suffix}`;
	}
	return filename;
}

// image fallback

export function imageFallback(
	mimeType: string,
	dimensions?: ImageDimensions,
	filename?: string,
): string {
	const parts: string[] = [];
	if (filename) {
		const display = shortenImagePath(filename);
		if (getCapabilities().hyperlinks && isAbsolute(filename)) {
			parts.push(hyperlink(display, pathToFileURL(filename).href));
		} else {
			parts.push(display);
		}
	}
	parts.push(`[${mimeType}]`);
	if (dimensions) parts.push(`${dimensions.widthPx}x${dimensions.heightPx}`);
	return `[Image: ${parts.join(" ")}]`;
}

registerImageProtocol("kitty", {
	detect: ({ env, term, termProgram }) =>
		Boolean(env.KITTY_WINDOW_ID) ||
		termProgram === "kitty" ||
		termProgram === "ghostty" ||
		term.includes("ghostty") ||
		Boolean(env.GHOSTTY_RESOURCES_DIR) ||
		Boolean(env.WEZTERM_PANE) ||
		termProgram === "wezterm" ||
		termProgram === "warpterminal" ||
		Boolean(env.WARP_SESSION_ID) ||
		Boolean(env.WARP_TERMINAL_SESSION_UUID),
	encode: (base64Data, options) => encodeKitty(base64Data, options),
});

registerImageProtocol("iterm2", {
	detect: ({ env, termProgram }) =>
		Boolean(env.ITERM_SESSION_ID) || termProgram === "iterm.app",
	encode: (base64Data, options) => encodeITerm2(base64Data, options),
});
