// SESSION SELECTOR ------------------------------------------------------------

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import * as os from "node:os";
import {
	type Component,
	Container,
	type Focusable,
	getKeybindings,
	Input,
	Spacer,
	Text,
	truncateToWidth,
	visibleWidth,
} from "@huranth/gama-tui";
import { Keymap } from "../../core/hotkeys.ts";
import type { SessionInfo, SessionListProgress } from "../../core/sessions.ts";
import { errorMessage as toErrorMessage } from "../../utils/errors.ts";
import { canonicalizePath as _canonicalizePath } from "../../utils/paths.ts";
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from "../../utils/time.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyText } from "./keybinding-hints.ts";
import {
	filterAndSortSessions,
	hasSessionName,
	type NameFilter,
	type SortMode,
} from "./session-selector-search.ts";

// CONSTANTS -------------------------------------------------------------------

const STATUS_INFO_MS = 2000;

const STATUS_ERROR_MS = 3000;

const LOAD_ERROR_MS = 4000;

const TRASH_TIMEOUT_MS = 5000;

const ERROR_HINT_MAX_CHARS = 200;

const MAX_VISIBLE = 10;

const MIN_MESSAGE_WIDTH = 10;

// TYPES -----------------------------------------------------------------------

type SessionScope = "current" | "all";

// tree node

interface SessionTreeNode {
	session: SessionInfo;
	children: SessionTreeNode[];
	latestActivity: number;
}

// session node

interface FlatSessionNode {
	session: SessionInfo;
	depth: number;
	isLast: boolean;
	ancestorContinues: boolean[];
}

// sessions loader

type SessionsLoader = (
	onProgress?: SessionListProgress,
	signal?: AbortSignal,
) => Promise<SessionInfo[]>;

// HELPERS ---------------------------------------------------------------------

function shortenPath(path: string): string {
	const home = os.homedir();
	if (!path) return path;
	if (
		path === home ||
		path.startsWith(`${home}/`) ||
		path.startsWith(`${home}\\`)
	) {
		return `~${path.slice(home.length)}`;
	}
	return path;
}

// RENDER ----------------------------------------------------------------------

