import {
  VEGA_LITE_PRESENTATION_CAPABILITY,
  isVegaLitePresentationBlock,
} from "@open-managed-agents/presentation-adapter-vega-lite";
import { VegaLitePresentationBlock } from "@open-managed-agents/presentation-adapter-vega-lite-react";
import { Markdown } from "../Markdown";
import type { PresentationRenderer } from "./PresentationRendererRegistry";

export const vegaLiteRenderer: PresentationRenderer = {
  capability: VEGA_LITE_PRESENTATION_CAPABILITY,
  canRender: isVegaLitePresentationBlock,
  render: (block) => <VegaLitePresentationBlock
    block={block}
    className="not-prose overflow-x-auto rounded-lg border border-border bg-bg-surface p-3"
    titleClassName="mb-2 text-sm font-medium text-fg"
    errorClassName="mb-3 text-sm font-medium text-danger"
    renderFallback={(markdown) => <Markdown>{markdown}</Markdown>}
  />,
};
