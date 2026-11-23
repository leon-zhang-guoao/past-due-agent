import {
  TANSTACK_TABLE_PRESENTATION_CAPABILITY,
  isTanstackTablePresentationBlock,
} from "@open-managed-agents/presentation-adapter-tanstack-table";
import { TanstackTablePresentationBlock } from "@open-managed-agents/presentation-adapter-tanstack-table-react";
import { Markdown } from "../Markdown";
import type { PresentationRenderer } from "./PresentationRendererRegistry";

export const tanstackTableRenderer: PresentationRenderer = {
  capability: TANSTACK_TABLE_PRESENTATION_CAPABILITY,
  canRender: isTanstackTablePresentationBlock,
  render: (block) => <TanstackTablePresentationBlock
    block={block}
    className="not-prose overflow-x-auto rounded-lg border border-border bg-bg-surface"
    titleClassName="px-4 pt-3 text-sm font-medium text-fg"
    tableClassName="w-full text-sm"
    headerClassName="bg-bg-muted text-left text-fg-muted"
    headerCellClassName={(align) => `px-3 py-2 font-medium ${align === "right" ? "text-right" : align === "center" ? "text-center" : ""}`}
    rowClassName="border-t border-border"
    cellClassName={(align) => `px-3 py-2 ${align === "right" ? "text-right" : align === "center" ? "text-center" : ""}`}
    errorClassName="px-3 py-2 text-sm font-medium text-danger"
    renderFallback={(markdown) => <Markdown>{markdown}</Markdown>}
  />,
};