function formatSessionDate(date: Date): string {
	const now = new Date();
	const diffMs = now.getTime() - date.getTime();
	const diffMins = Math.floor(diffMs / MS_PER_MINUTE);
	const diffHours = Math.floor(diffMs / MS_PER_HOUR);
	const diffDays = Math.floor(diffMs / MS_PER_DAY);

	if (diffMins < 1) return "now";
	if (diffMins < 60) return `${diffMins}m`;
	if (diffHours < 24) return `${diffHours}h`;
	if (diffDays < 7) return `${diffDays}d`;
	if (diffDays < 30) return `${Math.floor(diffDays / 7)}w`;
	if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo`;
	return `${Math.floor(diffDays / 365)}y`;
}

// GUARDS ----------------------------------------------------------------------

function canonicalizePath(path: string | undefined): string | undefined {
	if (!path) return path;
	return _canonicalizePath(path);
}

// CLASSES ---------------------------------------------------------------------

class SessionSelectorHeader implements Component {
	private requestRender: () => void;
	private confirmingDeletePath: string | null = null;
	private statusMessage: { type: "info" | "error"; message: string } | null =
		null;
	private statusTimeout: ReturnType<typeof setTimeout> | null = null;

	constructor(requestRender: () => void) {
		this.requestRender = requestRender;
	}

	setConfirmingDeletePath(path: string | null): void {
		this.confirmingDeletePath = path;
	}

	dispose(): void {
		this.clearStatusTimeout();
	}

	private clearStatusTimeout(): void {
		if (!this.statusTimeout) return;
		clearTimeout(this.statusTimeout);
		this.statusTimeout = null;
	}

	setStatusMessage(
		msg: { type: "info" | "error"; message: string } | null,
		autoHideMs?: number,
	): void {
		this.clearStatusTimeout();
		this.statusMessage = msg;
		if (!msg || !autoHideMs) return;

		this.statusTimeout = setTimeout(() => {
			this.statusMessage = null;
			this.statusTimeout = null;
			this.requestRender();
		}, autoHideMs);
	}

	invalidate(): void {}

	render(width: number): string[] {
		const title = theme.bold("Resume session");

		if (this.confirmingDeletePath !== null) {
			return [
				title,
				theme.fg("error", truncateToWidth("Delete session?", width, "...")),
			];
		}

		if (this.statusMessage) {
			const color = this.statusMessage.type === "error" ? "error" : "accent";
			return [
				title,
				theme.fg(
					color,
					truncateToWidth(this.statusMessage.message, width, "..."),
				),
			];
		}

		return [title];
	}
}

// session tree

function buildSessionTree(sessions: SessionInfo[]): SessionTreeNode[] {
	const byPath = new Map<string, SessionTreeNode>();

	for (const session of sessions) {
		const sessionPath = canonicalizePath(session.path) ?? session.path;
		byPath.set(sessionPath, {
			session,
			children: [],
			latestActivity: session.modified.getTime(),
		});
	}

	const roots: SessionTreeNode[] = [];

	for (const session of sessions) {
		const sessionPath = canonicalizePath(session.path) ?? session.path;
		const node = byPath.get(sessionPath)!;
		const parentPath = canonicalizePath(session.parentSessionPath);

		if (parentPath && byPath.has(parentPath)) {
			byPath.get(parentPath)!.children.push(node);
		} else {
			roots.push(node);
		}
	}

	const updateLatestActivity = (node: SessionTreeNode): number => {
		let latestActivity = node.session.modified.getTime();
		for (const child of node.children) {
			latestActivity = Math.max(latestActivity, updateLatestActivity(child));
		}
		node.latestActivity = latestActivity;
		return latestActivity;
	};

	for (const root of roots) {
		updateLatestActivity(root);
	}

	const sortNodes = (nodes: SessionTreeNode[]): void => {
		nodes.sort((a, b) => b.latestActivity - a.latestActivity);
		for (const node of nodes) {
			sortNodes(node.children);
		}
	};
	sortNodes(roots);

	return roots;
}

// session tree

function flattenSessionTree(roots: SessionTreeNode[]): FlatSessionNode[] {
	const result: FlatSessionNode[] = [];

	const walk = (
		node: SessionTreeNode,
		depth: number,
		ancestorContinues: boolean[],
		isLast: boolean,
	): void => {
		result.push({ session: node.session, depth, isLast, ancestorContinues });

		for (let i = 0; i < node.children.length; i++) {
			const childIsLast = i === node.children.length - 1;
			const continues = depth > 0 ? !isLast : false;
			walk(
				node.children[i]!,
				depth + 1,
				[...ancestorContinues, continues],
				childIsLast,
			);
		}
	};

	for (let i = 0; i < roots.length; i++) {
		walk(roots[i]!, 0, [], i === roots.length - 1);
	}

	return result;
}

// session list

class SessionList implements Component, Focusable {
	private allSessions: SessionInfo[] = [];
	private filteredSessions: FlatSessionNode[] = [];
	private selectedIndex: number = 0;
	private selectionTouched = false;
	private searchInput: Input;
	private showCwd = false;
	private sortMode: SortMode = "threaded";
	private nameFilter: NameFilter = "all";
	private keybindings: Keymap;
	private showPath = false;
	private confirmingDeletePath: string | null = null;
	private currentSessionCanonicalPath?: string;
	public onSelect?: (sessionPath: string) => void;
	public onCancel?: () => void;
	public onExit: () => void = () => {};
	public onToggleScope?: () => void;
	public onToggleSort?: () => void;
	public onToggleNameFilter?: () => void;
	public onTogglePath?: (showPath: boolean) => void;
	public onDeleteConfirmationChange?: (path: string | null) => void;
	public onDeleteSession?: (sessionPath: string) => Promise<void>;
	public onRenameSession?: (sessionPath: string) => void;
	public onError?: (message: string) => void;

	private _focused = false;

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.searchInput.focused = value;
	}

	constructor(
		sessions: SessionInfo[],
		showCwd: boolean,
		sortMode: SortMode,
		nameFilter: NameFilter,
		keybindings: Keymap,
		currentSessionFilePath?: string,
	) {
		this.allSessions = sessions;
		this.filteredSessions = [];
		this.searchInput = new Input();
		this.showCwd = showCwd;
		this.sortMode = sortMode;
		this.nameFilter = nameFilter;
		this.keybindings = keybindings;
		this.currentSessionCanonicalPath = canonicalizePath(
			currentSessionFilePath,
		);
		this.filterSessions("");

		this.searchInput.onSubmit = () => {
			if (this.filteredSessions[this.selectedIndex]) {
				const selected = this.filteredSessions[this.selectedIndex];
				if (this.onSelect) {
					this.onSelect(selected.session.path);
				}
			}
		};
	}

	// writer ---------------------------------------------------------------------

	setSortMode(sortMode: SortMode): void {
		this.sortMode = sortMode;
		this.filterSessions(this.searchInput.getValue());
	}

	setNameFilter(nameFilter: NameFilter): void {
		this.nameFilter = nameFilter;
		this.filterSessions(this.searchInput.getValue());
	}

	setSessions(sessions: SessionInfo[], showCwd: boolean): void {
		const selectedPath = this.selectionTouched
			? this.getSelectedSessionPath()
			: undefined;
		this.allSessions = sessions;
		this.showCwd = showCwd;
		this.filterSessions(this.searchInput.getValue());
		if (!this.selectionTouched) {
			this.selectedIndex = 0;
		} else if (selectedPath) {
			const selectedIndex = this.filteredSessions.findIndex(
				(node) => node.session.path === selectedPath,
			);
			if (selectedIndex >= 0) this.selectedIndex = selectedIndex;
		}
	}

	public getSelectedSessionPath(): string | undefined {
		const selected = this.filteredSessions[this.selectedIndex];
		return selected?.session.path;
	}

	// ----------------------------------------------------------------------------
	// INTERNAL HELPERS
	// ----------------------------------------------------------------------------

	private filterSessions(query: string): void {
		const trimmed = query.trim();
		const nameFiltered =
			this.nameFilter === "all"
				? this.allSessions
				: this.allSessions.filter((session) => hasSessionName(session));

		if (this.sortMode === "threaded" && !trimmed) {
			const roots = buildSessionTree(nameFiltered);
			this.filteredSessions = flattenSessionTree(roots);
		} else {
			const filtered = filterAndSortSessions(
				nameFiltered,
				query,
				this.sortMode,
				"all",
			);
			this.filteredSessions = filtered.map((session) => ({
				session,
				depth: 0,
				isLast: true,
				ancestorContinues: [],
			}));
		}
		this.selectedIndex = Math.min(
			this.selectedIndex,
			Math.max(0, this.filteredSessions.length - 1),
		);
	}

	private setConfirmingDeletePath(path: string | null): void {
		this.confirmingDeletePath = path;
		this.onDeleteConfirmationChange?.(path);
	}

	private startDeleteConfirmationForSelectedSession(): void {
		const selected = this.filteredSessions[this.selectedIndex];
		if (!selected) return;

		if (this.isCurrentSessionPath(selected.session.path)) {
			this.onError?.("Active session");
			return;
		}

		this.setConfirmingDeletePath(selected.session.path);
	}

	private isCurrentSessionPath(path: string): boolean {
		if (!this.currentSessionCanonicalPath) return false;
		return (
			(canonicalizePath(path) ?? path) === this.currentSessionCanonicalPath
		);
	}

	invalidate(): void {}

	render(width: number): string[] {
		const lines: string[] = [];

		lines.push(...this.searchInput.render(width));
		lines.push("");

		if (this.filteredSessions.length === 0) {
			let emptyMessage: string;
			if (this.nameFilter === "named") {
				emptyMessage = this.showCwd
					? "  No named sessions"
					: "  No named sessions here";
			} else if (this.showCwd) {
				emptyMessage = "  No sessions";
			} else {
				emptyMessage = "  No sessions here";
			}
			lines.push(
				theme.fg("muted", truncateToWidth(emptyMessage, width, "...")),
			);
			return lines;
		}

		const startIndex = Math.max(
			0,
			Math.min(
				this.selectedIndex - Math.floor(MAX_VISIBLE / 2),
				this.filteredSessions.length - MAX_VISIBLE,
			),
		);
		const endIndex = Math.min(
			startIndex + MAX_VISIBLE,
			this.filteredSessions.length,
		);

		for (let i = startIndex; i < endIndex; i++) {
			const node = this.filteredSessions[i]!;
			const session = node.session;
			const isSelected = i === this.selectedIndex;
			const isConfirmingDelete = session.path === this.confirmingDeletePath;
			const isCurrent = this.isCurrentSessionPath(session.path);

			const prefix = this.buildTreePrefix(node);

			const hasName = !!session.name;
			const displayText = session.name ?? session.firstMessage;
			const normalizedMessage = displayText
				.replace(/[\x00-\x1f\x7f]/g, " ")
				.trim();

			const age = formatSessionDate(session.modified);
			const msgCount = String(session.messageCount);
			let rightPart = `${msgCount} ${age}`;
			if (this.showCwd && session.cwd) {
				rightPart = `${shortenPath(session.cwd)} ${rightPart}`;
			}
			if (this.showPath) {
				rightPart = `${shortenPath(session.path)} ${rightPart}`;
			}

			const cursor = isSelected ? theme.fg("accent", "> ") : "  ";

			const prefixWidth = visibleWidth(prefix);
			const rightWidth = visibleWidth(rightPart) + 2;
			const availableForMsg = width - 2 - prefixWidth - rightWidth;

			const truncatedMsg = truncateToWidth(
				normalizedMessage,
				Math.max(MIN_MESSAGE_WIDTH, availableForMsg),
				"...",
			);

			let messageColor: "error" | "warning" | "accent" | null = null;
			if (isConfirmingDelete) {
				messageColor = "error";
			} else if (isCurrent) {
				messageColor = "accent";
			} else if (hasName) {
				messageColor = "warning";
			}
			let styledMsg = messageColor
				? theme.fg(messageColor, truncatedMsg)
				: truncatedMsg;
			if (isSelected) {
				styledMsg = theme.bold(styledMsg);
			}

			const leftPart = cursor + theme.fg("dim", prefix) + styledMsg;
			const leftWidth = visibleWidth(leftPart);
			const spacing = Math.max(
				1,
				width - leftWidth - visibleWidth(rightPart),
			);
			const styledRight = theme.fg(
				isConfirmingDelete ? "error" : "dim",
				rightPart,
			);

			let line = leftPart + " ".repeat(spacing) + styledRight;
			if (isSelected) {
				line = theme.bg("selectedBg", line);
			}
			lines.push(truncateToWidth(line, width));
		}

		if (startIndex > 0 || endIndex < this.filteredSessions.length) {
			const scrollText =
				`  ` +
				`(${this.selectedIndex + 1}/${this.filteredSessions.length})`;
			const scrollInfo = theme.fg(
				"muted",
				truncateToWidth(scrollText, width, ""),
			);
			lines.push(scrollInfo);
		}

		return lines;
	}

	private buildTreePrefix(node: FlatSessionNode): string {
		if (node.depth === 0) {
			return "";
		}

		const parts = node.ancestorContinues.map((continues) =>
			continues ? "│  " : "   ",
		);
		const branch = node.isLast ? "└─ " : "├─ ";
		return parts.join("") + branch;
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();

		if (this.confirmingDeletePath !== null) {
			if (kb.matches(keyData, "tui.select.confirm")) {
				const pathToDelete = this.confirmingDeletePath;
				this.setConfirmingDeletePath(null);
				void this.onDeleteSession?.(pathToDelete);
				return;
			}
			if (kb.matches(keyData, "tui.select.cancel")) {
				this.setConfirmingDeletePath(null);
				return;
			}
			return;
		}

		if (kb.matches(keyData, "tui.input.tab")) {
			if (this.onToggleScope) {
				this.onToggleScope();
			}
			return;
		}

		if (kb.matches(keyData, "app.session.toggleSort")) {
			this.onToggleSort?.();
			return;
		}

		if (this.keybindings.matches(keyData, "app.session.toggleNamedFilter")) {
			this.onToggleNameFilter?.();
			return;
		}

		if (kb.matches(keyData, "app.session.togglePath")) {
			this.showPath = !this.showPath;
			this.onTogglePath?.(this.showPath);
			return;
		}

		if (kb.matches(keyData, "app.session.delete")) {
			this.startDeleteConfirmationForSelectedSession();
			return;
		}

		if (kb.matches(keyData, "app.session.rename")) {
			const selected = this.filteredSessions[this.selectedIndex];
			if (selected) {
				this.onRenameSession?.(selected.session.path);
			}
			return;
		}

		if (kb.matches(keyData, "app.session.deleteNoninvasive")) {
			if (this.searchInput.getValue().length > 0) {
				this.searchInput.handleInput(keyData);
				this.filterSessions(this.searchInput.getValue());
				return;
			}

			this.startDeleteConfirmationForSelectedSession();
			return;
		}

		this.selectionTouched = true;
		if (kb.matches(keyData, "tui.select.up")) {
			this.selectedIndex = Math.max(0, this.selectedIndex - 1);
		} else if (kb.matches(keyData, "tui.select.down")) {
			this.selectedIndex = Math.max(
				0,
				Math.min(this.filteredSessions.length - 1, this.selectedIndex + 1),
			);
		} else if (kb.matches(keyData, "tui.select.pageUp")) {
			this.selectedIndex = Math.max(0, this.selectedIndex - MAX_VISIBLE);
		} else if (kb.matches(keyData, "tui.select.pageDown")) {
			this.selectedIndex = Math.max(
				0,
				Math.min(
					this.filteredSessions.length - 1,
					this.selectedIndex + MAX_VISIBLE,
				),
			);
		} else if (kb.matches(keyData, "tui.select.confirm")) {
			const selected = this.filteredSessions[this.selectedIndex];
			if (selected && this.onSelect) {
				this.onSelect(selected.session.path);
			}
		} else if (kb.matches(keyData, "tui.select.cancel")) {
			if (this.onCancel) {
				this.onCancel();
			}
		} else {
			this.searchInput.handleInput(keyData);
			this.filterSessions(this.searchInput.getValue());
		}
	}
}

// session file

async function deleteSessionFile(
	sessionPath: string,
): Promise<{ ok: boolean; method: "trash" | "unlink"; error?: string }> {
	const trashArgs = sessionPath.startsWith("-")
		? ["--", sessionPath]
		: [sessionPath];
	const trashResult = spawnSync("trash", trashArgs, {
		encoding: "utf-8",
		timeout: TRASH_TIMEOUT_MS,
	});

	const getTrashErrorHint = (): string | null => {
		const parts: string[] = [];
		if (trashResult.error) {
			parts.push(trashResult.error.message);
		}
		const stderr = trashResult.stderr?.trim();
		if (stderr) {
			parts.push(stderr.split("\n")[0] ?? stderr);
		}
		if (parts.length === 0) return null;
		return `delete failed: ${parts.join(", ").slice(0, ERROR_HINT_MAX_CHARS)}`;
	};

	if (trashResult.status === 0 || !existsSync(sessionPath)) {
		return { ok: true, method: "trash" };
	}

	try {
		await unlink(sessionPath);
		return { ok: true, method: "unlink" };
	} catch (err) {
		const unlinkError = toErrorMessage(err);
		const trashErrorHint = getTrashErrorHint();
		const error = trashErrorHint
			? `${unlinkError} (${trashErrorHint})`
			: unlinkError;
		return { ok: false, method: "unlink", error };
	}
}

// SELECTOR --------------------------------------------------------------------

export class SessionSelectorComponent extends Container implements Focusable {
	private sessionList: SessionList;
	private header: SessionSelectorHeader;
	private keybindings: Keymap;
	private scope: SessionScope = "current";
	private sortMode: SortMode = "threaded";
	private nameFilter: NameFilter = "all";
	private currentSessions: SessionInfo[] | null = null;
	private allSessions: SessionInfo[] | null = null;
	private currentSessionsLoader: SessionsLoader;
	private allSessionsLoader: SessionsLoader;
	private requestRender: () => void;
	private renameSession?: (
		sessionPath: string,
		currentName: string | undefined,
	) => Promise<void>;
	private currentLoad: AbortController | null = null;
	private allLoad: AbortController | null = null;

	private mode: "list" | "rename" = "list";
	private renameInput = new Input();
	private renameTargetPath: string | null = null;

	private _focused = false;

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.sessionList.focused = value;
		this.renameInput.focused = value;
		if (value && this.mode === "rename") {
			this.renameInput.focused = true;
		}
	}

	// ----------------------------------------------------------------------------
	// LIFECYCLE
	// ----------------------------------------------------------------------------

	dispose(): void {
		this.header.dispose();
		this.cancelLoads();
	}

	private buildBaseLayout(
		content: Component,
		options?: { showHeader?: boolean },
	): void {
		this.clear();
		this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder((s) => theme.fg("accent", s)));
		this.addChild(new Spacer(1));
		if (options?.showHeader ?? true) {
			this.addChild(this.header);
			this.addChild(new Spacer(1));
		}
		this.addChild(content);
		this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder((s) => theme.fg("accent", s)));
	}

	constructor(
		currentSessionsLoader: SessionsLoader,
		allSessionsLoader: SessionsLoader,
		onSelect: (sessionPath: string) => void,
		onCancel: () => void,
		onExit: () => void,
		requestRender: () => void,
		options?: {
			renameSession?: (
				sessionPath: string,
				currentName: string | undefined,
			) => Promise<void>;
			keybindings?: Keymap;
		},
		currentSessionFilePath?: string,
	) {
		super();
		this.keybindings = options?.keybindings ?? Keymap.create();
		this.currentSessionsLoader = currentSessionsLoader;
		this.allSessionsLoader = allSessionsLoader;
		this.requestRender = requestRender;
		this.header = new SessionSelectorHeader(this.requestRender);
		const renameSession = options?.renameSession;
		this.renameSession = renameSession;

		this.sessionList = new SessionList(
			[],
			false,
			this.sortMode,
			this.nameFilter,
			this.keybindings,
			currentSessionFilePath,
		);

		this.buildBaseLayout(this.sessionList);

		this.renameInput.onSubmit = (value) => {
			void this.confirmRename(value);
		};

		const clearStatusMessage = () => this.header.setStatusMessage(null);
		this.sessionList.onSelect = (sessionPath) => {
			clearStatusMessage();
			this.cancelLoads();
			onSelect(sessionPath);
		};
		this.sessionList.onCancel = () => {
			clearStatusMessage();
			this.cancelLoads();
			onCancel();
		};
		this.sessionList.onExit = () => {
			clearStatusMessage();
			this.cancelLoads();
			onExit();
		};
		this.sessionList.onToggleScope = () => this.toggleScope();
		this.sessionList.onToggleSort = () => this.toggleSortMode();
		this.sessionList.onToggleNameFilter = () => this.toggleNameFilter();
		this.sessionList.onRenameSession = (sessionPath) => {
			if (!renameSession) return;
			if (this.scope === "current" ? this.currentLoad : this.allLoad) return;

			const sessions =
				this.scope === "all"
					? (this.allSessions ?? [])
					: (this.currentSessions ?? []);
			const session = sessions.find((s) => s.path === sessionPath);
			this.enterRenameMode(sessionPath, session?.name);
		};

		this.sessionList.onTogglePath = () => {
			this.requestRender();
		};
		this.sessionList.onDeleteConfirmationChange = (path) => {
			this.header.setConfirmingDeletePath(path);
			this.requestRender();
		};
		this.sessionList.onError = (msg) => {
			this.header.setStatusMessage(
				{ type: "error", message: msg },
				STATUS_ERROR_MS,
			);
			this.requestRender();
		};

		this.sessionList.onDeleteSession = async (sessionPath: string) => {
			const result = await deleteSessionFile(sessionPath);

			if (result.ok) {
				if (this.currentSessions) {
					this.currentSessions = this.currentSessions.filter(
						(s) => s.path !== sessionPath,
					);
				}
				if (this.allSessions) {
					this.allSessions = this.allSessions.filter(
						(s) => s.path !== sessionPath,
					);
				}

				const sessions =
					this.scope === "all"
						? (this.allSessions ?? [])
						: (this.currentSessions ?? []);
				const showCwd = this.scope === "all";
				this.sessionList.setSessions(sessions, showCwd);

				const msg =
					result.method === "trash"
						? "Session trashed"
						: "Session deleted";
				this.header.setStatusMessage(
					{ type: "info", message: msg },
					STATUS_INFO_MS,
				);
				await this.refreshSessionsAfterMutation();
			} else {
				const errorMessage = result.error ?? "Unknown error";
				this.header.setStatusMessage(
					{ type: "error", message: `Delete failed: ${errorMessage}` },
					STATUS_ERROR_MS,
				);
			}

			this.requestRender();
		};

		void this.loadScope("current");
	}

	handleInput(data: string): void {
		if (this.mode === "rename") {
			const kb = getKeybindings();
			if (kb.matches(data, "tui.select.cancel")) {
				this.exitRenameMode();
				return;
			}
			this.renameInput.handleInput(data);
			return;
		}

		this.sessionList.handleInput(data);
	}

	private cancelLoads(): void {
		if (this.currentLoad) {
			this.currentLoad.abort();
			this.currentLoad = null;
			this.currentSessions = null;
		}
		if (this.allLoad) {
			this.allLoad.abort();
			this.allLoad = null;
			this.allSessions = null;
		}
	}

	private enterRenameMode(
		sessionPath: string,
		currentName: string | undefined,
	): void {
		this.mode = "rename";
		this.renameTargetPath = sessionPath;
		this.renameInput.setValue(currentName ?? "");
		this.renameInput.handleInput("\x01");
		this.renameInput.focused = true;

		const panel = new Container();
		panel.addChild(new Text(theme.bold("Rename Session"), 1, 0));
		panel.addChild(new Spacer(1));
		panel.addChild(this.renameInput);
		panel.addChild(new Spacer(1));
		panel.addChild(
			new Text(
				theme.fg(
					"muted",
					`${keyText("tui.select.confirm")} save, ` +
						`${keyText("tui.select.cancel")} cancel`,
				),
				1,
				0,
			),
		);

		this.buildBaseLayout(panel, { showHeader: false });
		this.requestRender();
	}

	private exitRenameMode(): void {
		this.mode = "list";
		this.renameTargetPath = null;

		this.buildBaseLayout(this.sessionList);

		this.requestRender();
	}

	private async confirmRename(value: string): Promise<void> {
		const next = value.trim();
		if (!next) return;
		const target = this.renameTargetPath;
		if (!target) {
			this.exitRenameMode();
			return;
		}

		const renameSession = this.renameSession;
		if (!renameSession) {
			this.exitRenameMode();
			return;
		}

		try {
			await renameSession(target, next);
			await this.refreshSessionsAfterMutation();
		} catch (error) {
			const message = toErrorMessage(error);
			this.header.setStatusMessage(
				{ type: "error", message: `Rename failed: ${message}` },
				STATUS_ERROR_MS,
			);
			this.requestRender();
		} finally {
			this.exitRenameMode();
		}
	}

	private async loadScope(scope: SessionScope): Promise<void> {
		if (scope === "current" ? this.currentLoad : this.allLoad) return;

		const showCwd = scope === "all";
		const controller = new AbortController();
		if (scope === "current") {
			this.currentLoad = controller;
		} else {
			this.allLoad = controller;
		}
		this.requestRender();

		const isActive = () =>
			(scope === "current" ? this.currentLoad : this.allLoad) === controller;
		const onProgress: SessionListProgress = (
			_loaded,
			_total,
			partialSessions,
		) => {
			if (!isActive()) return;
			if (partialSessions) {
				const sessions = [...partialSessions];
				if (scope === "current") {
					this.currentSessions = sessions;
				} else {
					this.allSessions = sessions;
				}
				if (scope === this.scope)
					this.sessionList.setSessions(sessions, showCwd);
			}
			if (scope !== this.scope) return;
			this.requestRender();
		};

		try {
			const sessions = await (scope === "current"
				? this.currentSessionsLoader(onProgress, controller.signal)
				: this.allSessionsLoader(onProgress, controller.signal));
			if (!isActive()) return;

			if (scope === "current") {
				this.currentSessions = sessions;
				this.currentLoad = null;
			} else {
				this.allSessions = sessions;
				this.allLoad = null;
			}

			if (scope !== this.scope) return;
			this.sessionList.setSessions(sessions, showCwd);
			this.requestRender();
		} catch (err) {
			if (!isActive()) return;
			if (scope === "current") {
				this.currentLoad = null;
				this.currentSessions = null;
			} else {
				this.allLoad = null;
				this.allSessions = null;
			}
			if (scope !== this.scope) return;

			const message = toErrorMessage(err);
			this.header.setStatusMessage(
				{ type: "error", message: `Load failed: ${message}` },
				LOAD_ERROR_MS,
			);
			this.sessionList.setSessions([], showCwd);
			this.requestRender();
		}
	}

	private toggleSortMode(): void {
		this.sortMode =
			this.sortMode === "threaded"
				? "recent"
				: this.sortMode === "recent"
					? "relevance"
					: "threaded";
		this.sessionList.setSortMode(this.sortMode);
		this.requestRender();
	}

	private toggleNameFilter(): void {
		this.nameFilter = this.nameFilter === "all" ? "named" : "all";
		this.sessionList.setNameFilter(this.nameFilter);
		this.requestRender();
	}

	private async refreshSessionsAfterMutation(): Promise<void> {
		this.cancelLoads();
		this.currentSessions = null;
		this.allSessions = null;
		await this.loadScope(this.scope);
	}

	private toggleScope(): void {
		this.scope = this.scope === "current" ? "all" : "current";
		const sessions =
			this.scope === "current" ? this.currentSessions : this.allSessions;
		const loading =
			(this.scope === "current" ? this.currentLoad : this.allLoad) !== null;
		this.sessionList.setSessions(sessions ?? [], this.scope === "all");
		this.requestRender();
		if (sessions === null && !loading) void this.loadScope(this.scope);
	}

	getSessionList(): SessionList {
		return this.sessionList;
	}
}
