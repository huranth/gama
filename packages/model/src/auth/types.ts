// AUTH TYPES ------------------------------------------------------------------

import type { ProviderEnv, ProviderHeaders } from "../types.ts";

// CREDENTIALS -----------------------------------------------------------------

export interface ModelAuth {
	apiKey?: string;
	headers?: ProviderHeaders;
	baseUrl?: string;
}

// key credential

export interface ApiKeyCredential {
	type: "api_key";
	key?: string;
	env?: ProviderEnv;
}

// credential

export type Credential = ApiKeyCredential;

// credential info

export interface CredentialInfo {
	providerId: string;
	type: Credential["type"];
}

// STORES ----------------------------------------------------------------------

export interface AuthOperationOptions {
	signal?: AbortSignal;
}

// credential store

export interface CredentialStore {
	read(
		providerId: string,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined>;

	list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]>;

	modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined>;

	delete(providerId: string, options?: AuthOperationOptions): Promise<void>;
}

// INTERACTION -----------------------------------------------------------------

export interface AuthContext {
	env(name: string): Promise<string | undefined>;
	fileExists(path: string): Promise<boolean>;
}

// auth result

export interface AuthResult {
	auth: ModelAuth;
	env?: ProviderEnv;
	source?: string;
}

// auth check

export interface AuthCheck {
	source?: string;
	type: "api_key";
}

// auth type

export type AuthType = "api_key";

// auth prompt

export type AuthPrompt = { signal?: AbortSignal } & (
	| { type: "text"; message: string; placeholder?: string }
	| { type: "secret"; message: string; placeholder?: string }
	| {
			type: "select";
			message: string;
			options: readonly {
				id: string;
				label: string;
				description?: string;
			}[];
	  }
	| { type: "manual_code"; message: string; placeholder?: string }
);

// info link

export interface AuthInfoLink {
	url: string;
	label?: string;
}

// auth event

export type AuthEvent =
	| { type: "info"; message: string; links?: readonly AuthInfoLink[] }
	| { type: "auth_url"; url: string; instructions?: string }
	| {
			type: "device_code";
			userCode: string;
			verificationUri: string;
			intervalSeconds?: number;
			expiresInSeconds?: number;
	  }
	| { type: "progress"; message: string };

// API -------------------------------------------------------------------------

export interface AuthInteraction {
	signal?: AbortSignal;

	prompt(prompt: AuthPrompt): Promise<string>;
	notify(event: AuthEvent): void;
}

// auth interaction

export type ProviderAuthInteraction = AuthInteraction & { signal: AbortSignal };

// key auth

export interface ApiKeyAuth {
	name: string;

	login?(interaction: ProviderAuthInteraction): Promise<ApiKeyCredential>;

	check?(input: {
		ctx: AuthContext;
		credential?: ApiKeyCredential;
		signal: AbortSignal;
	}): Promise<AuthCheck | undefined>;

	resolve(input: {
		ctx: AuthContext;
		credential?: ApiKeyCredential;
		signal: AbortSignal;
	}): Promise<AuthResult | undefined>;
}

// provider auth

export interface ProviderAuth {
	apiKey?: ApiKeyAuth;
}
