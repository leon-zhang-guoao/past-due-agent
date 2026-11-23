import type { ExtensionPresentationBlock, PresentationBlock } from "@open-managed-agents/api-types";
import { Markdown } from "../Markdown";
import {
  createPresentationRendererRegistry,
  type PresentationRendererRegistry,
} from "./PresentationRendererRegistry";
import { tanstackTableRenderer } from "./TanstackTableRenderer";
import { vegaLiteRenderer } from "./VegaLiteRenderer";
import { echartsRenderer } from "./EChartsRenderer";
import { mermaidRenderer } from "./MermaidRenderer";

/** Console is one adapter host. Other applications inject their own registry. */
export const consolePresentationRegistry = createPresentationRendererRegistry([
  tanstackTableRenderer,
  vegaLiteRenderer,
  echartsRenderer,
  mermaidRenderer,
]);

function Fallback({ block }: { block: ExtensionPresentationBlock }) {
  return <div className="rounded-lg border border-border bg-bg-surface p-3"><Markdown>{block.fallback_markdown}</Markdown></div>;
}

function isExtensionBlock(block: unknown): block is ExtensionPresentationBlock {
  return typeof block === "object" && block !== null
    && (block as { type?: unknown }).type === "extension"
    && typeof (block as { renderer?: unknown }).renderer === "string"
    && typeof (block as { renderer_version?: unknown }).renderer_version === "string"
    && typeof (block as { fallback_markdown?: unknown }).fallback_markdown === "string";
}

export function PresentationBlocks({
  blocks,
  registry = consolePresentationRegistry,
}: {
  blocks: PresentationBlock[];
  registry?: PresentationRendererRegistry;
}) {
  return <div className="space-y-4">
    {blocks.map((block, index) => {
      if (block.type === "markdown") return <Markdown key={index}>{block.markdown}</Markdown>;
      // Historical events may contain pre-contract rich block types. They are
      // intentionally not reintroduced into Core; their portable fallback
      // remains readable after an adapter-host upgrade.
      if (!isExtensionBlock(block)) {
        const fallback = (block as unknown as { fallback_markdown?: unknown }).fallback_markdown;
        return typeof fallback === "string" ? <Markdown key={index}>{fallback}</Markdown> : null;
      }
      const renderer = registry.find(block);
      return <div key={index}>{renderer ? renderer.render(block) : <Fallback block={block} />}</div>;
    })}
  </div>;
}
