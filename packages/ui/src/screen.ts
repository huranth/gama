// SCREEN ----------------------------------------------------------------------

import { performance } from "node:perf_hooks";
import { isKeyRelease, matchesKey } from "./keys.ts";
import type { Terminal } from "./terminal.ts";
import {
	parseOscColorResponse,
	parseTerminalColorSchemeReport,
	type RgbColor,
	type TerminalColorScheme,
	type TerminalColors,
} from "./terminal-colors.ts";
import {
	getCapabilities,
	isImageLine,
	setCellDimensions,
} from "./terminal-image.ts";
import {
	closeBeforePadding,
	closePadStyles,
	extractSegments,
	normalizeTerminalOutput,
	sliceByColumn,
	sliceWithWidth,
	visibleWidth,
} from "./utils.ts";

// CONSTANTS -------------------------------------------------------------------

const paletteSize = 16;

const colorReplyCount = 2 + paletteSize;

const colorQuery = `\x1b]10;?\x07\x1b]11;?\x07${Array.from(
	{ length: paletteSize },
	(_, index) => `\x1b]4;${index};?\x07`,
).join("")}\x1b[c`;

const deviceAttributesPattern = /^\x1b\[\?[\d;]*c$/;

const cellSizeQuery = "\x1b[16t";

const cellSizeResponsePattern = /^\x1b\[6;(\d+);(\d+)t$/;

const percentPattern = /^(\d+(?:\.\d+)?)%$/;

const defaultOverlayWidth = 80;

const percentScale = 100;

const enableColorScheme = "\x1b[?2031h";

const disableColorScheme = "\x1b[?2031l";

// CONTRACTS -------------------------------------------------------------------

export type TuiMouseEventType =
	| "press"
	| "release"
	| "move"
	| "leave"
	| "drag"
	| "click"
	| "wheel";

// mouse button

export type TuiMouseButton = "left" | "middle" | "right" | "none";

// mouse event

export interface TuiMouseEvent {
	type: TuiMouseEventType;
	button: TuiMouseButton;
	x: number;
	y: number;
	screenX: number;
	screenY: number;
	width: number;
	height: number;
	shift: boolean;
	alt: boolean;
	ctrl: boolean;
	wheelDelta?: number;
	clickCount?: number;
}

// event result

export interface TuiMouseEventResult {
	handled?: boolean;
	capture?: boolean;
	focus?: boolean;
	render?: boolean;
}

// dispatch target

export interface TuiMouseDispatchTarget {
	component: Component;
	originX: number;
	originY: number;
	width: number;
	height: number;
}

// dispatch result

export interface TuiMouseDispatchResult extends TuiMouseEventResult {
	handled: true;
	target: TuiMouseDispatchTarget;
	focusTarget?: Component;
}

// COMPONENT -------------------------------------------------------------------

export interface Component {
	render(width: number): string[];

	handleInput?(data: string): void;

	handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;

	wantsKeyRelease?: boolean;

	invalidate(): void;
}

// selection target

export interface TuiTextSelectionTarget {
	deleteScreenSelection(
		start: { row: number; col: number },
		end: { row: number; col: number },
	): boolean;
}

// selection hit

export interface TuiTextSelectionHit {
	target: TuiTextSelectionTarget;
	row: number;
	col: number;
	lines: readonly string[];
}

// selection host

export interface TuiTextSelectionHost {
	resolveTextSelectionTarget?(
		x: number,
		y: number,
		width: number,
	): TuiTextSelectionHit | undefined;
}

// listener result

export type TuiInputListenerResult =
	| { consume?: boolean; data?: string }
	| undefined;

// input listener

export type TuiInputListener = (data: string) => TuiInputListenerResult;

// color query

type PendingTerminalColorQuery = {
	foreground?: RgbColor;
	background?: RgbColor;
	palette: Array<RgbColor | undefined>;
	replied: Set<string>;
	deliver: ((colors: TerminalColors) => void) | undefined;
	timer: NodeJS.Timeout | undefined;
};

// focusable

export interface Focusable {
	focused: boolean;
}

// OVERLAYS AND TUI ------------------------------------------------------------

export type OverlayAnchor =
	| "center"
	| "top-left"
	| "top-right"
	| "bottom-left"
	| "bottom-right"
	| "top-center"
	| "bottom-center"
	| "left-center"
	| "right-center";

const rowStart: readonly OverlayAnchor[] = [
	"top-left",
	"top-center",
	"top-right",
];

const rowEnd: readonly OverlayAnchor[] = [
	"bottom-left",
	"bottom-center",
	"bottom-right",
];

const colStart: readonly OverlayAnchor[] = [
	"top-left",
	"left-center",
	"bottom-left",
];

const colEnd: readonly OverlayAnchor[] = [
	"top-right",
	"right-center",
	"bottom-right",
];

// anchor offset

function anchorOffset(
	anchor: OverlayAnchor,
	size: number,
	available: number,
	margin: number,
	start: readonly OverlayAnchor[],
	end: readonly OverlayAnchor[],
): number {
	if (start.includes(anchor)) return margin;
	if (end.includes(anchor)) return margin + available - size;

	return margin + Math.floor((available - size) / 2);
}

// overlay margin

export interface OverlayMargin {
	top?: number;
	right?: number;
	bottom?: number;
	left?: number;
}

// overlay options

export interface OverlayOptions {
	width?: SizeValue;
	minWidth?: number;
	maxHeight?: SizeValue;

	anchor?: OverlayAnchor;
	offsetX?: number;
	offsetY?: number;

	row?: SizeValue;
	col?: SizeValue;

	margin?: OverlayMargin | number;

	visible?: (termWidth: number, termHeight: number) => boolean;
	nonCapturing?: boolean;
}

// unfocus options

export interface OverlayUnfocusOptions {
	target: Component | null;
}

// overlay bounds

export interface OverlayBounds {
	row: number;
	col: number;
	width: number;
	height: number;
}

// overlay handle

export interface OverlayHandle {
	hide(): void;
	setHidden(hidden: boolean): void;
	isHidden(): boolean;
	focus(): void;
	unfocus(options?: OverlayUnfocusOptions): void;
	isFocused(): boolean;
	getBounds(): OverlayBounds | undefined;
}

// stack entry

type OverlayStackEntry = {
	component: Component;
	options?: OverlayOptions;
	preFocus: Component | null;
	hidden: boolean;
	focusOrder: number;
	bounds?: OverlayBounds;
};

// overlay layout

type RenderedOverlayLayout = {
	entry: OverlayStackEntry;
	row: number;
	col: number;
	width: number;
	height: number;
};

// focus resume

type OverlayBlockedFocusResume =
	| { status: "restore-overlay" }
	| { status: "focus-target"; target: Component | null };

// restore state

type EligibleOverlayFocusRestoreState = {
	status: "eligible";
	overlay: OverlayStackEntry;
};

// restore state

type BlockedOverlayFocusRestoreState = {
	status: "blocked";
	overlay: OverlayStackEntry;
	blockedBy: Component;
	resume: OverlayBlockedFocusResume;
};

// restore state

type ActiveOverlayFocusRestoreState =
	| EligibleOverlayFocusRestoreState
	| BlockedOverlayFocusRestoreState;

// restore state

type OverlayFocusRestoreState =
	| { status: "inactive" }
	| ActiveOverlayFocusRestoreState;

// restore policy

type OverlayFocusRestorePolicy = "clear" | "preserve";

// tui mode

export type TuiMode = "regular" | "fullscreen";

// tui options

export interface TuiStopOptions {
	preserveScreen?: boolean;
	clearScreen?: boolean;
}

// tui

export interface TUI extends Component {
	readonly mode: TuiMode;
	children: Component[];
	terminal: Terminal;
	onDebug?: () => void;
	readonly fullRedraws: number;
	addChild(component: Component): void;
	removeChild(component: Component): void;
	clear(): void;
	getShowHardwareCursor(): boolean;
	isTextSelectionActive?(): boolean;
	setShowHardwareCursor(enabled: boolean): void;
	getClearOnShrink(): boolean;
	setClearOnShrink(enabled: boolean): void;
	setFocus(component: Component | null): void;
	showOverlay(component: Component, options?: OverlayOptions): OverlayHandle;
	hideOverlay(): void;
	hasOverlay(): boolean;
	start(): void;
	stop(options?: TuiStopOptions): void;
	renderNow(force?: boolean): void;
	requestRender(force?: boolean): void;
	addInputListener(listener: TuiInputListener): () => void;
	removeInputListener(listener: TuiInputListener): void;
	onTerminalColorSchemeChange(
		listener: (scheme: TerminalColorScheme) => void,
	): () => void;
	setTerminalColorSchemeNotifications(enabled: boolean): void;
	queryTerminalColors(options: {
		timeoutMs: number;
		onLateReply?: (colors: TerminalColors) => void;
	}): Promise<TerminalColors>;
}

// viewport tui

export interface ViewportTUI extends TUI {
	readonly [VIEWPORT_TUI]: true;
	setLayoutRoot(component: Component | undefined): void;
}

// HELPERS AND BASE ------------------------------------------------------------

export function dispatchMouseEvent(
	component: Component,
	event: TuiMouseEvent,
): TuiMouseDispatchResult | undefined {
	const result = component.handleMouse?.(event);
	if (!result) return undefined;
	if ("target" in result) {
		const forwarded = result as TuiMouseDispatchResult;
		return forwarded.focus && component.handleInput
			? { ...forwarded, focusTarget: component }
			: forwarded;
	}
	if (!result.handled && !result.capture && !result.focus) return undefined;
	return {
		...result,
		handled: true,
		...(result.focus ? { focusTarget: component } : {}),
		target: {
			component,
			originX: event.screenX - event.x,
			originY: event.screenY - event.y,
			width: event.width,
			height: event.height,
		},
	};
}

// mouse event

export function retargetMouseEvent(
	event: TuiMouseEvent,
	target: TuiMouseDispatchTarget,
): TuiMouseEvent {
	return {
		...event,
		x: event.screenX - target.originX,
		y: event.screenY - target.originY,
		width: target.width,
		height: target.height,
	};
}

// is focusable

export function isFocusable(
	component: Component | null,
): component is Component & Focusable {
	return component !== null && "focused" in component;
}

export const CURSOR_MARKER = "\x1b_gama:c\x07";

export { visibleWidth };

// size value

export type SizeValue = number | `${number}%`;

// HELPERS ---------------------------------------------------------------------

function parseSizeValue(
	value: SizeValue | undefined,
	referenceSize: number,
): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value === "number") return value;
	const match = value.match(percentPattern);
	if (match) {
		return Math.floor((referenceSize * parseFloat(match[1])) / 100);
	}
	return undefined;
}

