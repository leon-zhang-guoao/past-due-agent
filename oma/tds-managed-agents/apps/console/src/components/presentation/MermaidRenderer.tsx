import {
  MERMAID_PRESENTATION_CAPABILITY,
  isMermaidPresentationBlock,
} from "@open-managed-agents/presentation-adapter-mermaid";
import { MermaidPresentationBlock } from "@open-managed-agents/presentation-adapter-mermaid-react";
import { Markdown } from "../Markdown";
import type { PresentationRenderer } from "./PresentationRendererRegistry";

export const mermaidRenderer: PresentationRenderer = {
  capability: MERMAID_PRESENTATION_CAPABILITY,
  canRender: isMermaidPresentationBlock,
  render: (block) => <MermaidPresentationBlock
    block={block}
    className="not-prose overflow-x-auto rounded-lg border border-border bg-bg-surface p-3"
    titleClassName="mb-2 text-sm font-medium text-fg"
    errorClassName="mb-3 text-sm font-medium text-danger"
    renderFallback={(markdown) => <Markdown>{markdown}</Markdown>}
  />,
};
