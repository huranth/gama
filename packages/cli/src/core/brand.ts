// BRAND -----------------------------------------------------------------------

// TYPES -----------------------------------------------------------------------

export interface BrandInput {
	name: string;
	title: string;
	configDir: string;
	version: string;
	site?: string;
	repo?: string;
	updateCheck?: string;
	docs?: string;
	releases?: string;
	shareViewer?: string;
	installPing?: string;
}

// brand env

export interface BrandEnv {
	prefix: string;
	agentDir: string;
	sessionDir: string;
	codingAgent: string;
	updateUrl: string;
	releasesUrl: string;
	shareViewerUrl: string;
	installPingUrl: string;
	offline: string;
	skipVersionCheck: string;
	startupBenchmark: string;
	telemetry: string;
	experimental: string;
	clearOnShrink: string;
	hardwareCursor: string;
	timing: string;
	sessionId: string;
	sessionFile: string;
	provider: string;
	model: string;
	reasoningLevel: string;
}

// brand urls

export interface BrandUrls {
	site: string;
	docs: string;
	releases: string;
	shareViewer: string;
	updateCheck: string;
	installPing: string;
}

// brand headers

export interface BrandHeaders {
	openRouter: Record<string, string>;
	nvidia: Record<string, string>;
	cloudflare: Record<string, string>;
}

// brand

export interface Brand {
	appName: string;
	slug: string;
	appTitle: string;
	displayName: string;
	configDir: string;
	repo: string;
	env: BrandEnv;
	urls: BrandUrls;
	headers: BrandHeaders;
	userAgent: (version?: string) => string;
}

// HELPERS ---------------------------------------------------------------------

function slugName(name: string): string {
	return name.trim().toLowerCase().replace(/\s+/g, "-");
}

// env prefix

function envPrefix(name: string): string {
	return name.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

// display name

function displayName(name: string): string {
	if (!name) return name;
	return name[0].toUpperCase() + name.slice(1);
}

// runtime name

function runtimeName(): string {
	if (process.versions.bun) return `bun/${process.versions.bun}`;
	return `node/${process.version}`;
}

// BUILDERS --------------------------------------------------------------------

export function readUrl(value: unknown): string | undefined {
	const text = typeof value === "string" ? value.trim() : "";
	if (!text) return undefined;

	try {
		const url = new URL(text);
		if (url.protocol !== "http:" && url.protocol !== "https:")
			return undefined;
		if (!url.hostname) return undefined;
		return text;
	} catch {
		// bad url
		return undefined;
	}
}

// MATH ------------------------------------------------------------------------

export function resolveBrandUrl(envName: string, fallback: string): string {
	return readUrl(process.env[envName]) ?? fallback;
}

// create brand

export function createBrand(input: BrandInput): Brand {
	const appName = input.name;
	const slug = slugName(appName);
	const prefix = envPrefix(appName);
	const site = readUrl(input.site) ?? `https://${slug}.dev`;
	const repo = input.repo?.trim() || `${slug}/${slug}`;
	const updateCheck =
		readUrl(input.updateCheck) ??
		`https://${slug}-update.vercel.app/api/latest-version`;
	const docs =
		readUrl(input.docs) ??
		`https://github.com/${repo}/tree/main/packages/cli`;
	const urls: BrandUrls = {
		site,
		docs,
		releases:
			readUrl(input.releases) ??
			`https://github.com/${repo}/releases/latest`,
		shareViewer: readUrl(input.shareViewer) ?? `${site}/session/`,
		updateCheck,
		installPing: readUrl(input.installPing) ?? `${site}/api/report-install`,
	};

	return {
		appName,
		slug,
		appTitle: input.title,
		displayName: displayName(appName),
		configDir: input.configDir,
		repo,
		env: {
			prefix,
			agentDir: `${prefix}_CODING_AGENT_DIR`,
			sessionDir: `${prefix}_CODING_AGENT_SESSION_DIR`,
			codingAgent: `${prefix}_CODING_AGENT`,
			updateUrl: `${prefix}_UPDATE_URL`,
			releasesUrl: `${prefix}_RELEASES_URL`,
			shareViewerUrl: `${prefix}_SHARE_VIEWER_URL`,
			installPingUrl: `${prefix}_INSTALL_PING_URL`,
			offline: `${prefix}_OFFLINE`,
			skipVersionCheck: `${prefix}_SKIP_VERSION_CHECK`,
			startupBenchmark: `${prefix}_STARTUP_BENCHMARK`,
			telemetry: `${prefix}_TELEMETRY`,
			experimental: `${prefix}_EXPERIMENTAL`,
			clearOnShrink: `${prefix}_CLEAR_ON_SHRINK`,
			hardwareCursor: `${prefix}_HARDWARE_CURSOR`,
			timing: `${prefix}_TIMING`,
			sessionId: `${prefix}_SESSION_ID`,
			sessionFile: `${prefix}_SESSION_FILE`,
			provider: `${prefix}_PROVIDER`,
			model: `${prefix}_MODEL`,
			reasoningLevel: `${prefix}_REASONING_LEVEL`,
		},
		urls,
		headers: {
			openRouter: {
				"HTTP-Referer": site,
				"X-OpenRouter-Title": appName,
				"X-OpenRouter-Categories": "cli-agent",
			},
			nvidia: { "X-BILLING-INVOKE-ORIGIN": displayName(appName) },
			cloudflare: { "User-Agent": appName },
		},
		userAgent(version = input.version): string {
			return `${appName}/${version} (${process.platform}; ${runtimeName()}; ${process.arch})`;
		},
	};
}
