// LATEST VERSION --------------------------------------------------------------

const DEFAULT_PACKAGE_NAME = "@huranth/gama-harness";

const DEFAULT_REGISTRY_URL =
	process.env.NPM_REGISTRY_URL?.trim() || "https://registry.npmjs.org";

const DEFAULT_PACKAGE_SITE = "https://www.npmjs.com";

const REGISTRY_TIMEOUT_MS = 5000;

const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

const NO_STORE = { "cache-control": "no-store" } as const;

// CONFIG ----------------------------------------------------------------------

export const config = { runtime: "edge" };

// package name
function getPackageName(): string {
	const override = process.env.GAMA_PACKAGE_NAME?.trim();
	return override || DEFAULT_PACKAGE_NAME;
}

// registry url
function getRegistryUrl(): string {
	const override =
		process.env.GAMA_NPM_REGISTRY?.trim() ||
		process.env.NPM_REGISTRY_URL?.trim();
	return (override || DEFAULT_REGISTRY_URL).replace(/\/+$/, "");
}

// site url
function getPackageSiteUrl(): string {
	const override = process.env.GAMA_NPM_SITE?.trim();
	return (override || DEFAULT_PACKAGE_SITE).replace(/\/+$/, "");
}

// registry unavailable
function registryUnavailable(): Response {
	return Response.json(
		{ error: "registry unavailable" },
		{ status: 503, headers: NO_STORE },
	);
}

// latest version
export default async function latestVersion(
	request: Request,
): Promise<Response> {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return Response.json(
			{ error: "method not allowed" },
			{ status: 405, headers: { allow: "GET, HEAD", ...NO_STORE } },
		);
	}

	if (request.method === "HEAD") {
		return new Response(null, { status: 200, headers: NO_STORE });
	}

	const packageName = getPackageName();
	const registryUrl =
		`${getRegistryUrl()}/` + `${encodeURIComponent(packageName)}/latest`;

	let registry: Response;
	try {
		registry = await fetch(registryUrl, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
		});
	} catch {
		return registryUnavailable();
	}

	if (!registry.ok) {
		try {
			await registry.body?.cancel();
		} catch {
			// best effort
		}

		return registryUnavailable();
	}

	let data: unknown;
	try {
		data = await registry.json();
	} catch {
		return registryUnavailable();
	}

	const payload = data as { version?: unknown };
	const version =
		data !== null &&
		typeof data === "object" &&
		typeof payload.version === "string"
			? payload.version.trim()
			: "";
	if (!VERSION_PATTERN.test(version)) {
		return registryUnavailable();
	}

	const body = {
		version,
		packageName,
		url: `${getPackageSiteUrl()}/package/${packageName}`,
	};

	return Response.json(body, {
		headers: {
			"cache-control": "public, s-maxage=60, stale-while-revalidate=300",
		},
	});
}
