// MODEL OPERATIONS ------------------------------------------------------------

import { describe, expect, it } from "vitest";
import type {
	AnyModel,
	ClassifierApi,
	ClassifierModel,
	ImageApi,
	ImageModel,
} from "../src/types.ts";
import {
	assertChatModel,
	assertClassifierModel,
	assertImageModel,
	classifierErrorResult,
	getModelType,
	imageErrorResult,
	isModelType,
} from "../src/utils/model-operations.ts";
import { ModelsError } from "../src/utils/models-error.ts";

// chat

function chat(type?: "chat"): AnyModel {
	return {
		id: "chat",
		provider: "p",
		api: "openai-completions",
		...(type ? { type } : {}),
	} as AnyModel;
}

// image

function image(): ImageModel<ImageApi> {
	return {
		id: "image",
		provider: "p",
		api: "openai-images",
		type: "image",
	} as ImageModel<ImageApi>;
}

// classifier

function classifier(): ClassifierModel<ClassifierApi> {
	return {
		id: "classifier",
		provider: "p",
		api: "llama-cpp-classify",
		type: "classifier",
	} as ClassifierModel<ClassifierApi>;
}

describe("model operations", () => {
	it("defaults missing model types to chat", () => {
		expect(getModelType(chat())).toBe("chat");
		expect(getModelType(chat("chat"))).toBe("chat");
		expect(getModelType(image())).toBe("image");
	});

	it("narrows by model type", () => {
		expect(isModelType(chat(), "chat")).toBe(true);
		expect(isModelType(chat(), "image")).toBe(false);
		expect(isModelType(image(), "image")).toBe(true);
		expect(isModelType(classifier(), "classifier")).toBe(true);
	});

	it("accepts matching assertions and rejects mismatches", () => {
		expect(() => assertChatModel(chat())).not.toThrow();
		expect(() => assertImageModel(image())).not.toThrow();
		expect(() => assertClassifierModel(classifier())).not.toThrow();

		expect(() => assertChatModel(image())).toThrow(
			"Model p/image is not a chat model",
		);
		expect(() => assertImageModel(chat())).toThrow(
			"Model p/chat is not an image model",
		);
		expect(() => assertClassifierModel(chat())).toThrow(
			"Model p/chat is not a classifier model",
		);
	});

	it("marks mismatches as provider errors", () => {
		try {
			assertChatModel(image());
		} catch (error) {
			expect(error).toBeInstanceOf(ModelsError);
			expect((error as ModelsError).code).toBe("provider");
		}
	});

	it("builds image error results for failures and aborts", () => {
		const failed = imageErrorResult(image(), new Error("render failed"));
		expect(failed).toMatchObject({
			api: "openai-images",
			provider: "p",
			model: "image",
			output: [],
			stopReason: "error",
			errorMessage: "render failed",
		});
		expect(typeof failed.timestamp).toBe("number");

		const aborted = imageErrorResult(image(), "stopped", true);
		expect(aborted.stopReason).toBe("aborted");
		expect(aborted.errorMessage).toBe("stopped");
	});

	it("builds classifier error results for failures and aborts", () => {
		const failed = classifierErrorResult(
			classifier(),
			new Error("classify failed"),
		);
		expect(failed).toMatchObject({
			api: "llama-cpp-classify",
			provider: "p",
			model: "classifier",
			answers: {},
			stopReason: "error",
			errorMessage: "classify failed",
		});
		expect(typeof failed.timestamp).toBe("number");

		const aborted = classifierErrorResult(classifier(), "stopped", true);
		expect(aborted.stopReason).toBe("aborted");
		expect(aborted.errorMessage).toBe("stopped");
	});
});
