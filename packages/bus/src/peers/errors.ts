// ERRORS ----------------------------------------------------------------------

export const REMOTE_SERVICE_ERROR_CODES = [
	"service_not_allowed",
	"service_not_found",
	"service_mode_mismatch",
	"service_member_not_found",
	"service_member_mismatch",
	"service_instance_not_found",
	"service_stale_instance",
	"service_invalid_value",
] as const;

// error code

export type RemoteServiceErrorCode =
	(typeof REMOTE_SERVICE_ERROR_CODES)[number];

// to error

export function toError(error: unknown): Error {
	return error instanceof Error ? error : new Error(String(error));
}

// error async

export function reportErrorAsync(error: Error): void {
	queueMicrotask(() => {
		throw error;
	});
}

// report safely

export function reportSafely(
	reportError: (error: Error) => void,
	error: unknown,
): void {
	try {
		reportError(toError(error));
	} catch (reportErrorError) {
		reportErrorAsync(toError(reportErrorError));
	}
}

// collected errors

export function throwCollectedErrors(
	errors: readonly unknown[],
	message: string,
): void {
	if (errors.length === 1) throw errors[0];

	if (errors.length > 1) throw new AggregateError(errors, message);
}

// error code

export function isRemoteServiceErrorCode(
	value: unknown,
): value is RemoteServiceErrorCode {
	return (
		typeof value === "string" &&
		REMOTE_SERVICE_ERROR_CODES.includes(value as RemoteServiceErrorCode)
	);
}

// assert remotable

export function assertRemotable(service: {
	readonly id: string;
	readonly local: boolean;
}): void {
	if (!service.local) return;
	throw new RemoteServiceError(
		"service_not_allowed",
		`Service ${service.id} is process-local`,
	);
}

// service error

export class RemoteServiceError extends Error {
	readonly code: RemoteServiceErrorCode;

	constructor(code: RemoteServiceErrorCode, message: string) {
		super(message);
		this.name = "RemoteServiceError";
		this.code = code;
	}
}