// remove item

export function removeFrom<T>(items: T[], item: T): boolean {
	const index = items.indexOf(item);
	if (index === -1) return false;

	items.splice(index, 1);
	return true;
}

// CONTAINER -------------------------------------------------------------------

export class Container implements Component {
	children: Component[] = [];
	private mouseLayout?: {
		width: number;
		children: Array<{ component: Component; height: number }>;
	};

	addChild(component: Component): void {
		this.children.push(component);
		this.mouseLayout = undefined;
	}

	removeChild(component: Component): void {
		if (!removeFrom(this.children, component)) return;
		this.mouseLayout = undefined;
	}

	clear(): void {
		this.children = [];
		this.mouseLayout = undefined;
	}

	invalidate(): void {
		for (const child of this.children) {
			child.invalidate?.();
		}
	}

	resolveTextSelectionTarget(
		x: number,
		y: number,
		width: number,
	): TuiTextSelectionHit | undefined {
		const safeWidth = Math.max(1, Math.floor(width));
		let childY = 0;
		for (const child of this.children) {
			const height = child.render(safeWidth).length;
			if (y >= childY && y < childY + height) {
				return resolveTextSelectionTarget(child, x, y - childY, safeWidth);
			}
			childY += height;
		}
		return undefined;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		if (event.y < 0 || event.y >= event.height) return undefined;
		const mouseChildren =
			this.mouseLayout?.width === event.width
				? this.mouseLayout.children
				: this.children.map((component) => ({
						component,
						height: component.render(event.width).length,
					}));
		let childY = 0;
		for (const { component: child, height: childHeight } of mouseChildren) {
			if (event.y >= childY && event.y < childY + childHeight) {
				const result = dispatchMouseEvent(child, {
					...event,
					y: event.y - childY,
					height: childHeight,
				});
				if (result?.focus && (this as Component).handleInput)
					return { ...result, focusTarget: this };
				return result;
			}
			childY += childHeight;
		}
		return undefined;
	}

