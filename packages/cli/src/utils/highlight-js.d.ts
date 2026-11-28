// HIGHLIGHT JS ----------------------------------------------------------------

interface HighlightJsResult {
	value: string;
}

// js options

interface HighlightJsOptions {
	language: string;
	ignoreIllegals?: boolean;
}

// language definition

interface HighlightJsLanguageDefinition {
	readonly name?: string;
}

// language factory

type HighlightJsLanguageFactory = (
	hljs: HighlightJsApi,
) => HighlightJsLanguageDefinition;

// js api

interface HighlightJsApi {
	highlight(code: string, options: HighlightJsOptions): HighlightJsResult;
	highlightAuto(code: string, languageSubset?: string[]): HighlightJsResult;
	getLanguage(name: string): HighlightJsLanguageDefinition | undefined;
	registerLanguage(name: string, language: HighlightJsLanguageFactory): void;
}

declare module "highlight.js/lib/core.js" {
	const hljs: HighlightJsApi;
	export default hljs;
}

declare module "highlight.js/lib/index.js" {
	const hljs: HighlightJsApi;
	export default hljs;
}

declare module "highlight.js/lib/languages/*.js" {
	const language: HighlightJsLanguageFactory;
	export default language;
}
