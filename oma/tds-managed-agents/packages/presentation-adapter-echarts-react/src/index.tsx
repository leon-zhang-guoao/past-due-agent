/** @jsxImportSource react */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as echarts from "echarts";
import {
  type ExtensionPresentationBlock,
  eChartsOptionFor,
  eChartsOptionIssue,
  eChartsPresentationLayout,
  eChartsTooltipTrigger,
  withEChartsPresentationDefaults,
} from "@open-managed-agents/presentation-adapter-echarts";

export type EChartsPresentationBlockProps = {
  block: ExtensionPresentationBlock;
  /** Lets every host render fallbacks with its own Markdown/component system. */
  renderFallback: (markdown: string) => ReactNode;
  /** Host-controlled chrome; this adapter intentionally has no product CSS. */
  className?: string;
  titleClassName?: string;
  errorClassName?: string;
};

/** Reusable React host for the Apache ECharts presentation adapter. */
export function EChartsPresentationBlock({
  block,
  renderFallback,
  className,
  titleClassName,
  errorClassName,
}: EChartsPresentationBlockProps) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const option = eChartsOptionFor(block);
  const presentationOption = useMemo(
    () => option ? withEChartsPresentationDefaults(option) : undefined,
    [option],
  );
  const layout = useMemo(
    () => option ? eChartsPresentationLayout(option) : { maxWidth: undefined, height: 320 },
    [option],
  );
  const configurationIssue = option ? eChartsOptionIssue(option) : "Missing ECharts option payload.";

  useEffect(() => {
    if (!host.current || !presentationOption || configurationIssue) return;
    setError(undefined);
    const chart = echarts.init(host.current, undefined, { renderer: "svg" });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(host.current);
    try {
      chart.setOption({ animation: false, backgroundColor: "transparent", tooltip: { trigger: eChartsTooltipTrigger(presentationOption) }, ...presentationOption });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      console.error("[Presentation renderer org.apache.echarts]", cause, presentationOption);
      setError(message);
    }
    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [configurationIssue, presentationOption]);

  const frameStyle = { maxWidth: layout.maxWidth, width: "100%", marginInline: "auto" };
  const title = block.title && <h3 className={titleClassName}>{block.title}</h3>;
  if (configurationIssue) {
    return <section className={className} style={frameStyle} aria-label={block.title ?? "Chart"}>
      {title}
      <p className={errorClassName}>ECharts configuration error: {configurationIssue}</p>
      {renderFallback(block.fallback_markdown)}
    </section>;
  }
  if (error) return <p className={errorClassName}>ECharts rendering failed: {error}</p>;
  return <section className={className} style={frameStyle} aria-label={block.title ?? "Chart"}>
    {title}
    <div ref={host} style={{ height: layout.height, width: "100%" }} />
  </section>;
}