	render(width: number): string[] {
		const lines: string[] = [];
		const mouseChildren: Array<{ component: Component; height: number }> = [];
		for (const child of this.children) {
			const childLines = child.render(width);
			mouseChildren.push({ component: child, height: childLines.length });
			for (const line of childLines) {
				lines.push(line);
			}
		}
		this.mouseLayout = { width, children: mouseChildren };
		return lines;
	}
}

const segmentReset = "\x1b[0m\x1b]8;;\x07";

// gap after

function gapAfter(anchor: string, size: number): string {
	return size > 0
		? `${closeBeforePadding(anchor)} ${" ".repeat(size - 1)}`
		: "";
}

// tui line

export function compositeTuiLine(
	baseLine: string,
	overlayLine: string,
	startCol: number,
	overlayWidth: number,
	totalWidth: number,
): string {
	if (isImageLine(baseLine)) return baseLine;

	const afterStart = startCol + overlayWidth;
	const base = extractSegments(
		baseLine,
		startCol,
		afterStart,
		totalWidth - afterStart,
		true,
	);
	const overlay = sliceWithWidth(overlayLine, 0, overlayWidth, true);
	const beforePad = Math.max(0, startCol - base.beforeWidth);
	const overlayPad = Math.max(0, overlayWidth - overlay.width);
	const actualBeforeWidth = Math.max(startCol, base.beforeWidth);
	const actualOverlayWidth = Math.max(overlayWidth, overlay.width);
	const afterTarget = Math.max(
		0,
		totalWidth - actualBeforeWidth - actualOverlayWidth,
	);
	const afterPad = Math.max(0, afterTarget - base.afterWidth);
	const result =
		base.before +
		gapAfter(base.before, beforePad) +
		segmentReset +
		overlay.text +
		gapAfter(overlay.text, overlayPad) +
		segmentReset +
		base.after +
		gapAfter(base.after, afterPad);

	return visibleWidth(result) <= totalWidth
		? result
		: sliceByColumn(result, 0, totalWidth, true);
}

// selection target

export function resolveTextSelectionTarget(
	component: Component,
	x: number,
	y: number,
	width: number,
): TuiTextSelectionHit | undefined {
	const host = component as Component & TuiTextSelectionHost;
	if (typeof host.resolveTextSelectionTarget === "function") {
		return host.resolveTextSelectionTarget(x, y, width);
	}

	const target = component as Component & Partial<TuiTextSelectionTarget>;
	if (typeof target.deleteScreenSelection !== "function") return undefined;

	const lines = component.render(Math.max(1, Math.floor(width)));
	if (x < 0 || y < 0 || y >= lines.length) return undefined;
	return { target: target as TuiTextSelectionTarget, row: y, col: x, lines };
}

export const VIEWPORT_TUI = Symbol.for("@huranth/gama-tui/viewport");

// viewport tui

export function isViewportTUI(tui: TUI): tui is ViewportTUI {
	return (tui as Partial<ViewportTUI>)[VIEWPORT_TUI] === true;
}

// TUI -------------------------------------------------------------------------

export abstract class TuiBase extends Container implements TUI {
	abstract readonly mode: TuiMode;
	public terminal: Terminal;
	private focusedComponent: Component | null = null;
	private inputListeners = new Set<TuiInputListener>();

	public onDebug?: () => void;
	private renderRequested = false;
	private renderScheduled = false;
	private forceRenderRequested = false;
	private renderTimer: NodeJS.Timeout | undefined;
	private lastRenderAt = 0;
	private lastRenderDurationMs = 0;
	private lineResetSource: string[] = [];
	private lineResetCache: string[] = [];
	private static readonly minRenderIntervalMs = 16;
	private static readonly maxRenderIntervalMs = 50;
	private showHardwareCursor = false;
	protected hardwareCursorVisible = false;
	private clearOnShrink = false;
	protected fullRedrawCount = 0;
	protected stopped = false;
	protected started = false;
	private pendingTerminalColorQueries: PendingTerminalColorQuery[] = [];
	private lateTerminalColorQueries: PendingTerminalColorQuery[] = [];
	private terminalColorDeviceAttributesQueue: PendingTerminalColorQuery[] = [];
	private terminalColorSchemeListeners = new Set<
		(scheme: TerminalColorScheme) => void
	>();
	private terminalColorSchemeNotificationsEnabled = false;
	protected readonly logDirectory: string | undefined;

	private focusOrderCounter = 0;
	private overlayStack: OverlayStackEntry[] = [];
	private renderedOverlayLayouts: RenderedOverlayLayout[] = [];

	get hasOverlayEntries(): boolean {
		return this.overlayStack.length > 0;
	}

	protected getRenderedOverlayLayouts(): readonly RenderedOverlayLayout[] {
		return this.renderedOverlayLayouts;
	}

	private overlayFocusRestore: OverlayFocusRestoreState = {
		status: "inactive",
	};

	constructor(
		terminal: Terminal,
		showHardwareCursor?: boolean,
		logDirectory?: string,
	) {
		super();
		this.terminal = terminal;
		this.logDirectory = logDirectory;
		if (showHardwareCursor !== undefined) {
			this.showHardwareCursor = showHardwareCursor;
		}
	}

	protected abstract doRender(): void;

	protected resetRenderState(): void {}

	protected beforeTerminalStart(): void {}

	protected afterTerminalStart(): void {}

	protected beforeTerminalStop(_options: TuiStopOptions): void {}

	protected afterTerminalStop(_options: TuiStopOptions): void {}

	get fullRedraws(): number {
		return this.fullRedrawCount;
	}

	getShowHardwareCursor(): boolean {
		return this.showHardwareCursor;
	}

	isHardwareCursorVisible(): boolean {
		return this.hardwareCursorVisible;
	}

	setHardwareCursorVisible(visible: boolean): void {
		this.hardwareCursorVisible = visible;
	}

	setShowHardwareCursor(enabled: boolean): void {
		if (this.showHardwareCursor === enabled) return;
		this.showHardwareCursor = enabled;
		if (!enabled) {
			this.hideTerminalCursor();
		}
		this.requestRender();
	}

