import { createActionRendererRegistry } from "./action-renderers";
import { jsonRenderActionRenderer } from "./JsonRenderActionRenderer";

/** Installed interactive renderers for the OMA Console host. */
export const consoleActionRendererRegistry = createActionRendererRegistry([
  jsonRenderActionRenderer,
]);
