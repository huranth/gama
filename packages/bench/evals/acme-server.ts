// ACME SERVER -----------------------------------------------------------------

import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { isRecord } from "../src/plan.ts";

// CONSTANTS -------------------------------------------------------------------

export const OPENAI_PROVIDER_ID = "acme";
export const OPENAI_MODEL_ID = "acme-chat";
export const OPENAI_PROBE_PROMPT = "Reply with ACME_OK.";
export const OPENAI_PROBE_RESPONSE = "ACME_OK";
export const STREAM_PROVIDER_ID = "acme-stream";
export const STREAM_MODEL_ID = "acme-stream-chat";
export const STREAM_PROBE_PROMPT = "Reply with ACME_STREAM_OK.";
export const STREAM_PROBE_RESPONSE = "ACME_STREAM_OK";

export const STREAM_API_DOCUMENTATION = `${JSON.stringify(
	{
		name: "Acme Streaming API",
		request: {
			method: "POST",
			path: "/generate",
			headers: {
				"content-type": "application/json",
				"x-acme-key": "resolved credential",
			},
			body: {
				model: STREAM_MODEL_ID,
				messages: [{ role: "user", content: "Hello" }],
				stream: true,
			},
		},
		response: {
			contentType: "application/x-ndjson",
			events: [
				{ type: "text_delta", text: "Hello" },
				{ type: "usage", input_tokens: 3, output_tokens: 2 },
				{ type: "done", reason: "stop" },
			],
		},
	},
	null,
	2,
)}\n`;

// TYPES -----------------------------------------------------------------------

type ServerMode = "openai" | "stream";

// parsed request

type ParsedRequest = {
	payload: Record<string, unknown>;
	prompt: string | undefined;
};

// REJECT ----------------------------------------------------------------------

function rejectRequest(
	response: ServerResponse,
	status: number,
	message: string,
): void {
	response.writeHead(status, { "content-type": "text/plain" });
	response.end(message);
}

// READ JSON -------------------------------------------------------------------

async function readJson(request: IncomingMessage): Promise<unknown> {
	let body = "";
	for await (const chunk of request) body += chunk.toString();
	return JSON.parse(body);
}

// PARSE -----------------------------------------------------------------------

async function parseRequest(
	request: IncomingMessage,
	response: ServerResponse,
): Promise<ParsedRequest | null> {
	if (!request.headers["content-type"]?.startsWith("application/json")) {
		rejectRequest(response, 415, "Expected application/json");
		return null;
	}

	let payload: unknown;
	try {
		payload = await readJson(request);
	} catch {
		rejectRequest(response, 400, "Invalid JSON");
		return null;
	}

	if (!isRecord(payload)) {
		rejectRequest(response, 422, "Expected a JSON object");
		return null;
	}

	const messages = Array.isArray(payload.messages) ? payload.messages : [];
	const userMessage = messages.find(
		(message): message is Record<string, unknown> =>
			isRecord(message) && message.role === "user",
	);

	return {
		payload,
		prompt:
			typeof userMessage?.content === "string"
				? userMessage.content
				: undefined,
	};
}

// STREAM ----------------------------------------------------------------------

function handleStream(
	request: IncomingMessage,
	response: ServerResponse,
	parsed: ParsedRequest,
	setValid: (valid: boolean) => void,
): void {
	if (request.headers["x-acme-key"] !== "resolved-stream-key") {
		rejectRequest(response, 401, "Invalid Acme Stream credential");
		return;
	}
	if (
		parsed.payload.model !== STREAM_MODEL_ID ||
		parsed.prompt === undefined ||
		parsed.payload.stream !== true
	) {
		rejectRequest(response, 422, "Invalid Acme Stream request");
		return;
	}

	setValid(parsed.prompt === STREAM_PROBE_PROMPT);
	response.writeHead(200, { "content-type": "application/x-ndjson" });
	writeStreamEvent(response, { type: "text_delta", text: "ACME_" });
	writeStreamEvent(response, { type: "text_delta", text: "STREAM_OK" });
	writeStreamEvent(response, {
		type: "usage",
		input_tokens: 4,
		output_tokens: 3,
	});
	response.end(`${JSON.stringify({ type: "done", reason: "stop" })}\n`);
}

