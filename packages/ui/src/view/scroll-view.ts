// SCROLL VIEW -----------------------------------------------------------------

import {
	ANSI_BRIGHT_BLACK,
	ANSI_FOREGROUND_RESET,
	ANSI_WHITE,
} from "../colors.ts";
import { LAYOUT_NODE, type ScrollLayoutNode } from "../layout-node.ts";
import { type Component, Container } from "../screen.ts";

// view scrollbar

export type ScrollViewScrollbar = "hidden" | "auto" | "always";

// view options

export interface ScrollViewOptions {
	axis?: "vertical";
	follow?: "none" | "end";
	primary?: boolean;
	overscroll?: "chain" | "contain";
	align?: "start" | "end";
	scrollbar?: ScrollViewScrollbar;
	scrollbarTrackStyle?: (text: string) => string;
	scrollbarThumbStyle?: (text: string) => string;
	scrollbarHideDelayMs?: number;
}

// scroll options

export interface ScrollViewScrollToOptions {
	disableFollow?: boolean;
}

// CONSTANTS -------------------------------------------------------------------

const DEFAULT_SCROLLBAR_HIDE_DELAY_MS = 1000;

// IMPLEMENTATION --------------------------------------------------------------

export class ScrollView extends Container {
	private readonly child: Component;
	readonly followEnd: boolean;
	readonly primary: boolean;
	readonly overscroll: "chain" | "contain";
	private currentAlign: "start" | "end";
	readonly scrollbarTrackStyle: (text: string) => string;
	readonly scrollbarThumbStyle: (text: string) => string;
	private currentScrollbar: ScrollViewScrollbar;
	private readonly scrollbarHideDelayMs: number;
	private currentScrollTop = 0;
	private contentHeight = 0;
	private currentViewportHeight = 0;
	private followingEnd: boolean;
	private followSuppressedAtEnd = false;
	private requestRenderCallback: (() => void) | undefined;
	private transientScrollbarVisible = false;
	private scrollbarActive = false;
	private scrollbarHideTimer: NodeJS.Timeout | undefined;

	// lifecycle ------------------------------------------------------------------

	constructor(component: Component, options: ScrollViewOptions = {}) {
		super();
		if (options.axis !== undefined && options.axis !== "vertical") {
			throw new Error(`Bad axis`);
		}
		this.child = component;
		this.children.push(component);
		this.followEnd = (options.follow ?? "none") === "end";
		this.followingEnd = this.followEnd;
		this.primary = options.primary ?? false;
		this.overscroll = options.overscroll ?? "chain";
		this.currentAlign = options.align ?? "start";
		this.currentScrollbar = options.scrollbar ?? "hidden";
		this.scrollbarTrackStyle =
			options.scrollbarTrackStyle ??
			((text) => `${ANSI_BRIGHT_BLACK}${text}${ANSI_FOREGROUND_RESET}`);
		this.scrollbarThumbStyle =
			options.scrollbarThumbStyle ??
			((text) => `${ANSI_WHITE}${text}${ANSI_FOREGROUND_RESET}`);
		this.scrollbarHideDelayMs = Math.max(
			0,
			Math.floor(
				options.scrollbarHideDelayMs ?? DEFAULT_SCROLLBAR_HIDE_DELAY_MS,
			),
		);
	}

	// state ----------------------------------------------------------------------

	get scrollTop(): number {
		return this.currentScrollTop;
	}

	get isFollowingEnd(): boolean {
		return this.followingEnd;
	}

	get align(): "start" | "end" {
		return this.currentAlign;
	}

	setAlign(align: "start" | "end"): void {
		if (align === this.currentAlign) return;
		this.currentAlign = align;
		this.requestRenderCallback?.();
	}

	get viewportHeight(): number {
		return this.currentViewportHeight;
	}

	get scrollbar(): ScrollViewScrollbar {
		return this.currentScrollbar;
	}

	get isScrollbarVisible(): boolean {
		if (this.scrollbar === "always") return this.currentViewportHeight > 0;
		return (
			this.scrollbar === "auto" &&
			this.contentHeight > this.currentViewportHeight &&
			this.transientScrollbarVisible
		);
	}

	get isScrollbarActive(): boolean {
		return this.scrollbarActive;
	}

	setScrollbar(scrollbar: ScrollViewScrollbar): void {
		if (scrollbar === this.currentScrollbar) return;
		this.currentScrollbar = scrollbar;
		if (scrollbar !== "auto") this.hideTransientScrollbar();
		else if (this.scrollbarActive) this.markScrollbarActivity();
		this.requestRenderCallback?.();
	}

	getContentWidth(width: number): number {
		return this.scrollbar === "always" && width > 1 ? width - 1 : width;
	}

	private markScrollbarActivity(): void {
		if (
			this.scrollbar !== "auto" ||
			this.contentHeight <= this.currentViewportHeight
		)
			return;
		this.transientScrollbarVisible = true;
		if (this.scrollbarHideTimer) {
			clearTimeout(this.scrollbarHideTimer);
			this.scrollbarHideTimer = undefined;
		}
		if (this.scrollbarActive) return;
		this.scrollbarHideTimer = setTimeout(() => {
			this.scrollbarHideTimer = undefined;
			this.transientScrollbarVisible = false;
			this.requestRenderCallback?.();
		}, this.scrollbarHideDelayMs);
		this.scrollbarHideTimer.unref();
	}

