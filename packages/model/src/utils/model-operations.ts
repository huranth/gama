// MODEL OPERATIONS ------------------------------------------------------------

import type {
	AnyModel,
	Api,
	AssistantImages,
	ClassifierApi,
	ClassifierModel,
	ClassifierResult,
	ImageApi,
	ImageModel,
	Model,
	ModelType,
	ModelTypeMap,
} from "../types.ts";
import { thrownMessage } from "./diagnostics.ts";
import { ModelsError } from "./models-error.ts";

// KIND ------------------------------------------------------------------------

export function getModelType(model: AnyModel): ModelType {
	return model.type ?? "chat";
}

// model type

export function isModelType<TType extends ModelType>(
	model: AnyModel,
	type: TType,
): model is ModelTypeMap[TType] {
	return getModelType(model) === type;
}

// assert type

function assertModelType<TType extends ModelType>(
	model: AnyModel,
	type: TType,
	label: string,
): asserts model is ModelTypeMap[TType] {
	if (isModelType(model, type)) return;

	const message = `Model ${model.provider}/${model.id} is not ${label} model`;
	throw new ModelsError("provider", message);
}

// chat model

export function assertChatModel(model: AnyModel): asserts model is Model<Api> {
	assertModelType(model, "chat", "a chat");
}

// image model

export function assertImageModel(
	model: AnyModel,
): asserts model is ImageModel<ImageApi> {
	assertModelType(model, "image", "an image");
}

// classifier model

export function assertClassifierModel(
	model: AnyModel,
): asserts model is ClassifierModel<ClassifierApi> {
	assertModelType(model, "classifier", "a classifier");
}

// error result

export function imageErrorResult(
	model: ImageModel<ImageApi>,
	error: unknown,
	aborted = false,
): AssistantImages {
	return {
		api: model.api,
		provider: model.provider,
		model: model.id,
		output: [],
		stopReason: aborted ? "aborted" : "error",
		errorMessage: thrownMessage(error),
		timestamp: Date.now(),
	};
}

// error result

export function classifierErrorResult(
	model: ClassifierModel<ClassifierApi>,
	error: unknown,
	aborted = false,
): ClassifierResult {
	return {
		api: model.api,
		provider: model.provider,
		model: model.id,
		answers: {},
		stopReason: aborted ? "aborted" : "error",
		errorMessage: thrownMessage(error),
		timestamp: Date.now(),
	};
}
