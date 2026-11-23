/** @jsxImportSource react */
import { useEffect, useRef, useState, type ReactNode } from "react";
import embed from "vega-embed";
import {
  type ExtensionPresentationBlock,
  vegaLiteSpecFor,
  withVegaLitePresentationDefaults,
} from "@open-managed-agents/presentation-adapter-vega-lite";

export type VegaLitePresentationBlockProps = {
  block: ExtensionPresentationBlock;
  renderFallback: (markdown: string) => ReactNode;
  className?: string;
  titleClassName?: string;
  errorClassName?: string;
};

/** Reusable React host for the Vega-Lite presentation adapter. */
export function VegaLitePresentationBlock({
  block,
  renderFallback,
  className,
  titleClassName,
  errorClassName,
}: VegaLitePresentationBlockProps) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const spec = withVegaLitePresentationDefaults(block);

  useEffect(() => {
    if (!host.current || !spec) return;
    let view: { finalize(): void; resize(): { runAsync(): Promise<unknown> } } | undefined;
    const observer = new ResizeObserver(() => { void view?.resize().runAsync(); });
    observer.observe(host.current);
    setError(undefined);
    void embed(host.current, spec as never, { actions: false, renderer: "svg" })
      .then((result) => { view = result.view; void view.resize().runAsync(); })
      .catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        console.error("[Presentation renderer io.vega-lite.chart]", cause, spec);
        setError(message);
      });
    return () => { observer.disconnect(); view?.finalize(); };
  }, [spec]);

  const title = block.title && <h3 className={titleClassName}>{block.title}</h3>;
  if (!spec) return <section className={className} aria-label={block.title ?? "Chart"}>{title}<p className={errorClassName}>Vega-Lite configuration error: missing chart specification.</p>{renderFallback(block.fallback_markdown)}</section>;
  if (error) return <section className={className} aria-label={block.title ?? "Chart"}>{title}<p className={errorClassName}>Vega-Lite rendering failed: {error}</p>{renderFallback(block.fallback_markdown)}</section>;
  return <section className={className} aria-label={block.title ?? "Chart"}>{title}<div ref={host} /></section>;
}

export { vegaLiteSpecFor };
