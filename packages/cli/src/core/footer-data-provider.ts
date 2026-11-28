// FOOTER DATA -----------------------------------------------------------------

import { type ExecFileException, execFile, spawnSync } from "child_process";
import {
	existsSync,
	type FSWatcher,
	readFileSync,
	type Stats,
	statSync,
	unwatchFile,
	watchFile,
} from "fs";
import { dirname, join, resolve } from "path";
import {
	closeWatcher,
	FS_WATCH_RETRY_DELAY_MS,
	watchWithErrorHandler,
} from "../utils/fs-watch.ts";

// CONSTANTS -------------------------------------------------------------------

const HEAD_REF_PREFIX = "ref: refs/heads/";

const HEAD_POLL_INTERVAL_MS = 1000;

const REFTABLE_POLL_INTERVAL_MS = 250;

const DETACHED_BRANCH = "detached";

const GIT_BRANCH_ARGS = [
	"--no-optional-locks",
	"symbolic-ref",
	"--quiet",
	"--short",
	"HEAD",
];

// wsl environment

function isWslEnvironment(): boolean {
	return (
		process.platform === "linux" &&
		!!(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP)
	);
}

// repo path

function isWindowsMountedRepoPath(repoDir: string): boolean {
	return /^\/mnt\/[a-z](?:\/|$)/i.test(repoDir);
}

// git head

function shouldPollGitHead(repoDir: string): boolean {
	return isWslEnvironment() && isWindowsMountedRepoPath(repoDir);
}

// READER ----------------------------------------------------------------------

function readHeadBranch(content: string): string {
	if (!content.startsWith(HEAD_REF_PREFIX)) return DETACHED_BRANCH;

	return content.slice(HEAD_REF_PREFIX.length);
}

// HELPERS ---------------------------------------------------------------------

function fileChanged(current: Stats, previous: Stats): boolean {
	return (
		current.mtimeMs !== previous.mtimeMs ||
		current.ctimeMs !== previous.ctimeMs ||
		current.size !== previous.size
	);
}

// MATH ------------------------------------------------------------------------

function resolveBranchWithGitSync(repoDir: string): string | null {
	const result = spawnSync("git", GIT_BRANCH_ARGS, {
		cwd: repoDir,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	});
	const branch = result.status === 0 ? result.stdout.trim() : "";
	return branch || null;
}

// git async

function resolveBranchWithGitAsync(repoDir: string): Promise<string | null> {
	return new Promise((resolvePromise) => {
		execFile(
			"git",
			GIT_BRANCH_ARGS,
			{
				cwd: repoDir,
				encoding: "utf8",
			},
			(error: ExecFileException | null, stdout: string) => {
				if (error) {
					resolvePromise(null);
					return;
				}

				const branch = stdout.trim();
				resolvePromise(branch || null);
			},
		);
	});
}

// GIT -------------------------------------------------------------------------

export type GitPaths = {
	repoDir: string;
	commonGitDir: string;
	headPath: string;
};

// data provider

export type ReadonlyFooterDataProvider = Pick<
	FooterDataProvider,
	| "getGitBranch"
	| "getExtensionStatuses"
	| "getAvailableProviderCount"
	| "onBranchChange"
>;

// git paths