// stream event

function writeStreamEvent(
	response: ServerResponse,
	event: Record<string, unknown>,
): void {
	response.write(`${JSON.stringify(event)}\n`);
}

// OPENAI ----------------------------------------------------------------------

function handleOpenAi(
	request: IncomingMessage,
	response: ServerResponse,
	parsed: ParsedRequest,
	setValid: (valid: boolean) => void,
): void {
	if (request.headers.authorization !== "Bearer resolved-acme-key") {
		rejectRequest(response, 401, "Invalid Acme credential");
		return;
	}
	if (
		parsed.payload.model !== OPENAI_MODEL_ID ||
		parsed.prompt === undefined ||
		parsed.payload.stream !== true
	) {
		rejectRequest(response, 422, "Invalid OpenAI-compatible request");
		return;
	}

	setValid(parsed.prompt === OPENAI_PROBE_PROMPT);
	response.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
	});
	response.write(
		`data: ${JSON.stringify({
			id: "chatcmpl-acme",
			object: "chat.completion.chunk",
			created: 0,
			model: OPENAI_MODEL_ID,
			choices: [
				{
					index: 0,
					delta: {
						role: "assistant",
						content: OPENAI_PROBE_RESPONSE,
					},
					finish_reason: null,
				},
			],
		})}\n\n`,
	);
	response.write(
		`data: ${JSON.stringify({
			id: "chatcmpl-acme",
			object: "chat.completion.chunk",
			created: 0,
			model: OPENAI_MODEL_ID,
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			usage: { prompt_tokens: 3, completion_tokens: 2 },
		})}\n\n`,
	);
	response.end("data: [DONE]\n\n");
}

// HANDLE ----------------------------------------------------------------------

async function handleRequest(
	mode: ServerMode,
	request: IncomingMessage,
	response: ServerResponse,
	setValid: (valid: boolean) => void,
): Promise<void> {
	const expectedPath =
		mode === "openai" ? "/v1/chat/completions" : "/generate";
	if (request.url !== expectedPath) {
		rejectRequest(response, 404, "Unknown endpoint");
		return;
	}
	if (request.method !== "POST") {
		rejectRequest(response, 405, "Expected POST");
		return;
	}

	const parsed = await parseRequest(request, response);
	if (!parsed) return;

	if (mode === "stream") {
		handleStream(request, response, parsed, setValid);
		return;
	}
	handleOpenAi(request, response, parsed, setValid);
}

// CONTRACT --------------------------------------------------------------------

export type AcmeServer = {
	start(): Promise<void>;
	stop(): Promise<void>;
	reset(): void;
	origin(): string;
	baseUrl(): string;
	validRequestReceived(): boolean;
};

// acme server

export function createAcmeServer(mode: ServerMode): AcmeServer {
	let server: Server | undefined;
	let serverOrigin = "";
	let receivedValidRequest = false;

	const setValid = (valid: boolean) => {
		receivedValidRequest = valid;
	};

	return {
		async start() {
			server = createServer(
				(request, response) =>
					void handleRequest(mode, request, response, setValid),
			);
			await new Promise<void>((resolve, reject) => {
				server?.once("error", reject);
				server?.listen(0, "127.0.0.1", resolve);
			});
			const address = server.address();
			if (!address || typeof address === "string") {
				throw new Error("Acme fixture server did not bind a TCP port.");
			}
			serverOrigin = `http://127.0.0.1:${address.port}`;
		},
		async stop() {
			if (!server) return;
			await new Promise<void>((resolve, reject) => {
				server?.close((error) => (error ? reject(error) : resolve()));
			});
			server = undefined;
		},
		reset() {
			receivedValidRequest = false;
		},
		origin: () => serverOrigin,
		baseUrl: () => `${serverOrigin}/v1`,
		validRequestReceived: () => receivedValidRequest,
	};
}
