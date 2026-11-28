// DIAGNOSTICS -----------------------------------------------------------------

import type { JsonObject } from "../types.ts";

// error info

export interface DiagnosticErrorInfo {
	name?: string;
	message: string;
	stack?: string;
	code?: string | number;
}

// message diagnostic

export interface AssistantMessageDiagnostic {
	type: string;
	timestamp: number;
	error?: DiagnosticErrorInfo;
	details?: JsonObject;
}

// thrown value

export function formatThrownValue(value: unknown): string {
	if (value instanceof Error) return value.message || value.name;
	if (typeof value === "string") return value;

	return String(value);
}

// thrown message

export function thrownMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// diagnostic error

export function extractDiagnosticError(error: unknown): DiagnosticErrorInfo {
	if (!(error instanceof Error)) {
		return { name: "ThrownValue", message: formatThrownValue(error) };
	}

	const code = (error as Error & { code?: unknown }).code;
	const validCode = typeof code === "string" || typeof code === "number";

	return {
		name: error.name || undefined,
		message: error.message || error.name,
		stack: error.stack,
		code: validCode ? code : undefined,
	};
}

// message diagnostic

export function createAssistantMessageDiagnostic(
	type: string,
	error: unknown,
	details?: JsonObject,
): AssistantMessageDiagnostic {
	return {
		type,
		timestamp: Date.now(),
		error: extractDiagnosticError(error),
		details,
	};
}

// message diagnostic

export function appendAssistantMessageDiagnostic<
	T extends { diagnostics?: AssistantMessageDiagnostic[] },
>(message: T, diagnostic: AssistantMessageDiagnostic): void {
	message.diagnostics = [...(message.diagnostics ?? []), diagnostic];
}
