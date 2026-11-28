// SYSTEM ----------------------------------------------------------------------

import type { Context } from "@huranth/gama-bus";

// ERRORS ----------------------------------------------------------------------

export type Result<TValue, TError> =
	| { ok: true; value: TValue }
	| { ok: false; error: TError };

// file kind

export type FileKind = "file" | "directory" | "symlink";

// error code

export type FileErrorCode =
	| "aborted"
	| "not_found"
	| "permission_denied"
	| "not_directory"
	| "is_directory"
	| "invalid"
	| "not_supported"
	| "unknown";

// exec code

export type ExecutionErrorCode =
	| "aborted"
	| "timeout"
	| "shell_unavailable"
	| "spawn_error"
	| "callback_error"
	| "unknown";

// file info

export interface FileInfo {
	name: string;
	path: string;
	kind: FileKind;
	size: number;
	mtimeMs: number;
}

// text line

export interface TextLine {
	text: string;
	terminated: boolean;
}

// line reader

export interface TextLineReader {
	readLine(context: Context): Promise<Result<TextLine | undefined, FileError>>;
	close(context: Context): Promise<void>;
}

// CONTRACTS -------------------------------------------------------------------

export interface FileSystem {
	readonly id: string;
	cwd: string;
	absolutePath(
		path: string,
		context: Context,
	): Promise<Result<string, FileError>>;
	joinPath(
		parts: string[],
		context: Context,
	): Promise<Result<string, FileError>>;
	readTextFile(
		path: string,
		context: Context,
	): Promise<Result<string, FileError>>;
	openTextLineReader(
		path: string,
		context: Context,
	): Promise<Result<TextLineReader, FileError>>;
	readTextLines(
		path: string,
		options: { maxLines?: number } | undefined,
		context: Context,
	): Promise<Result<string[], FileError>>;
	readBinaryFile(
		path: string,
		context: Context,
	): Promise<Result<Uint8Array, FileError>>;
	readBinaryFileRange?(
		path: string,
		offset: number,
		length: number,
		context: Context,
	): Promise<Result<Uint8Array, FileError>>;
	writeFile(
		path: string,
		content: string | Uint8Array,
		context: Context,
	): Promise<Result<void, FileError>>;
	appendFile(
		path: string,
		content: string | Uint8Array,
		context: Context,
	): Promise<Result<void, FileError>>;
	truncateFile(
		path: string,
		size: number,
		context: Context,
	): Promise<Result<void, FileError>>;
	flushFile(path: string, context: Context): Promise<Result<void, FileError>>;
	renameFile(
		sourcePath: string,
		destinationPath: string,
		context: Context,
	): Promise<Result<void, FileError>>;
	fileInfo(
		path: string,
		context: Context,
	): Promise<Result<FileInfo, FileError>>;
	listDir(
		path: string,
		context: Context,
	): Promise<Result<FileInfo[], FileError>>;
	canonicalPath(
		path: string,
		context: Context,
	): Promise<Result<string, FileError>>;
	exists(path: string, context: Context): Promise<Result<boolean, FileError>>;
	createDir(
		path: string,
		options: { recursive?: boolean } | undefined,
		context: Context,
	): Promise<Result<void, FileError>>;
	remove(
		path: string,
		options: { recursive?: boolean; force?: boolean } | undefined,
		context: Context,
	): Promise<Result<void, FileError>>;
	createTempDir(
		prefix: string | undefined,
		context: Context,
	): Promise<Result<string, FileError>>;
	createTempFile(
		options: { prefix?: string; suffix?: string } | undefined,
		context: Context,
	): Promise<Result<string, FileError>>;
	cleanup(context: Context): Promise<void>;
}

// spill options

export interface ShellSpillOptions {
	afterBytes: number;
	afterLines: number;
}

// INDEX -----------------------------------------------------------------------

export interface ShellExecResult {
	exitCode: number;
	spillPath?: string;
}

// exec options

export interface ShellExecOptions {
	cwd?: string;
	env?: Record<string, string>;
	inheritEnv?: boolean;
	timeout?: number;
	onOutput?: (text: string, context: Context) => void;
	spill?: ShellSpillOptions;
}

// shell

export interface Shell {
	exec(
		command: string,
		options: ShellExecOptions | undefined,
		context: Context,
	): Promise<Result<ShellExecResult, ExecutionError>>;
	cleanup(context: Context): Promise<void>;
}

// execution env

export interface ExecutionEnv extends FileSystem, Shell {}

// ok

export function ok<TValue, TError>(value: TValue): Result<TValue, TError> {
	return { ok: true, value };
}

// err

export function err<TValue, TError>(error: TError): Result<TValue, TError> {
	return { ok: false, error };
}

// API -------------------------------------------------------------------------

export function getOrThrow<TValue, TError>(
	result: Result<TValue, TError>,
): TValue {
	if (!result.ok) throw result.error;
	return result.value;
}

// to error

export function toError(error: unknown): Error {
	if (error instanceof Error) return error;
	if (typeof error === "string") return new Error(error);
	try {
		return new Error(JSON.stringify(error));
	} catch {
		return new Error(String(error));
	}
}

// file error

export class FileError extends Error {
	public code: FileErrorCode;
	public path?: string;

	constructor(
		code: FileErrorCode,
		message: string,
		path?: string,
		cause?: Error,
	) {
		super(message, cause === undefined ? undefined : { cause });
		this.name = "FileError";
		this.code = code;
		this.path = path;
	}
}

// execution error

export class ExecutionError extends Error {
	public code: ExecutionErrorCode;
	public spillPath?: string;

	constructor(code: ExecutionErrorCode, message: string, cause?: Error) {
		super(message, cause === undefined ? undefined : { cause });
		this.name = "ExecutionError";
		this.code = code;
	}
}
