// LAYOUT NODE -----------------------------------------------------------------

import type { Component } from "./screen.ts";

// layout viewport

export interface LayoutViewport {
	width: number;
	height: number;
}

// layout entry

export interface StackLayoutEntry {
	component: Component;
	basis?: number | "auto";
	grow?: number;
	shrink?: number;
	minSize?: number;
	maxSize?: number;
	visible?: (viewport: LayoutViewport) => boolean;
}

// layout node

export interface StackLayoutNode {
	type: "vstack" | "hstack";
	entries: readonly StackLayoutEntry[];
	gap: number;
	align: "stretch" | "start" | "center" | "end";
}

// layout state

export interface ScrollLayoutState {
	readonly scrollTop: number;
	readonly primary: boolean;
	readonly overscroll: "chain" | "contain";
	readonly align: "start" | "end";
	readonly viewportHeight: number;
	getContentWidth(width: number): number;
	updateLayout(
		contentHeight: number,
		viewportHeight: number,
		requestRender: () => void,
	): void;
}

// layout node

export interface ScrollLayoutNode {
	type: "scroll";
	component: Component;
	state: ScrollLayoutState;
}

// layout node

export type LayoutNode = StackLayoutNode | ScrollLayoutNode;

export const LAYOUT_NODE = Symbol.for("@huranth/gama-tui/layout-node");

// layout component

export interface LayoutComponent extends Component {
	[LAYOUT_NODE](): LayoutNode;
}

// layout node

export function getLayoutNode(component: Component): LayoutNode | undefined {
	const candidate = component as Partial<LayoutComponent>;
	return typeof candidate[LAYOUT_NODE] === "function"
		? candidate[LAYOUT_NODE]()
		: undefined;
}
