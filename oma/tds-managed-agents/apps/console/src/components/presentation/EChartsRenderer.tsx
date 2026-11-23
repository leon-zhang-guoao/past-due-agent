import {
  ECHARTS_PRESENTATION_CAPABILITY,
  isEChartsPresentationBlock,
} from "@open-managed-agents/presentation-adapter-echarts";
import { EChartsPresentationBlock } from "@open-managed-agents/presentation-adapter-echarts-react";
import { Markdown } from "../Markdown";
import type { PresentationRenderer } from "./PresentationRendererRegistry";

/** Apache ECharts option contract adapter; ECharts owns payload semantics. */
export const echartsRenderer: PresentationRenderer = {
  capability: ECHARTS_PRESENTATION_CAPABILITY,
  canRender: isEChartsPresentationBlock,
  render: (block) => <EChartsPresentationBlock
    block={block}
    className="not-prose rounded-lg border border-border bg-bg-surface p-3"
    titleClassName="mb-2 text-sm font-medium text-fg"
    errorClassName="mb-3 text-sm font-medium text-danger"
    renderFallback={(markdown) => <Markdown>{markdown}</Markdown>}
  />,
};
