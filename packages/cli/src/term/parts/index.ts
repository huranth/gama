// TERM PARTS ------------------------------------------------------------------

export { ActionsBlockComponent } from "./actions.ts";

export {
	type ActivityKind,
	ActivityLineComponent,
	type ActivityRecord,
	activityKind,
} from "./activity.ts";

export { AssistantMessageComponent } from "./assistant-message.ts";

export { BashExecutionComponent } from "./bash-execution.ts";

export { BorderedLoader } from "./bordered-loader.ts";

export { BranchSummaryMessageComponent } from "./branch-summary-message.ts";

export { CenteredColumn } from "./centered-column.ts";

export { CompactionSummaryMessageComponent } from "./compaction-summary-message.ts";

export {
	ConnectProviderDialogComponent,
	type ConnectProviderInput,
} from "./connect-provider-dialog.ts";

export { CustomEditor, type CustomEditorOptions } from "./custom-editor.ts";

export { CustomMessageComponent } from "./custom-message.ts";

export { type RenderDiffOptions, renderDiff } from "./diff.ts";

// API -------------------------------------------------------------------------

export { DynamicBorder } from "./dynamic-border.ts";

export { ExtensionEditorComponent } from "./extension-editor.ts";

export { ExtensionInputComponent } from "./extension-input.ts";

export { ExtensionSelectorComponent } from "./extension-selector.ts";

export { FooterComponent } from "./footer.ts";

export {
	GAMA_ASCII_ROWS,
	GAMA_ASCII_WIDTH,
	GamaAsciiLogo,
} from "./gama-ascii-logo.ts";

export { keyHint, keyText, rawKeyHint } from "./keybinding-hints.ts";

export { ModelSelectorComponent } from "./model-selector.ts";

export {
	type ProviderChoice,
	ProviderSelectorComponent,
} from "./provider-selector.ts";

export {
	type ModelsCallbacks,
	type ModelsConfig,
	ScopedModelsSelectorComponent,
} from "./scoped-models-selector.ts";

export { SessionSelectorComponent } from "./session-selector.ts";

export {
	type SettingsCallbacks,
	type SettingsConfig,
	SettingsSelectorComponent,
} from "./settings-selector.ts";

export { ShowImagesSelectorComponent } from "./show-images-selector.ts";

export { SkillInvocationMessageComponent } from "./skill-invocation-message.ts";

export { ThemeSelectorComponent } from "./theme-selector.ts";

export { ThinkingSelectorComponent } from "./thinking-selector.ts";

export { UserMessageComponent } from "./user-message.ts";

export { UserMessageSelectorComponent } from "./user-message-selector.ts";

export {
	truncateToVisualLines,
	type VisualTruncateResult,
} from "./visual-truncate.ts";
