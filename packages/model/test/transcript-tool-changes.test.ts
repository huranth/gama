// TRANSCRIPT TOOL -------------------------------------------------------------

import { Type } from "typebox";
import { describe, expect, test } from "vitest";
import { streamSimple } from "../src/compat.ts";
import type {
	Api,
	Context,
	Model,
	SimpleStreamOptions,
	Tool,
} from "../src/types.ts";

// payload captured

class PayloadCaptured extends Error {}

// tool

function tool(name: string): Tool {
	return { name, description: `${name} tool`, parameters: Type.Object({}) };
}

// capture payload

async function capturePayload<T>(
	model: Model<Api>,
	context: Context,
	options?: SimpleStreamOptions,
): Promise<T> {
	let captured: T | undefined;
	const stream = streamSimple(model, context, {
		apiKey: "test-key",
		...options,
		onPayload: (payload) => {
			captured = payload as T;
			throw new PayloadCaptured();
		},
	});
	await stream.result();
	if (!captured) throw new Error("Expected payload capture");
	return captured;
}

// CONSTANTS -------------------------------------------------------------------

const modelBase = {
	baseUrl: "http://127.0.0.1:9",
	reasoning: true,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100000,
	maxTokens: 1000,
};

const baseTool = tool("base_tool");
const lateTool = tool("late_tool");
const context: Context = {
	messages: [
		{
			role: "system",
			content: "base prompt",
			sections: {
				rules: "<rules>\nold rules\n</rules>",
				docs: "<docs>\nread docs\n</docs>",
			},
			toolsAdded: [baseTool],
			timestamp: 0,
		},
		{ role: "user", content: "before", timestamp: 1 },
		{
			role: "system",
			content: "updated guidance",
			sections: { rules: "<rules>\nnew rules\n</rules>", docs: null },
			toolsRemoved: [{ name: "base_tool" }],
			toolsAdded: [lateTool],
			timestamp: 2,
		},
	],
};
const additionContext: Context = {
	messages: [
		{
			role: "system",
			content: "base prompt",
			toolsAdded: [baseTool],
			timestamp: 0,
		},
		{ role: "user", content: "before", timestamp: 1 },
		{
			role: "system",
			content: "updated guidance",
			toolsAdded: [lateTool],
			timestamp: 2,
		},
	],
};

const anthropicNativeModel: Model<"anthropic-messages"> = {
	...modelBase,
	id: "claude-opus-5",
	name: "Claude Opus 5",
	api: "anthropic-messages",
	provider: "anthropic",
	compat: {
		supportsMidConvoSystemMessages: true,
		supportsMidConvoToolChanges: true,
	},
};

// TYPES -----------------------------------------------------------------------

interface AnthropicToolDefinition {
	name: string;
	description?: string;
	defer_loading?: boolean;
	cache_control?: unknown;
}

// anthropic payload

interface AnthropicPayload {
	betas?: string[];
	system?: Array<{ text: string }>;
	tools?: AnthropicToolDefinition[];
	messages: Array<{
		role: string;
		content: Array<{
			type: string;
			text?: string;
			cache_control?: unknown;
			tool?: {
				type: string;
				name?: string;
				definition?: AnthropicToolDefinition;
			};
		}>;
	}>;
}