	private hideTransientScrollbar(): void {
		this.transientScrollbarVisible = false;
		if (!this.scrollbarHideTimer) return;
		clearTimeout(this.scrollbarHideTimer);
		this.scrollbarHideTimer = undefined;
	}

	setScrollbarActive(active: boolean): void {
		if (active === this.scrollbarActive) return;
		this.scrollbarActive = active;
		this.markScrollbarActivity();
		this.requestRenderCallback?.();
	}

	// scroll ---------------------------------------------------------------------

	scrollTo(scrollTop: number, options: ScrollViewScrollToOptions = {}): void {
		const requested = Number.isFinite(scrollTop)
			? Math.trunc(scrollTop)
			: this.currentScrollTop;
		const maxScrollTop = Math.max(
			0,
			this.contentHeight - this.currentViewportHeight,
		);
		const next = Math.max(0, Math.min(maxScrollTop, requested));
		const nextFollowSuppressedAtEnd =
			options.disableFollow === true && next === maxScrollTop;
		const nextFollowingEnd =
			!nextFollowSuppressedAtEnd && this.followEnd && next === maxScrollTop;
		const unchanged =
			next === this.currentScrollTop &&
			nextFollowingEnd === this.followingEnd &&
			nextFollowSuppressedAtEnd === this.followSuppressedAtEnd;
		if (unchanged) return;
		const moved = next !== this.currentScrollTop;
		this.currentScrollTop = next;
		this.followingEnd = nextFollowingEnd;
		this.followSuppressedAtEnd = nextFollowSuppressedAtEnd;
		if (moved) this.markScrollbarActivity();
		this.requestRenderCallback?.();
	}

	scrollBy(lines: number): number {
		const requested = Number.isFinite(lines) ? Math.trunc(lines) : 0;
		if (requested === 0) return 0;
		const maxScrollTop = Math.max(
			0,
			this.contentHeight - this.currentViewportHeight,
		);
		const start = this.followingEnd ? maxScrollTop : this.currentScrollTop;
		const next = Math.max(0, Math.min(maxScrollTop, start + requested));
		const moved = next - start;
		const wasFollowingEnd = this.followingEnd;
		this.currentScrollTop = next;
		if (moved !== 0) {
			this.followingEnd = this.followEnd && next === maxScrollTop;
			this.followSuppressedAtEnd = false;
		}
		if (moved !== 0) this.markScrollbarActivity();
		const followChanged = this.followingEnd !== wasFollowingEnd;
		if (moved !== 0 || followChanged) this.requestRenderCallback?.();
		return requested - moved;
	}

	scrollToStart(): void {
		const changed =
			this.currentScrollTop !== 0 ||
			this.followingEnd !==
				(this.followEnd &&
					this.contentHeight <= this.currentViewportHeight);
		this.currentScrollTop = 0;
		this.followingEnd =
			this.followEnd && this.contentHeight <= this.currentViewportHeight;
		this.followSuppressedAtEnd = false;
		if (changed) {
			this.markScrollbarActivity();
			this.requestRenderCallback?.();
		}
	}

	scrollToEnd(): void {
		const next = Math.max(0, this.contentHeight - this.currentViewportHeight);
		const changed =
			this.currentScrollTop !== next || this.followingEnd !== this.followEnd;
		this.currentScrollTop = next;
		this.followingEnd = this.followEnd;
		this.followSuppressedAtEnd = false;
		if (changed) {
			this.markScrollbarActivity();
			this.requestRenderCallback?.();
		}
	}

	// layout ---------------------------------------------------------------------

	updateLayout(
		contentHeight: number,
		viewportHeight: number,
		requestRender: () => void,
	): void {
		this.contentHeight = Math.max(0, Math.floor(contentHeight));
		this.currentViewportHeight = Math.max(0, Math.floor(viewportHeight));
		this.requestRenderCallback = requestRender;
		const maxScrollTop = Math.max(
			0,
			this.contentHeight - this.currentViewportHeight,
		);
		if (this.followingEnd) {
			this.currentScrollTop = maxScrollTop;
		} else {
			this.currentScrollTop = Math.max(
				0,
				Math.min(this.currentScrollTop, maxScrollTop),
			);
		}
		if (this.currentScrollTop < maxScrollTop)
			this.followSuppressedAtEnd = false;
		const atEnd = this.currentScrollTop === maxScrollTop;
		if (this.followEnd && atEnd && !this.followSuppressedAtEnd) {
			this.followingEnd = true;
		}
		if (this.contentHeight <= this.currentViewportHeight)
			this.hideTransientScrollbar();
	}

	override addChild(_component: Component): void {
		throw new Error("One child only");
	}

	override removeChild(_component: Component): void {
		throw new Error("Cannot remove");
	}

	override clear(): void {
		throw new Error("Cannot clear");
	}

	override render(width: number): string[] {
		const contentWidth = this.getContentWidth(width);
		const lines = this.child.render(contentWidth);
		return contentWidth === width ? lines : lines.map((line) => `${line} `);
	}

	[LAYOUT_NODE](): ScrollLayoutNode {
		return { type: "scroll", component: this.child, state: this };
	}
}