	getClearOnShrink(): boolean {
		return this.clearOnShrink;
	}

	setClearOnShrink(enabled: boolean): void {
		this.clearOnShrink = enabled;
	}

	getFocusedComponent(): Component | null {
		return this.focusedComponent;
	}

	setFocus(component: Component | null): void {
		this.setFocusInternal({ component, overlayFocusRestore: "clear" });
	}

	private setFocusInternal({
		component,
		overlayFocusRestore,
	}: {
		component: Component | null;
		overlayFocusRestore: OverlayFocusRestorePolicy;
	}): void {
		const previousFocus = this.focusedComponent;
		let nextFocus = component;
		const previousFocusedOverlay = previousFocus
			? this.overlayStack.find(
					(entry) =>
						entry.component === previousFocus &&
						this.isOverlayVisible(entry),
				)
			: undefined;
		const nextFocusIsOverlay = nextFocus
			? this.overlayStack.some((entry) => entry.component === nextFocus)
			: false;
		const restoreState = this.getVisibleOverlayFocusRestore();
		if (nextFocus && !nextFocusIsOverlay) {
			if (
				restoreState.status === "blocked" &&
				restoreState.blockedBy === previousFocus
			) {
				if (
					restoreState.resume.status === "focus-target" ||
					!this.isComponentMounted(restoreState.blockedBy)
				) {
					nextFocus = this.resolveBlockedOverlayFocusResume(restoreState);
				} else {
					this.overlayFocusRestore = {
						status: "blocked",
						overlay: restoreState.overlay,
						blockedBy: nextFocus,
						resume: restoreState.resume,
					};
				}
			} else if (
				previousFocusedOverlay &&
				restoreState.status !== "inactive" &&
				restoreState.overlay === previousFocusedOverlay &&
				!this.isOverlayFocusAncestor(previousFocusedOverlay, nextFocus)
			) {
				this.overlayFocusRestore = {
					status: "blocked",
					overlay: previousFocusedOverlay,
					blockedBy: nextFocus,
					resume: { status: "restore-overlay" },
				};
			}
		} else if (nextFocus === null) {
			if (
				restoreState.status === "blocked" &&
				restoreState.blockedBy === previousFocus
			) {
				nextFocus = this.resolveBlockedOverlayFocusResume(restoreState);
			} else if (overlayFocusRestore === "clear") {
				this.clearOverlayFocusRestore();
			}
		}

		if (isFocusable(this.focusedComponent)) {
			this.focusedComponent.focused = false;
		}

		this.focusedComponent = nextFocus;

		if (isFocusable(nextFocus)) {
			nextFocus.focused = true;
		}

		const focusedOverlay = nextFocus
			? this.overlayStack.find(
					(entry) =>
						entry.component === nextFocus && this.isOverlayVisible(entry),
				)
			: undefined;
		if (focusedOverlay) {
			this.overlayFocusRestore = {
				status: "eligible",
				overlay: focusedOverlay,
			};
		}
	}

	private clearOverlayFocusRestore(): void {
		this.overlayFocusRestore = { status: "inactive" };
	}

	private clearOverlayFocusRestoreFor(overlay: OverlayStackEntry): void {
		if (
			this.overlayFocusRestore.status !== "inactive" &&
			this.overlayFocusRestore.overlay === overlay
		) {
			this.clearOverlayFocusRestore();
		}
	}

	private resolveBlockedOverlayFocusResume(
		restoreState: BlockedOverlayFocusRestoreState,
	): Component | null {
		if (restoreState.resume.status === "restore-overlay")
			return restoreState.overlay.component;
		this.clearOverlayFocusRestore();
		return restoreState.resume.target;
	}

	private getVisibleOverlayFocusRestore(): OverlayFocusRestoreState {
		const restoreState = this.overlayFocusRestore;
		if (restoreState.status === "inactive") return restoreState;
		if (
			!this.overlayStack.includes(restoreState.overlay) ||
			!this.isOverlayVisible(restoreState.overlay)
		) {
			return { status: "inactive" };
		}
		return restoreState;
	}

	private isOverlayFocusAncestor(
		entry: OverlayStackEntry,
		component: Component,
	): boolean {
		const visited = new Set<Component>();
		let current = entry.preFocus;
		while (current && !visited.has(current)) {
			visited.add(current);
			if (current === component) return true;
			current =
				this.overlayStack.find((overlay) => overlay.component === current)
					?.preFocus ?? null;
		}
		return false;
	}

	private retargetOverlayPreFocus(removed: OverlayStackEntry): void {
		for (const overlay of this.overlayStack) {
			if (overlay !== removed && overlay.preFocus === removed.component) {
				overlay.preFocus = removed.preFocus;
			}
		}
	}

	protected getMountedRoots(): readonly Component[] {
		return this.children;
	}

	private isComponentMounted(component: Component): boolean {
		return this.getMountedRoots().some((child) =>
			this.containsComponent(child, component),
		);
	}

	private containsComponent(root: Component, target: Component): boolean {
		if (root === target) return true;
		if (!(root instanceof Container)) return false;
		return root.children.some((child) =>
			this.containsComponent(child, target),
		);
	}

	// overlays -------------------------------------------------------------------

