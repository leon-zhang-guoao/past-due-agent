/** @jsxImportSource react */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import mermaid from "mermaid";
import {
  type ExtensionPresentationBlock,
  mermaidCodeFor,
} from "@open-managed-agents/presentation-adapter-mermaid";

export type MermaidPresentationBlockProps = {
  block: ExtensionPresentationBlock;
  renderFallback: (markdown: string) => ReactNode;
  className?: string;
  titleClassName?: string;
  errorClassName?: string;
};

/** Reusable React host for Mermaid diagrams with Mermaid's strict security mode. */
export function MermaidPresentationBlock({
  block,
  renderFallback,
  className,
  titleClassName,
  errorClassName,
}: MermaidPresentationBlockProps) {
  const host = useRef<HTMLDivElement>(null);
  const instanceId = useId().replace(/:/g, "-");
  const [error, setError] = useState<string>();
  const code = mermaidCodeFor(block);

  useEffect(() => {
    if (!host.current || !code) return;
    setError(undefined);
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", flowchart: { htmlLabels: false } });
    void mermaid.render(`oma-mermaid-${instanceId}`, code)
      .then(({ svg }) => { if (host.current) host.current.innerHTML = svg; })
      .catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        console.error("[Presentation renderer org.mermaid.diagram]", cause);
        setError(message);
      });
    return () => { if (host.current) host.current.innerHTML = ""; };
  }, [code, instanceId]);

  const title = block.title && <h3 className={titleClassName}>{block.title}</h3>;
  if (!code) return <section className={className} aria-label={block.title ?? "Diagram"}>{title}<p className={errorClassName}>Mermaid configuration error: missing diagram code.</p>{renderFallback(block.fallback_markdown)}</section>;
  if (error) return <section className={className} aria-label={block.title ?? "Diagram"}>{title}<p className={errorClassName}>Mermaid rendering failed: {error}</p>{renderFallback(block.fallback_markdown)}</section>;
  return <section className={className} aria-label={block.title ?? "Diagram"}>{title}<div ref={host} /></section>;
}

export { mermaidCodeFor };