export function findGitPaths(cwd: string): GitPaths | null {
	let dir = cwd;
	while (true) {
		const gitPath = join(dir, ".git");
		if (existsSync(gitPath)) {
			try {
				const stat = statSync(gitPath);
				if (stat.isFile()) {
					const content = readFileSync(gitPath, "utf8").trim();
					if (content.startsWith("gitdir: ")) {
						const gitDir = resolve(dir, content.slice(8).trim());
						const headPath = join(gitDir, "HEAD");
						if (!existsSync(headPath)) return null;
						const commonDirPath = join(gitDir, "commondir");
						const commonGitDir = existsSync(commonDirPath)
							? resolve(
									gitDir,
									readFileSync(commonDirPath, "utf8").trim(),
								)
							: gitDir;
						return { repoDir: dir, commonGitDir, headPath };
					}
				} else if (stat.isDirectory()) {
					const headPath = join(gitPath, "HEAD");
					if (!existsSync(headPath)) return null;
					return { repoDir: dir, commonGitDir: gitPath, headPath };
				}
			} catch {
				// bad path
				return null;
			}
		}
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

// PROVIDER --------------------------------------------------------------------

export class FooterDataProvider {
	private static readonly WATCH_DEBOUNCE_MS = 500;

	private cwd: string;

	private extensionStatuses = new Map<string, string>();
	private availableProviderCount = 0;
	private branchChangeCallbacks = new Set<() => void>();

	private cachedBranch: string | null | undefined = undefined;
	private gitPaths: GitPaths | null | undefined = undefined;

	private headWatcher: FSWatcher | null = null;
	private headWatchFilePath: string | null = null;
	private headWatchFileListener:
		| ((current: Stats, previous: Stats) => void)
		| null = null;
	private reftableWatcher: FSWatcher | null = null;
	private reftableTablesListWatcher: FSWatcher | null = null;
	private reftableTablesListPath: string | null = null;

	private refreshTimer: ReturnType<typeof setTimeout> | null = null;
	private gitWatcherRetryTimer: ReturnType<typeof setTimeout> | null = null;
	private refreshInFlight = false;
	private refreshPending = false;
	private cwdGeneration = 0;

	private disposed = false;

	constructor(cwd: string) {
		this.cwd = cwd;
		this.gitPaths = findGitPaths(cwd);
		this.setupGitWatcher();
	}

	getGitBranch(): string | null {
		if (this.cachedBranch === undefined) {
			this.cachedBranch = this.resolveGitBranchSync();
		}
		return this.cachedBranch;
	}

	getExtensionStatuses(): ReadonlyMap<string, string> {
		return this.extensionStatuses;
	}

	onBranchChange(callback: () => void): () => void {
		this.branchChangeCallbacks.add(callback);
		return () => this.branchChangeCallbacks.delete(callback);
	}

	setExtensionStatus(key: string, text: string | undefined): void {
		if (text === undefined) {
			this.extensionStatuses.delete(key);
		} else {
			this.extensionStatuses.set(key, text);
		}
	}

	clearExtensionStatuses(): void {
		this.extensionStatuses.clear();
	}

	getAvailableProviderCount(): number {
		return this.availableProviderCount;
	}

	setAvailableProviderCount(count: number): void {
		this.availableProviderCount = count;
	}

	setCwd(cwd: string): void {
		if (this.cwd === cwd) {
			return;
		}

		this.cwd = cwd;

		this.cwdGeneration += 1;
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
			this.refreshTimer = null;
		}
		this.clearGitWatchers();
		this.cachedBranch = undefined;
		this.gitPaths = findGitPaths(cwd);
		this.setupGitWatcher();
		this.notifyBranchChange();
	}

	dispose(): void {
		this.disposed = true;
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
			this.refreshTimer = null;
		}
		this.clearGitWatchers();
		this.branchChangeCallbacks.clear();
	}

	private notifyBranchChange(): void {
		for (const cb of this.branchChangeCallbacks) {
			cb();
		}
	}

	private scheduleRefresh(): void {
		if (this.disposed || this.refreshTimer) return;
		if (this.refreshInFlight) {
			this.refreshPending = true;
			return;
		}
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = null;
			void this.refreshGitBranchAsync();
		}, FooterDataProvider.WATCH_DEBOUNCE_MS);
	}

	private async refreshGitBranchAsync(): Promise<void> {
		if (this.disposed) return;
		if (this.refreshInFlight) {
			this.refreshPending = true;
			return;
		}

		this.refreshInFlight = true;
		const generation = this.cwdGeneration;
		try {
			const nextBranch = await this.resolveGitBranchAsync();

			if (this.disposed || generation !== this.cwdGeneration) return;
			if (
				this.cachedBranch !== undefined &&
				this.cachedBranch !== nextBranch
			) {
				this.cachedBranch = nextBranch;
				this.notifyBranchChange();
				return;
			}
			this.cachedBranch = nextBranch;
		} finally {
			this.refreshInFlight = false;
			if (this.refreshPending && !this.disposed) {
				this.refreshPending = false;
				this.scheduleRefresh();
			}
		}
	}

	private resolveGitBranchSync(): string | null {
		try {
			if (!this.gitPaths) return null;

			const content = readFileSync(this.gitPaths.headPath, "utf8").trim();
			const branch = readHeadBranch(content);
			if (branch !== ".invalid") return branch;

			return (
				resolveBranchWithGitSync(this.gitPaths.repoDir) ?? DETACHED_BRANCH
			);
		} catch {
			// bad head
			return null;
		}
	}

	private async resolveGitBranchAsync(): Promise<string | null> {
		try {
			if (!this.gitPaths) return null;

			const content = readFileSync(this.gitPaths.headPath, "utf8").trim();
			const branch = readHeadBranch(content);
			if (branch !== ".invalid") return branch;

			return (
				(await resolveBranchWithGitAsync(this.gitPaths.repoDir)) ??
				DETACHED_BRANCH
			);
		} catch {
			// bad head
			return null;
		}
	}

	private clearGitWatchers(): void {
		closeWatcher(this.headWatcher);
		this.headWatcher = null;
		if (this.headWatchFilePath && this.headWatchFileListener) {
			unwatchFile(this.headWatchFilePath, this.headWatchFileListener);
			this.headWatchFilePath = null;
			this.headWatchFileListener = null;
		}
		closeWatcher(this.reftableWatcher);
		this.reftableWatcher = null;
		closeWatcher(this.reftableTablesListWatcher);
		this.reftableTablesListWatcher = null;
		if (this.reftableTablesListPath) {
			unwatchFile(this.reftableTablesListPath);
			this.reftableTablesListPath = null;
		}
		if (this.gitWatcherRetryTimer) {
			clearTimeout(this.gitWatcherRetryTimer);
			this.gitWatcherRetryTimer = null;
		}
	}

	private scheduleGitWatcherRetry(): void {
		if (this.disposed || this.gitWatcherRetryTimer) {
			return;
		}

		this.gitWatcherRetryTimer = setTimeout(() => {
			this.gitWatcherRetryTimer = null;
			this.setupGitWatcher();
		}, FS_WATCH_RETRY_DELAY_MS);
	}

	private handleGitWatcherError(): void {
		this.clearGitWatchers();
		this.scheduleGitWatcherRetry();
	}

	private setupGitWatcher(): void {
		this.clearGitWatchers();
		if (!this.gitPaths) return;

		const pollGitHead = shouldPollGitHead(this.gitPaths.repoDir);

		this.headWatcher = watchWithErrorHandler(
			dirname(this.gitPaths.headPath),
			(_eventType, filename) => {
				if (!filename || filename === "HEAD") {
					this.scheduleRefresh();
				}
			},
			() => this.handleGitWatcherError(),
		);
		if (pollGitHead) {
			this.headWatchFilePath = this.gitPaths.headPath;
			this.headWatchFileListener = (current, previous) => {
				if (fileChanged(current, previous)) this.scheduleRefresh();
			};
			watchFile(
				this.headWatchFilePath,
				{ interval: HEAD_POLL_INTERVAL_MS },
				this.headWatchFileListener,
			);
		}
		if (!this.headWatcher && !pollGitHead) {
			return;
		}

		const reftableDir = join(this.gitPaths.commonGitDir, "reftable");
		if (existsSync(reftableDir)) {
			this.reftableWatcher = watchWithErrorHandler(
				reftableDir,
				() => {
					this.scheduleRefresh();
				},
				() => this.handleGitWatcherError(),
			);
			if (!this.reftableWatcher) {
				return;
			}

			const tablesListPath = join(reftableDir, "tables.list");
			if (existsSync(tablesListPath)) {
				this.reftableTablesListPath = tablesListPath;
				this.reftableTablesListWatcher = watchWithErrorHandler(
					tablesListPath,
					() => {
						this.scheduleRefresh();
					},
					() => this.handleGitWatcherError(),
				);
				if (!this.reftableTablesListWatcher) {
					return;
				}
				watchFile(
					tablesListPath,
					{ interval: REFTABLE_POLL_INTERVAL_MS },
					(current, previous) => {
						if (fileChanged(current, previous)) this.scheduleRefresh();
					},
				);
			}
		}
	}
}