	showOverlay(component: Component, options?: OverlayOptions): OverlayHandle {
		const entry: OverlayStackEntry = {
			component,
			...(options === undefined ? {} : { options }),
			preFocus: this.focusedComponent,
			hidden: false,
			focusOrder: ++this.focusOrderCounter,
		};
		this.overlayStack.push(entry);
		if (!options?.nonCapturing && this.isOverlayVisible(entry)) {
			this.setFocus(component);
		}
		this.hideTerminalCursor();
		this.requestRender();

		return {
			hide: () => {
				const index = this.overlayStack.indexOf(entry);
				if (index !== -1) {
					this.clearOverlayFocusRestoreFor(entry);
					this.retargetOverlayPreFocus(entry);
					this.overlayStack.splice(index, 1);
					if (this.focusedComponent === component) {
						const topVisible = this.getTopmostVisibleOverlay();
						this.setFocus(topVisible?.component ?? entry.preFocus);
					}
					if (this.overlayStack.length === 0) this.hideTerminalCursor();
					this.requestRender();
				}
			},
			setHidden: (hidden: boolean) => {
				if (!this.overlayStack.includes(entry)) return;
				if (entry.hidden === hidden) return;
				entry.hidden = hidden;
				if (hidden) {
					this.clearOverlayFocusRestoreFor(entry);
					if (this.focusedComponent === component) {
						const topVisible = this.getTopmostVisibleOverlay();
						this.setFocus(topVisible?.component ?? entry.preFocus);
					}
				} else {
					if (!options?.nonCapturing && this.isOverlayVisible(entry)) {
						entry.focusOrder = ++this.focusOrderCounter;
						this.setFocus(component);
					}
				}
				this.requestRender();
			},
			isHidden: () => entry.hidden,
			focus: () => {
				if (
					!this.overlayStack.includes(entry) ||
					!this.isOverlayVisible(entry)
				)
					return;
				entry.focusOrder = ++this.focusOrderCounter;
				this.setFocus(component);
				this.requestRender();
			},
			unfocus: (unfocusOptions) => {
				const isFocused = this.focusedComponent === component;
				const restoreState = this.overlayFocusRestore;
				const hasPendingRestore =
					restoreState.status !== "inactive" &&
					restoreState.overlay === entry;
				if (!isFocused && !hasPendingRestore) return;
				if (
					restoreState.status === "blocked" &&
					restoreState.overlay === entry &&
					this.focusedComponent === restoreState.blockedBy
				) {
					if (unfocusOptions) {
						this.overlayFocusRestore = {
							status: "blocked",
							overlay: entry,
							blockedBy: restoreState.blockedBy,
							resume: {
								status: "focus-target",
								target: unfocusOptions.target,
							},
						};
					} else {
						this.clearOverlayFocusRestore();
					}
					this.requestRender();
					return;
				}
				this.clearOverlayFocusRestoreFor(entry);
				if (isFocused || unfocusOptions) {
					const topVisible = this.getTopmostVisibleOverlay();
					const fallbackTarget =
						topVisible && topVisible !== entry
							? topVisible.component
							: entry.preFocus;
					this.setFocus(
						unfocusOptions ? unfocusOptions.target : fallbackTarget,
					);
				}
				this.requestRender();
			},
			isFocused: () => this.focusedComponent === component,
			getBounds: () => {
				if (
					!this.overlayStack.includes(entry) ||
					!this.isOverlayVisible(entry) ||
					!entry.bounds
				)
					return undefined;
				return { ...entry.bounds };
			},
		};
	}

	hideOverlay(): void {
		const overlay = this.overlayStack[this.overlayStack.length - 1];
		if (!overlay) return;
		this.clearOverlayFocusRestoreFor(overlay);
		this.retargetOverlayPreFocus(overlay);
		this.overlayStack.pop();
		if (this.focusedComponent === overlay.component) {
			const topVisible = this.getTopmostVisibleOverlay();
			this.setFocus(topVisible?.component ?? overlay.preFocus);
		}
		if (this.overlayStack.length === 0) this.hideTerminalCursor();
		this.requestRender();
	}

	private hideTerminalCursor(): void {
		if (this.stopped) return;
		this.hardwareCursorVisible = false;
		this.terminal.hideCursor();
	}

	hasOverlay(): boolean {
		return this.overlayStack.some((o) => this.isOverlayVisible(o));
	}

	protected isOverlayFocused(): boolean {
		return this.overlayStack.some(
			(entry) =>
				entry.component === this.focusedComponent &&
				this.isOverlayVisible(entry),
		);
	}

	protected resolveMouseFocusTarget(component: Component): Component {
		for (let index = this.overlayStack.length - 1; index >= 0; index--) {
			const overlay = this.overlayStack[index]!;
			if (
				this.isOverlayVisible(overlay) &&
				this.containsComponent(overlay.component, component)
			) {
				return overlay.component;
			}
		}
		return component;
	}

	protected dispatchMouseToOverlay(event: TuiMouseEvent): {
		hit: boolean;
		result?: TuiMouseDispatchResult;
	} {
		for (
			let index = this.renderedOverlayLayouts.length - 1;
			index >= 0;
			index--
		) {
			const layout = this.renderedOverlayLayouts[index]!;
			if (
				!this.overlayStack.includes(layout.entry) ||
				!this.isOverlayVisible(layout.entry)
			) {
				continue;
			}
			if (
				event.screenX < layout.col ||
				event.screenX >= layout.col + layout.width ||
				event.screenY < layout.row ||
				event.screenY >= layout.row + layout.height
			) {
				continue;
			}
			const result = dispatchMouseEvent(layout.entry.component, {
				...event,
				x: event.screenX - layout.col,
				y: event.screenY - layout.row,
				width: layout.width,
				height: layout.height,
			});
			return result
				? {
						hit: true,
						result: result.focus
							? { ...result, focusTarget: layout.entry.component }
							: result,
					}
				: { hit: true };
		}
		return { hit: false };
	}

	private isOverlayVisible(entry: OverlayStackEntry): boolean {
		if (entry.hidden) return false;
		if (entry.options?.visible) {
			return entry.options.visible(
				this.terminal.columns,
				this.terminal.rows,
			);
		}
		return true;
	}

	private getTopmostVisibleOverlay(): OverlayStackEntry | undefined {
		let topmost: OverlayStackEntry | undefined;
		for (const overlay of this.overlayStack) {
			if (overlay.options?.nonCapturing || !this.isOverlayVisible(overlay))
				continue;
			if (!topmost || overlay.focusOrder > topmost.focusOrder) {
				topmost = overlay;
			}
		}
		return topmost;
	}

	override invalidate(): void {
		for (const root of this.getMountedRoots()) {
			root.invalidate();
		}
		for (const overlay of this.overlayStack) {
			overlay.component.invalidate();
		}
	}

	// lifecycle ------------------------------------------------------------------

	start(): void {
		if (this.started) return;
		this.started = true;
		this.stopped = false;
		try {
			this.beforeTerminalStart();
			this.terminal.start(
				(data) => this.handleTerminalInput(data),
				() => this.requestRender(),
			);
			this.afterTerminalStart();
			this.hideTerminalCursor();
			if (this.terminalColorSchemeNotificationsEnabled) {
				this.terminal.write(enableColorScheme);
			}
			this.queryCellSize();
			this.requestRender();
		} catch (error) {
			this.stop({ preserveScreen: true });
			throw error;
		}
	}

