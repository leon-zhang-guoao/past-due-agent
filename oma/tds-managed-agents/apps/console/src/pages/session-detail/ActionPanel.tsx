import { useState, type ReactNode } from "react";
import { ShieldAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "../../components/ai-elements/code-block";
import type { ActionRequest } from "./action-requests";
import type {
  ActionRendererRegistry,
  ActionRendererSpec,
} from "./action-renderers";

export function ActionPanel({
  action,
  onDecision,
  children,
  rendererRegistry,
}: {
  action: ActionRequest;
  onDecision: (action: ActionRequest, decision: string, comment?: string, data?: unknown) => Promise<void>;
  children?: ReactNode;
  rendererRegistry?: ActionRendererRegistry;
}) {
  const [comment, setComment] = useState("");
  const [result, setResult] = useState("");
  const [resultMode, setResultMode] = useState<"text" | "json">("text");
  const [resultError, setResultError] = useState("");
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [rendererValue, setRendererValue] = useState<unknown>(undefined);

  const rendererSpec = action.renderer;
  const renderer = rendererSpec && rendererRegistry?.find(rendererSpec);

  const rendererContent = rendererSpec && renderer ? (
    rendererSpec.mode === "form" && renderer.renderForm
      ? renderer.renderForm(rendererSpec, {
        action,
        mode: "form",
        readOnly: false,
        value: rendererValue,
        onChange: setRendererValue,
      })
      : rendererSpec.mode === "evidence" && renderer.renderEvidence
        ? renderer.renderEvidence(rendererSpec, {
          action,
          mode: "evidence",
          readOnly: true,
        })
        : null
  ) : null;

  const decide = async (decision: string) => {
    if (action.decisions.find((item) => item.id === decision)?.requiresComment && !comment.trim()) return;
    if (action.kind === "custom_tool_result" && !rendererContent && !result.trim()) return;
    if (action.kind === "custom_tool_result" && !rendererContent && resultMode === "json") {
      try { JSON.parse(result); } catch {
        setResultError("Result must be valid JSON, or switch to Text result.");
        return;
      }
    }
    setResultError("");
    setSubmitting(decision);
    try {
      await onDecision(
        action,
        decision,
        action.kind === "custom_tool_result" && !rendererContent ? result.trim() : comment.trim() || undefined,
        rendererContent ? rendererValue : undefined,
      );
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <section className="mb-3 max-w-2xl rounded-lg border border-warning/40 bg-warning-subtle/20 p-3" aria-label={action.title}>
      <div className="flex items-start gap-2">
        <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-fg">{action.title}</h2>
            <span className="rounded-full bg-warning-subtle px-2 py-0.5 text-xs text-warning">
              {action.status === "submitted" ? "Response submitted" : action.kind === "custom_tool_result" ? "Awaiting result" : "Awaiting approval"}
            </span>
          </div>
          <p className="mt-1 text-xs text-fg-muted">{action.description}</p>
        </div>
      </div>

      {action.toolInput && <div className="mt-3 rounded-md border border-border/70 bg-bg/60 p-2">
        <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Tool input</div>
        <CodeBlock code={JSON.stringify(action.toolInput, null, 2)} language="json" />
      </div>}

      {rendererContent ? (
        <div className="mt-3 rounded-md border border-border/70 bg-bg/60 p-2" data-testid="action-renderer-content">
          {rendererContent}
        </div>
      ) : rendererSpec?.fallbackMarkdown ? (
        <div className="mt-3 rounded-md border border-border/70 bg-bg/60 p-2 text-xs text-fg-muted" data-testid="action-renderer-fallback">
          {rendererSpec.fallbackMarkdown}
        </div>
      ) : null}

      {action.supported === false ? (
        <p className="mt-3 text-xs text-danger">
          {action.harnessId === "deepagents"
            ? "DeepAgents does not support pausing and resuming always_ask tool calls. Update the Agent configuration before retrying."
            : `The ${action.harnessId} harness does not declare tool confirmation support.`}
        </p>
      ) : action.status === "awaiting" ? (
        <div className="mt-3 space-y-2">
          {children}
          {action.kind === "custom_tool_result" && !rendererContent ? <>
            <div className="flex gap-1 text-xs">
              <button type="button" className={`rounded px-2 py-1 ${resultMode === "text" ? "bg-bg-surface text-fg" : "text-fg-muted"}`} onClick={() => setResultMode("text")}>Text result</button>
              <button type="button" className={`rounded px-2 py-1 ${resultMode === "json" ? "bg-bg-surface text-fg" : "text-fg-muted"}`} onClick={() => setResultMode("json")}>JSON result</button>
            </div>
            <label className="block text-xs text-fg-muted">
              Result for Agent
              <textarea aria-label="Custom tool result" className="mt-1 min-h-24 w-full rounded-md border border-border bg-bg p-2 font-mono text-xs" value={result} onChange={(event) => { setResult(event.target.value); setResultError(""); }} placeholder={resultMode === "json" ? '{ "approved": true, "reference": "..." }' : "Describe the external decision or result"} disabled={submitting !== null} />
            </label>
            {resultError && <p className="text-xs text-danger">{resultError}</p>}
          </> : (action.kind === "tool_confirmation" || action.kind === "workflow_approval") ? <label className="block text-xs text-fg-muted">
            {action.kind === "workflow_approval" ? "Decision comment" : "Denial reason"} <span className="text-fg-subtle">(required only when rejecting)</span>
            <input aria-label="Denial reason" className="input mt-1" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Explain why this action should not run" disabled={submitting !== null} />
          </label> : null}
          <div className="flex flex-wrap gap-2">
            {action.decisions.map((decision) => <Button key={decision.id} size="sm" variant={decision.tone === "destructive" ? "destructive" : "default"} onClick={() => void decide(decision.id)} disabled={submitting !== null || action.canSubmit === false || (decision.requiresComment && !comment.trim()) || (action.kind === "custom_tool_result" && !rendererContent && !result.trim())}>
              {submitting === decision.id ? "Submitting…" : decision.label}
            </Button>)}
          </div>
        </div>
      ) : (
        <p className="mt-3 text-xs text-fg-muted">The decision was recorded. Waiting for the harness to complete the next step.</p>
      )}
    </section>
  );
}
