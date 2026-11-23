import { z } from "zod";

export type ExtensionPresentationBlock = {
  type: "extension";
  renderer: string;
  renderer_version: string;
  title?: string;
  payload: Record<string, unknown>;
  fallback_markdown: string;
};

export type PresentationRendererCapability = {
  renderer: string;
  version: string;
};

export type PresentationAdapterManifest = PresentationRendererCapability & {
  purpose: string;
  instructions: string;
  payloadSchema: z.ZodType<Record<string, unknown>>;
  example: Record<string, unknown>;
};

export const MERMAID_PRESENTATION_CAPABILITY = {
  renderer: "org.mermaid.diagram",
  version: "1.0.0",
} as const satisfies PresentationRendererCapability;

export function mermaidCodeFor(block: ExtensionPresentationBlock): string | undefined {
  return typeof block.payload.code === "string" ? block.payload.code : undefined;
}

export function isMermaidPresentationBlock(block: ExtensionPresentationBlock): boolean {
  return mermaidCodeFor(block) !== undefined;
}

export const MERMAID_PRESENTATION_ADAPTER_MANIFEST: PresentationAdapterManifest = {
  ...MERMAID_PRESENTATION_CAPABILITY,
  purpose: "Business workflows, approval paths, system context, sequences, and entity relationships.",
  instructions: "Use when steps, ownership, or relationships are clearer than prose. Provide a self-contained Mermaid diagram in payload.code. Do not use click directives, links, HTML, scripts, or external resources.",
  payloadSchema: z.object({
    code: z.string().min(8).max(12_000).refine(
      (code) => /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|journey|mindmap|timeline|quadrantChart|sankey-beta)\b/m.test(code),
      "Mermaid code must start with a supported diagram type",
    ).refine(
      (code) => !/(?:\bclick\b|https?:\/\/|<\/?[a-z][^>]*>|javascript:)/i.test(code),
      "Mermaid code must not contain links, HTML, or scripts",
    ),
  }),
  example: { code: "flowchart LR\n  Request[Request] --> Review{Approval required?}\n  Review -->|Yes| Approver[Business approver]\n  Review -->|No| Execute[Execute action]\n  Approver --> Execute" },
};