	addInputListener(listener: TuiInputListener): () => void {
		this.inputListeners.add(listener);
		return () => {
			this.inputListeners.delete(listener);
		};
	}

	removeInputListener(listener: TuiInputListener): void {
		this.inputListeners.delete(listener);
	}

	onTerminalColorSchemeChange(
		listener: (scheme: TerminalColorScheme) => void,
	): () => void {
		this.terminalColorSchemeListeners.add(listener);
		return () => {
			this.terminalColorSchemeListeners.delete(listener);
		};
	}

	setTerminalColorSchemeNotifications(enabled: boolean): void {
		if (this.terminalColorSchemeNotificationsEnabled === enabled) {
			return;
		}
		this.terminalColorSchemeNotificationsEnabled = enabled;
		if (!this.stopped) {
			this.terminal.write(enabled ? enableColorScheme : disableColorScheme);
		}
	}

	private queryCellSize(): void {
		if (!getCapabilities().images) {
			return;
		}
		this.terminal.write(cellSizeQuery);
	}

	stop(options: TuiStopOptions = {}): void {
		if (!this.started) {
			this.stopped = true;
			this.cancelRenderTimer();
			this.renderRequested = false;
			this.forceRenderRequested = false;
			return;
		}
		this.started = false;
		this.stopped = true;
		this.cancelRenderTimer();
		this.renderRequested = false;
		this.forceRenderRequested = false;
		this.settleTerminalColorQueries();
		if (this.terminalColorSchemeNotificationsEnabled) {
			this.terminal.write(disableColorScheme);
		}
		try {
			this.beforeTerminalStop(options);
		} finally {
			this.terminal.showCursor();
			this.terminal.stop();
			this.afterTerminalStop(options);
		}
	}

	private performRender(): void {
		const startedAt = performance.now();
		this.doRender();
		this.lastRenderDurationMs = performance.now() - startedAt;
		this.lastRenderAt = performance.now();
	}

	renderNow(force = false): void {
		if (!this.started || this.stopped) return;
		if (force) this.resetRenderState();
		this.renderRequested = false;
		this.forceRenderRequested = false;
		this.cancelRenderTimer();
		this.performRender();
	}

	requestRender(force = false): void {
		if (!this.started || this.stopped) return;
		if (force) {
			this.resetRenderState();
			this.forceRenderRequested = true;
			this.cancelRenderTimer();
		}
		if (this.renderRequested && !force) return;
		this.renderRequested = true;
		if (this.renderScheduled) return;
		this.renderScheduled = true;
		process.nextTick(() => {
			this.renderScheduled = false;
			this.scheduleRender();
		});
	}

	private renderIntervalMs(): number {
		return Math.min(
			TuiBase.maxRenderIntervalMs,
			Math.max(TuiBase.minRenderIntervalMs, this.lastRenderDurationMs * 2),
		);
	}

	private cancelRenderTimer(): void {
		if (!this.renderTimer) return;
		clearTimeout(this.renderTimer);
		this.renderTimer = undefined;
	}

	private scheduleRender(): void {
		if (this.stopped) {
			this.renderRequested = false;
			this.forceRenderRequested = false;
			return;
		}
		if (this.renderTimer || !this.renderRequested) return;
		const interval = this.forceRenderRequested ? 0 : this.renderIntervalMs();
		const elapsed = performance.now() - this.lastRenderAt;
		const delay = Math.max(0, interval - elapsed);
		this.renderTimer = setTimeout(() => {
			this.renderTimer = undefined;
			if (this.stopped || !this.renderRequested) {
				this.forceRenderRequested = false;
				return;
			}
			this.renderRequested = false;
			this.forceRenderRequested = false;
			this.performRender();
			if (this.renderRequested) {
				this.scheduleRender();
			}
		}, delay);
	}

	private handleTerminalInput(data: string): void {
		const previousFocus = this.focusedComponent;
		if (this.consumeTerminalColorResponse(data)) {
			return;
		}
		if (this.consumeTerminalColorSchemeReport(data)) {
			return;
		}

		if (this.inputListeners.size > 0) {
			let current = data;
			for (const listener of this.inputListeners) {
				const result = listener(current);
				if (result?.consume) {
					return;
				}
				if (result?.data !== undefined) {
					current = result.data;
				}
			}
			if (current.length === 0) {
				return;
			}
			data = current;
		}

		if (this.consumeCellSizeResponse(data)) {
			return;
		}

		if (matchesKey(data, "shift+ctrl+d") && this.onDebug) {
			this.onDebug();
			return;
		}

		const focusedOverlay = this.overlayStack.find(
			(o) => o.component === this.focusedComponent,
		);
		if (focusedOverlay && !this.isOverlayVisible(focusedOverlay)) {
			const topVisible = this.getTopmostVisibleOverlay();
			if (topVisible) {
				this.setFocus(topVisible.component);
			} else {
				this.setFocusInternal({
					component: focusedOverlay.preFocus,
					overlayFocusRestore: "preserve",
				});
			}
		}

		const focusIsOverlay = this.overlayStack.some(
			(o) => o.component === this.focusedComponent,
		);
		if (!focusIsOverlay) {
			const restoreState = this.getVisibleOverlayFocusRestore();
			if (restoreState.status === "eligible") {
				this.setFocus(restoreState.overlay.component);
			} else if (
				restoreState.status === "blocked" &&
				restoreState.blockedBy !== this.focusedComponent
			) {
				if (restoreState.resume.status === "restore-overlay") {
					this.setFocus(restoreState.overlay.component);
				} else {
					this.clearOverlayFocusRestore();
					this.setFocus(restoreState.resume.target);
				}
			}
		}

		if (this.focusedComponent !== previousFocus) this.requestRender();

		if (this.focusedComponent?.handleInput) {
			if (isKeyRelease(data) && !this.focusedComponent.wantsKeyRelease) {
				return;
			}
			this.focusedComponent.handleInput(data);
			this.requestRender();
		}
	}

	// color ----------------------------------------------------------------------

	private settleTerminalColorQueries(): void {
		const pending = this.pendingTerminalColorQueries;
		this.pendingTerminalColorQueries = [];
		this.lateTerminalColorQueries = [];
		this.terminalColorDeviceAttributesQueue = [];

		for (const query of pending) {
			clearTimeout(query.timer);
			const deliver = query.deliver;
			query.deliver = undefined;
			deliver?.(this.terminalColorQueryResult(query));
		}
	}