describe("transcript system messages", () => {
	test(
		"sends Anthropic updates and tool " + "changes in native system messages",
		async () => {
			const payload = await capturePayload<AnthropicPayload>(
				anthropicNativeModel,
				context,
			);

			expect(payload.betas).toContain("inline-tools-2026-09-15");
			expect(payload.betas).not.toContain(
				"mid-conversation-tool-changes-2026-07-01",
			);
			expect(payload.system?.map((block) => block.text)).toEqual([
				"base prompt\n\n<rules>\nold rules\n</rules>\n\n<docs>\nread " +
					"docs\n</docs>",
			]);
			expect(payload.tools).toMatchObject([
				{ name: "base_tool", cache_control: { type: "ephemeral" } },
				{ name: "__pi_deferred_placeholder__", defer_loading: true },
			]);
			expect(payload.tools).toHaveLength(2);
			expect(payload.tools?.[0]?.defer_loading).toBeUndefined();
			expect(payload.tools?.[1]?.cache_control).toBeUndefined();
			const update = payload.messages.at(-1);
			expect(update).toMatchObject({
				role: "system",
				content: [
					{ type: "text" },
					{
						type: "tool_removal",
						tool: { type: "tool_reference", name: "base_tool" },
					},
					{
						type: "tool_addition",
						tool: {
							type: "tool_definition",
							definition: {
								name: "late_tool",
								description: "late_tool tool",
							},
						},
						cache_control: { type: "ephemeral" },
					},
				],
			});
			const definition = update?.content[2]?.tool?.definition;
			expect(definition?.cache_control).toBeUndefined();
			expect(definition?.defer_loading).toBeUndefined();
			expect(update?.content[0]?.text).toContain("updated guidance");
			expect(update?.content[0]?.text).toContain(
				"<rules>\nnew rules\n</rules>",
			);
			expect(update?.content[0]?.text).toContain(
				'Removed system prompt section "docs"',
			);

			const initial = await capturePayload<AnthropicPayload>(
				anthropicNativeModel,
				{
					messages: context.messages.slice(0, 2),
				},
			);
			expect(initial.tools?.map((tool) => tool.name)).toEqual([
				"base_tool",
				"__pi_deferred_placeholder__",
			]);
		},
	);

	test(
		"redefines an Anthropic tool " + "by value under the same name",
		async () => {
			const redefinedTool = { ...baseTool, description: "changed" };
			const payload = await capturePayload<AnthropicPayload>(
				anthropicNativeModel,
				{
					messages: [
						{
							role: "system",
							content: "base prompt",
							toolsAdded: [baseTool],
							timestamp: 0,
						},
						{ role: "user", content: "before", timestamp: 1 },
						{
							role: "system",
							content: "",
							toolsRemoved: [{ name: "base_tool" }],
							toolsAdded: [redefinedTool],
							timestamp: 2,
						},
					],
				},
			);

			expect(payload.betas).toContain("inline-tools-2026-09-15");
			expect(payload.tools).toMatchObject([
				{ name: "base_tool", description: "base_tool tool" },
				{ name: "__pi_deferred_placeholder__" },
			]);
			expect(payload.messages.at(-1)).toMatchObject({
				role: "system",
				content: [
					{
						type: "tool_addition",
						tool: {
							type: "tool_definition",
							definition: { name: "base_tool", description: "changed" },
						},
					},
				],
			});
			expect(payload.messages.at(-1)?.content).toHaveLength(1);
		},
	);

	test(
		"sends the current Anthropic tool " + "list without an initial tool",
		async () => {
			const payload = await capturePayload<AnthropicPayload>(
				anthropicNativeModel,
				{
					messages: [
						{ role: "system", content: "base prompt", timestamp: 0 },
						{ role: "user", content: "before", timestamp: 1 },
						{
							role: "system",
							content: "updated guidance",
							toolsAdded: [lateTool],
							timestamp: 2,
						},
					],
				},
			);
			expect(payload.betas ?? []).not.toContain("inline-tools-2026-09-15");
			expect(payload.tools).toMatchObject([
				{ name: "late_tool", cache_control: { type: "ephemeral" } },
			]);
			expect(payload.tools?.[0]?.defer_loading).toBeUndefined();
			expect(
				payload.messages.at(-1)?.content.map((block) => block.type),
			).toEqual(["text"]);
		},
	);

	test(
		"folds Anthropic updates into the system prompt without native " +
			"support",
		async () => {
			const model: Model<"anthropic-messages"> = {
				...modelBase,
				id: "claude-sonnet-4-5",
				name: "Claude Sonnet 4.5",
				api: "anthropic-messages",
				provider: "anthropic",
			};
			const payload = await capturePayload<{
				betas?: string[];
				system?: Array<{ text: string }>;
				tools?: Array<{ name: string }>;
				messages: Array<{ role: string }>;
			}>(model, context);

			expect(payload.betas ?? []).not.toContain("inline-tools-2026-09-15");
			expect(payload.system?.map((block) => block.text)).toEqual([
				"base prompt\n\nupdated guidance\n\n<rules>\nnew rules\n</rules>",
			]);
			expect(payload.tools?.map((value) => value.name)).toEqual([
				"late_tool",
			]);
			expect(payload.messages.map((message) => message.role)).toEqual([
				"user",
			]);
		},
	);

	test(
		"requires both Anthropic capabilities " + "for native tool changes",
		async () => {
			const model: Model<"anthropic-messages"> = {
				...modelBase,
				id: "claude-opus-5",
				name: "Claude Opus 5",
				api: "anthropic-messages",
				provider: "anthropic",
				compat: { supportsMidConvoToolChanges: true },
			};
			const payload = await capturePayload<{
				betas?: string[];
				tools?: Array<{ name: string }>;
				messages: Array<{ role: string }>;
			}>(model, context);

			expect(payload.betas ?? []).not.toContain("inline-tools-2026-09-15");
			expect(payload.tools?.map((value) => value.name)).toEqual([
				"late_tool",
			]);
			expect(payload.messages.map((message) => message.role)).toEqual([
				"user",
			]);
		},
	);

	test("anchors OpenAI additions at their developer message", async () => {
		const model: Model<"openai-responses"> = {
			...modelBase,
			id: "gpt-5.4",
			name: "GPT-5.4",
			api: "openai-responses",
			provider: "openai",
			compat: {
				supportsMidConvoSystemMessages: true,
				supportsAdditionalTools: true,
			},
		};
		const payload = await capturePayload<{
			tools?: Array<{ name: string }>;
			input: Array<{
				type?: string;
				role?: string;
				content?: string;
				tools?: Array<{ name: string }>;
			}>;
		}>(model, additionContext);

		expect(payload.tools?.map((value) => value.name)).toEqual(["base_tool"]);
		expect(
			payload.input
				.find((item) => item.type === "additional_tools")
				?.tools?.map((value) => value.name),
		).toEqual(["late_tool"]);
		expect(
			payload.input
				.filter(
					(item) => item.role === "developer" && item.type === undefined,
				)
				.map((item) => item.content),
		).toEqual(["base prompt", "updated guidance"]);
	});

	test(
		"maps system-message additions " + "into synthetic tool search",
		async () => {
			const model: Model<"openai-responses"> = {
				...modelBase,
				id: "gpt-5.4",
				name: "GPT-5.4",
				api: "openai-responses",
				provider: "openai",
				compat: {
					supportsMidConvoSystemMessages: true,
					supportsToolSearch: true,
				},
			};
			const payload = await capturePayload<{
				tools?: Array<{ name: string }>;
				input: Array<{ type?: string; tools?: Array<{ name: string }> }>;
			}>(model, additionContext);

			expect(payload.tools?.map((value) => value.name)).toEqual([
				"base_tool",
			]);
			expect(payload.input.map((item) => item.type)).toContain(
				"tool_search_call",
			);
			expect(
				payload.input
					.find((item) => item.type === "tool_search_output")
					?.tools?.map((value) => value.name),
			).toEqual(["late_tool"]);
		},
	);

	test("folds OpenAI updates into the leading developer message", async () => {
		const model: Model<"openai-responses"> = {
			...modelBase,
			id: "gpt-4.1",
			name: "GPT-4.1",
			api: "openai-responses",
			provider: "openai",
			compat: { supportsAdditionalTools: true },
		};
		const payload = await capturePayload<{
			tools?: Array<{ name: string }>;
			input: Array<{ type?: string; role?: string; content?: string }>;
		}>(model, context);

		expect(payload.tools?.map((value) => value.name)).toEqual(["late_tool"]);
		expect(payload.input.map((item) => item.type ?? item.role)).toEqual([
			"developer",
			"user",
		]);
		expect(payload.input[0]?.content).toBe(
			"base prompt\n\nupdated guidance\n\n<rules>\nnew rules\n</rules>",
		);
	});

	test(
		"falls back to the complete current tool state when removals are " +
			"unsupported",
		async () => {
			const model: Model<"openai-responses"> = {
				...modelBase,
				id: "gpt-5.4",
				name: "GPT-5.4",
				api: "openai-responses",
				provider: "openai",
				compat: {
					supportsMidConvoSystemMessages: true,
					supportsAdditionalTools: true,
				},
			};
			const payload = await capturePayload<{
				tools?: Array<{ name: string }>;
				input: Array<{ type?: string; role?: string }>;
			}>(model, context);

			expect(payload.tools?.map((value) => value.name)).toEqual([
				"late_tool",
			]);
			expect(
				payload.input.some((item) => item.type === "additional_tools"),
			).toBe(false);
			expect(
				payload.input.filter((item) => item.role === "developer"),
			).toHaveLength(2);
		},
	);

	test("anchors Kimi additions in tool-bearing system messages", async () => {
		const model: Model<"openai-completions"> = {
			...modelBase,
			id: "kimi-k3",
			name: "Kimi K3",
			api: "openai-completions",
			provider: "moonshotai",
			compat: {
				supportsMidConvoSystemMessages: true,
				supportsMidConvoToolAdditions: true,
			},
		};
		const payload = await capturePayload<{
			tools?: Array<{ function?: { name: string } }>;
			messages: Array<{
				role: string;
				content?: string;
				tools?: Array<{ function?: { name: string } }>;
			}>;
		}>(model, additionContext);

		expect(payload.tools?.map((value) => value.function?.name)).toEqual([
			"base_tool",
		]);
		expect(
			payload.messages
				.find((message) => message.tools)
				?.tools?.map((value) => value.function?.name),
		).toEqual(["late_tool"]);
		expect(
			payload.messages
				.filter((message) => message.role === "system")
				.map((message) => message.content),
		).toEqual(["base prompt", undefined, "updated guidance"]);
	});

	test(
		"keeps Kimi K2 system text inline " + "without dynamic tool messages",
		async () => {
			const model: Model<"openai-completions"> = {
				...modelBase,
				id: "kimi-k2.7-code",
				name: "Kimi K2.7 Code",
				api: "openai-completions",
				provider: "moonshotai",
				compat: { supportsMidConvoSystemMessages: true },
			};
			const payload = await capturePayload<{
				tools?: Array<{ function?: { name: string } }>;
				messages: Array<{
					role: string;
					content?: string;
					tools?: Array<{ function?: { name: string } }>;
				}>;
			}>(model, additionContext);

			expect(payload.tools?.map((value) => value.function?.name)).toEqual([
				"base_tool",
				"late_tool",
			]);
			expect(
				payload.messages.some((message) => message.tools !== undefined),
			).toBe(false);
			expect(
				payload.messages
					.filter((message) => message.role === "system")
					.map((message) => message.content),
			).toEqual(["base prompt", "updated guidance"]);
		},
	);

	test(
		"folds OpenAI-compatible updates into the system prompt without " +
			"native support",
		async () => {
			const model: Model<"openai-completions"> = {
				...modelBase,
				id: "custom-model",
				name: "Custom model",
				api: "openai-completions",
				provider: "custom-provider",
				reasoning: false,
			};
			const payload = await capturePayload<{
				tools?: Array<{ function?: { name: string } }>;
				messages: Array<{ role: string; content?: string }>;
			}>(model, context);

			expect(payload.tools?.map((value) => value.function?.name)).toEqual([
				"late_tool",
			]);
			expect(payload.messages.map((message) => message.role)).toEqual([
				"system",
				"user",
			]);
			expect(payload.messages[0]?.content).toBe(
				"base prompt\n\nupdated guidance\n\n<rules>\nnew rules\n</rules>",
			);
		},
	);

	test(
		"restores the provider-bound prefix after middle tool and section " +
			"round trips",
		async () => {
			const model: Model<"openai-completions"> = {
				...modelBase,
				id: "deepseek-v4.1-flash:free",
				name: "DeepSeek Flash",
				api: "openai-completions",
				provider: "tokenharbor",
				reasoning: false,
			};
			const initial = [
				{
					role: "system" as const,
					content: "base prompt",
					sections: {
						rules: "<rules>stable</rules>",
						project: "<project>stable</project>",
						docs: "<docs>stable</docs>",
					},
					toolsAdded: [tool("first"), tool("middle"), tool("last")],
					timestamp: 0,
				},
				{ role: "user" as const, content: "first request", timestamp: 1 },
			];
			const updates = [
				{
					role: "system" as const,
					content: "",
					sections: { project: null },
					toolsRemoved: [{ name: "middle" }],
					timestamp: 2,
				},
				{ role: "user" as const, content: "without middle", timestamp: 3 },
				{
					role: "system" as const,
					content: "",
					sections: { project: "<project>stable</project>" },
					toolsAdded: [tool("middle")],
					timestamp: 4,
				},
				{ role: "user" as const, content: "restored", timestamp: 5 },
			];
			const first = await capturePayload<{
				tools?: unknown[];
				messages: Array<{ role: string; content?: unknown }>;
			}>(model, { messages: initial });
			const restored = await capturePayload<{
				tools?: unknown[];
				messages: Array<{ role: string; content?: unknown }>;
			}>(model, {
				messages: JSON.parse(JSON.stringify([...initial, ...updates])),
			});

			expect(restored.tools).toEqual(first.tools);
			expect(restored.messages[0]).toEqual(first.messages[0]);
		},
	);

	test.each([
		"openai-completions",
		"openai-responses",
		"azure-openai-responses",
	] as const)(
		"keeps the OpenAI cache routing key across a %s session fork",
		async (api) => {
			const model: Model<typeof api> = {
				...modelBase,
				id: "gpt-5.4",
				name: "GPT 5.4",
				api,
				provider: api === "azure-openai-responses" ? api : "openai",
				baseUrl:
					api === "openai-completions"
						? "https://api.openai.com/v1"
						: modelBase.baseUrl,
			};
			const request = {
				messages: [
					{ role: "user" as const, content: "hello", timestamp: 0 },
				],
			};
			const payload = await capturePayload<{ prompt_cache_key?: string }>(
				model,
				request,
				{
					sessionId: "fork-id",
					promptCacheKey: "parent-id",
				},
			);
			expect(payload.prompt_cache_key).toBe("parent-id");

			const normal = await capturePayload<{ prompt_cache_key?: string }>(
				model,
				request,
				{
					sessionId: "fork-id",
				},
			);
			expect(normal.prompt_cache_key).toBe("fork-id");
			if (api !== "azure-openai-responses") {
				const disabled = await capturePayload<{
					prompt_cache_key?: string;
				}>(model, request, {
					sessionId: "fork-id",
					promptCacheKey: "parent-id",
					cacheRetention: "none",
				});
				expect(disabled.prompt_cache_key).toBeUndefined();
			}
		},
	);

	test(
		"does not send OpenAI cache keys " + "to a DeepSeek-compatible gateway",
		async () => {
			const model: Model<"openai-completions"> = {
				...modelBase,
				id: "deepseek-v4.1-flash:free",
				name: "DeepSeek Flash",
				api: "openai-completions",
				provider: "tokenharbor",
				baseUrl: "https://tokenharbor.invalid/v1",
			};
			const payload = await capturePayload<{ prompt_cache_key?: string }>(
				model,
				{ messages: [{ role: "user", content: "hello", timestamp: 0 }] },
				{ sessionId: "fork-id", promptCacheKey: "parent-id" },
			);
			expect(payload.prompt_cache_key).toBeUndefined();
		},
	);

	test(
		"sends OpenAI cache keys to a gateway that opts in via " +
			"sendPromptCacheKey",
		async () => {
			const model: Model<"openai-completions"> = {
				...modelBase,
				id: "deepseek-v4.1-flash:free",
				name: "DeepSeek Flash",
				api: "openai-completions",
				provider: "tokenharbor",
				baseUrl: "https://tokenharbor.invalid/v1",
				compat: { sendPromptCacheKey: true },
			};
			const payload = await capturePayload<{ prompt_cache_key?: string }>(
				model,
				{ messages: [{ role: "user", content: "hello", timestamp: 0 }] },
				{ sessionId: "fork-id", promptCacheKey: "parent-id" },
			);
			expect(payload.prompt_cache_key).toBe("parent-id");

			const disabled = await capturePayload<{ prompt_cache_key?: string }>(
				model,
				{ messages: [{ role: "user", content: "hello", timestamp: 0 }] },
				{
					sessionId: "fork-id",
					promptCacheKey: "parent-id",
					cacheRetention: "none",
				},
			);
			expect(disabled.prompt_cache_key).toBeUndefined();
		},
	);
});
