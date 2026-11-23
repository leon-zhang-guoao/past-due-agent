import type { AskOmaBuilderAgentDraftPreview } from "@open-managed-agents/api-types";
import { Button } from "@/components/ui/button";

const dependencyLabels: Record<AskOmaBuilderAgentDraftPreview["rebind"][number]["kind"], string> = {
  model: "Model",
  runtime: "Local runtime",
  skill: "Skills",
  mcp_connection: "MCP connections",
  callable_agent: "Callable Agents",
  tool: "Tool settings",
  notification: "Notification settings",
  renderer: "Response renderers",
  prompt: "Additional prompts",
};

export function AgentVersionDraftPreview({
  preview, checking, onClose, onUse,
}: {
  preview: AskOmaBuilderAgentDraftPreview;
  checking: boolean;
  onClose: () => void;
  onUse: () => void;
}) {
  return (
    <section aria-label="Agent version draft preview" className="mt-3 space-y-3 rounded-lg border border-border bg-bg-surface p-4">
      <h4 className="text-sm font-semibold text-fg">{preview.source.name} v{preview.source.version}</h4>
      <p className="text-sm text-fg-muted">Start a new Agent draft with the name, description, and instructions from this version.</p>
      {preview.draft.description && <p className="text-sm text-fg">{preview.draft.description}</p>}
      {preview.draft.system && <details open className="text-sm text-fg">
        <summary>Instructions and response format</summary>
        <p className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-xs text-fg-muted">{preview.draft.system}</p>
      </details>}
      <div className="text-sm text-fg-muted">
        <p>Review and configure these dependencies for the new Agent.</p>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          {preview.rebind.map(({ kind, count }) => <li key={kind}>{dependencyLabels[kind]}{count > 1 ? ` (${count})` : ""}</li>)}
        </ul>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={checking} onClick={onClose}>Back</Button>
        <Button type="button" size="sm" disabled={checking} onClick={onUse}>Use this version</Button>
      </div>
    </section>
  );
}