	private pickColorReplyQuery(
		key: string,
	): PendingTerminalColorQuery | undefined {
		const queries = [
			...this.lateTerminalColorQueries,
			...this.pendingTerminalColorQueries,
		];
		return queries.find(
			(query) => query.deliver !== undefined && !query.replied.has(key),
		);
	}

	private settleLateTerminalColorQueries(): void {
		const late = this.lateTerminalColorQueries;
		this.lateTerminalColorQueries = [];

		for (const query of late) {
			clearTimeout(query.timer);
			const deliver = query.deliver;
			query.deliver = undefined;
			deliver?.(this.terminalColorQueryResult(query));
		}
	}

	private hasColorQuery(): boolean {
		return (
			this.lateTerminalColorQueries.length > 0 ||
			this.pendingTerminalColorQueries.length > 0
		);
	}

	private consumeTerminalColorResponse(data: string): boolean {
		if (deviceAttributesPattern.test(data)) {
			const query =
				this.terminalColorDeviceAttributesQueue.shift() ??
				this.lateTerminalColorQueries[0];
			if (!query) return false;

			this.completeTerminalColorQuery(query);
			return true;
		}

		const response = parseOscColorResponse(data);
		if (!response) {
			return false;
		}
		const { target, rgb } = response;
		const key = String(target);
		const query = this.pickColorReplyQuery(key);
		if (!query) {
			return this.hasColorQuery();
		}
		query.replied.add(key);
		if (target === "foreground") {
			query.foreground = rgb;
		} else if (target === "background") {
			query.background = rgb;
		} else if (target < paletteSize) {
			query.palette[target] = rgb;
		}
		if (query.replied.size === colorReplyCount) {
			this.completeTerminalColorQuery(query);
		}
		return true;
	}

	private terminalColorQueryResult(
		query: PendingTerminalColorQuery,
	): TerminalColors {
		const palette = query.palette.every((color) => color !== undefined)
			? (query.palette as RgbColor[])
			: undefined;
		return {
			foreground: query.foreground,
			background: query.background,
			palette,
		};
	}

	private completeTerminalColorQuery(query: PendingTerminalColorQuery): void {
		const index = this.pendingTerminalColorQueries.indexOf(query);
		if (index !== -1) {
			this.pendingTerminalColorQueries.splice(index, 1);
		}
		const lateIndex = this.lateTerminalColorQueries.indexOf(query);
		if (lateIndex !== -1) {
			this.lateTerminalColorQueries.splice(lateIndex, 1);
		}

		const deliver = query.deliver;
		query.deliver = undefined;
		clearTimeout(query.timer);
		deliver?.(this.terminalColorQueryResult(query));
	}

	private consumeTerminalColorSchemeReport(data: string): boolean {
		const scheme = parseTerminalColorSchemeReport(data);
		if (!scheme) {
			return false;
		}

		for (const listener of this.terminalColorSchemeListeners) {
			listener(scheme);
		}
		return true;
	}

	private consumeCellSizeResponse(data: string): boolean {
		const match = data.match(cellSizeResponsePattern);
		if (!match) {
			return false;
		}

		const heightPx = parseInt(match[1], 10);
		const widthPx = parseInt(match[2], 10);
		if (heightPx <= 0 || widthPx <= 0) {
			return true;
		}

		setCellDimensions({ widthPx, heightPx });
		this.invalidate();
		this.requestRender();
		return true;
	}

	// ----------------------------------------------------------------------------
	// OVERLAY LAYOUT
	// ----------------------------------------------------------------------------

	private resolveOverlayLayout(
		options: OverlayOptions | undefined,
		overlayHeight: number,
		termWidth: number,
		termHeight: number,
	): {
		width: number;
		row: number;
		col: number;
		maxHeight: number | undefined;
	} {
		const opt = options ?? {};

		const margin =
			typeof opt.margin === "number"
				? {
						top: opt.margin,
						right: opt.margin,
						bottom: opt.margin,
						left: opt.margin,
					}
				: (opt.margin ?? {});
		const marginTop = Math.max(0, margin.top ?? 0);
		const marginRight = Math.max(0, margin.right ?? 0);
		const marginBottom = Math.max(0, margin.bottom ?? 0);
		const marginLeft = Math.max(0, margin.left ?? 0);

		const availWidth = Math.max(1, termWidth - marginLeft - marginRight);
		const availHeight = Math.max(1, termHeight - marginTop - marginBottom);

		let width =
			parseSizeValue(opt.width, termWidth) ??
			Math.min(defaultOverlayWidth, availWidth);
		if (opt.minWidth !== undefined) {
			width = Math.max(width, opt.minWidth);
		}
		width = Math.max(1, Math.min(width, availWidth));

		let maxHeight = parseSizeValue(opt.maxHeight, termHeight);
		if (maxHeight !== undefined) {
			maxHeight = Math.max(1, Math.min(maxHeight, availHeight));
		}

		const effectiveHeight =
			maxHeight !== undefined
				? Math.min(overlayHeight, maxHeight)
				: overlayHeight;

		let row: number;
		let col: number;

		if (opt.row !== undefined) {
			if (typeof opt.row === "string") {
				const match = opt.row.match(percentPattern);
				if (match) {
					const maxRow = Math.max(0, availHeight - effectiveHeight);
					const percent = parseFloat(match[1]) / percentScale;
					row = marginTop + Math.floor(maxRow * percent);
				} else {
					row = this.resolveAnchor(
						"center",
						effectiveHeight,
						availHeight,
						marginTop,
						"row",
					);
				}
			} else {
				row = opt.row;
			}
		} else {
			const anchor = opt.anchor ?? "center";
			row = this.resolveAnchor(
				anchor,
				effectiveHeight,
				availHeight,
				marginTop,
				"row",
			);
		}

		if (opt.col !== undefined) {
			if (typeof opt.col === "string") {
				const match = opt.col.match(percentPattern);
				if (match) {
					const maxCol = Math.max(0, availWidth - width);
					const percent = parseFloat(match[1]) / percentScale;
					col = marginLeft + Math.floor(maxCol * percent);
				} else {
					col = this.resolveAnchor(
						"center",
						width,
						availWidth,
						marginLeft,
						"col",
					);
				}
			} else {
				col = opt.col;
			}
		} else {
			const anchor = opt.anchor ?? "center";
			col = this.resolveAnchor(anchor, width, availWidth, marginLeft, "col");
		}

		if (opt.offsetY !== undefined) row += opt.offsetY;
		if (opt.offsetX !== undefined) col += opt.offsetX;

		row = Math.max(
			marginTop,
			Math.min(row, termHeight - marginBottom - effectiveHeight),
		);
		col = Math.max(
			marginLeft,
			Math.min(col, termWidth - marginRight - width),
		);

		return { width, row, col, maxHeight };
	}

