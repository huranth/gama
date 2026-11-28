// RUNTIME SETUP ---------------------------------------------------------------

import { bedrockProviderModule } from "@huranth/gama-ai/bedrock-provider";
import { setBedrockProviderModule } from "@huranth/gama-ai/compat";
import quickjsWasmPath from "quickjs-wasi/quickjs.wasm";
import { APP_NAME, setEmbeddedQuickJSWasmPath } from "../config.ts";
import { muteProcessWarnings } from "../utils/warnings.ts";

process.title = APP_NAME;
muteProcessWarnings();

setBedrockProviderModule(bedrockProviderModule);
setEmbeddedQuickJSWasmPath(quickjsWasmPath);