	private resolveAnchor(
		anchor: OverlayAnchor,
		size: number,
		available: number,
		margin: number,
		axis: "row" | "col",
	): number {
		const start = axis === "row" ? rowStart : colStart;
		const end = axis === "row" ? rowEnd : colEnd;
		return anchorOffset(anchor, size, available, margin, start, end);
	}

	// ----------------------------------------------------------------------------
	// OVERLAY RENDERING
	// ----------------------------------------------------------------------------

	protected compositeOverlays(
		lines: string[],
		termWidth: number,
		termHeight: number,
	): string[] {
		if (this.overlayStack.length === 0) {
			this.renderedOverlayLayouts = [];
			return lines;
		}
		const result = [...lines];

		for (const entry of this.overlayStack) {
			entry.bounds = undefined;
		}

		const rendered: {
			entry: OverlayStackEntry;
			overlayLines: string[];
			row: number;
			col: number;
			w: number;
		}[] = [];
		let minLinesNeeded = result.length;

		const visibleEntries = this.overlayStack.filter((e) =>
			this.isOverlayVisible(e),
		);
		visibleEntries.sort((a, b) => a.focusOrder - b.focusOrder);
		for (const entry of visibleEntries) {
			const { component, options } = entry;

			const { width, maxHeight } = this.resolveOverlayLayout(
				options,
				0,
				termWidth,
				termHeight,
			);

			let overlayLines = component.render(width);

			if (maxHeight !== undefined && overlayLines.length > maxHeight) {
				overlayLines = overlayLines.slice(0, maxHeight);
			}

			const { row, col } = this.resolveOverlayLayout(
				options,
				overlayLines.length,
				termWidth,
				termHeight,
			);
			entry.bounds = { row, col, width, height: overlayLines.length };

			rendered.push({ entry, overlayLines, row, col, w: width });
			minLinesNeeded = Math.max(minLinesNeeded, row + overlayLines.length);
		}
		this.renderedOverlayLayouts = rendered.map(
			({ entry, row, col, w, overlayLines }) => ({
				entry,
				row,
				col,
				width: w,
				height: overlayLines.length,
			}),
		);

		const workingHeight = Math.max(result.length, termHeight, minLinesNeeded);

		while (result.length < workingHeight) {
			result.push("");
		}

		const viewportStart = Math.max(0, workingHeight - termHeight);

		for (const { overlayLines, row, col, w } of rendered) {
			for (let i = 0; i < overlayLines.length; i++) {
				const idx = viewportStart + row + i;
				if (idx >= 0 && idx < result.length) {
					const truncatedOverlayLine =
						visibleWidth(overlayLines[i]) > w
							? sliceByColumn(overlayLines[i], 0, w, true)
							: overlayLines[i];
					result[idx] = compositeTuiLine(
						result[idx] ?? "",
						truncatedOverlayLine,
						col,
						w,
						termWidth,
					);
				}
			}
		}

		return result;
	}

	protected applyLineResets(lines: string[]): string[] {
		const reset = segmentReset;
		const sources = this.lineResetSource;
		const cache = this.lineResetCache;
		if (sources.length !== lines.length) {
			sources.length = lines.length;
			cache.length = lines.length;
		}
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (isImageLine(line)) {
				sources[i] = line;
				cache[i] = line;
				continue;
			}
			if (sources[i] === line && cache[i] !== undefined) {
				lines[i] = cache[i];
				continue;
			}
			const normalized =
				closePadStyles(normalizeTerminalOutput(line)) + reset;
			sources[i] = line;
			cache[i] = normalized;
			lines[i] = normalized;
		}
		return lines;
	}

	protected extractCursorPosition(
		lines: string[],
		height: number,
	): { row: number; col: number } | null {
		const viewportTop = Math.max(0, lines.length - height);
		for (let row = lines.length - 1; row >= viewportTop; row--) {
			const line = lines[row];
			const markerIndex = line.indexOf(CURSOR_MARKER);
			if (markerIndex !== -1) {
				const beforeMarker = line.slice(0, markerIndex);
				const col = visibleWidth(beforeMarker);

				lines[row] =
					line.slice(0, markerIndex) +
					line.slice(markerIndex + CURSOR_MARKER.length);

				return { row, col };
			}
		}
		return null;
	}

	queryTerminalColors({
		timeoutMs,
		onLateReply,
	}: {
		timeoutMs: number;
		onLateReply?: (colors: TerminalColors) => void;
	}): Promise<TerminalColors> {
		if (!this.started || this.stopped) {
			return Promise.resolve({
				foreground: undefined,
				background: undefined,
				palette: undefined,
			});
		}

		this.settleLateTerminalColorQueries();

		return new Promise((resolve) => {
			const query: PendingTerminalColorQuery = {
				palette: Array.from({ length: paletteSize }, () => undefined),
				replied: new Set(),
				deliver: resolve,
				timer: undefined,
			};
			query.timer = setTimeout(() => {
				const index = this.pendingTerminalColorQueries.indexOf(query);
				if (index !== -1) this.pendingTerminalColorQueries.splice(index, 1);
				const daIndex =
					this.terminalColorDeviceAttributesQueue.indexOf(query);
				if (daIndex !== -1)
					this.terminalColorDeviceAttributesQueue.splice(daIndex, 1);
				if (onLateReply) {
					this.lateTerminalColorQueries.push(query);
					query.deliver = onLateReply;
				}
				resolve(this.terminalColorQueryResult(query));
			}, timeoutMs);
			this.pendingTerminalColorQueries.push(query);
			this.terminalColorDeviceAttributesQueue.push(query);
			this.terminal.write(colorQuery);
		});
	}
}
