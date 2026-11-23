import { useState } from "react";
import { Link } from "react-router";
import { Button } from "../components/ui/button";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { useApiMutation, useApiQuery } from "../lib/useApiQuery";

interface DocumentSettings {
  environment_id: string | null;
  status: "unconfigured" | "ready" | "unavailable";
  source: "workspace" | "legacy" | null;
  runtime_issue: "requires_external_execution" | "worker_unavailable" | null;
  environments: Array<{ id: string; name: string }>;
  model_card_id: string | null;
  model_card_status: "unconfigured" | "ready" | "unavailable";
  model_cards: Array<{ id: string; model_id: string; provider: string; supports_decisions: boolean; is_default: boolean }>;
}

const path = "/v1/oma/workspace/ask-oma";

export function AskOmaSettings() {
  const settings = useApiQuery<DocumentSettings>(path);
  const [selection, setSelection] = useState<string | undefined>();
  const [modelCardSelection, setModelCardSelection] = useState<string | undefined>();
  const save = useApiMutation<DocumentSettings, { environment_id: string | null; model_card_id: string | null }>({
    onSuccess: async () => {
      await settings.refetch();
      setSelection(undefined);
      setModelCardSelection(undefined);
    },
  });
  const data = settings.data;
  const selected = selection ?? data?.environment_id ?? "";
  const selectedIsReady = data?.environments.some(({ id }) => id === selected);
  const availableModelCards = data?.model_cards ?? [];
  const canSave = (selected === "" || selectedIsReady) &&
    (selected !== (data?.environment_id ?? "") || data?.source === "legacy" ||
      (modelCardSelection ?? data?.model_card_id ?? "") !== (data?.model_card_id ?? ""));
  const selectedModelCard = modelCardSelection ?? data?.model_card_id ?? "";

  return (
    <Page header={<PageHeader title="Ask OMA" subtitle="Choose the model and execution environment Ask OMA uses in this workspace." />} className="pt-4">
      {settings.isLoading && <p role="status">Loading settings…</p>}
      {settings.isError && <p role="alert">Could not load Ask OMA settings.</p>}
      {data && !settings.isError && (
        <section className="max-w-2xl space-y-7 rounded-lg border border-border bg-bg-surface p-5" aria-label="Ask OMA workspace settings">
          <div className="space-y-3">
            <h2 className="font-semibold">Ask OMA model</h2>
            <p className="text-sm text-fg-muted">Select a Model Card for Ask OMA across this workspace. Cards that support Decisions API use it for request routing; other cards use standard model responses. With no workspace selection, Ask OMA uses the configured organization or deployment default.</p>
            {data.model_card_status === "unavailable" && <p className="text-sm text-amber-700" role="status">The selected Model Card is no longer available. Choose another card or reset to the organization default.</p>}
            <label htmlFor="ask-oma-model-card" className="block text-sm font-medium">Model Card</label>
            <select id="ask-oma-model-card" className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm" value={selectedModelCard} disabled={save.isPending} onChange={(event) => setModelCardSelection(event.target.value)}>
              <option value="">Use platform default</option>
              {selectedModelCard && !availableModelCards.some(({ id }) => id === selectedModelCard) && <option value={selectedModelCard} disabled>Unavailable ({selectedModelCard})</option>}
              {availableModelCards.map((card) => <option key={card.id} value={card.id}>{card.model_id}{card.is_default ? " · workspace default" : ""}{card.supports_decisions ? " · Decisions API" : " · text routing"}</option>)}
            </select>
            {availableModelCards.length === 0 && <p className="text-sm text-fg-muted">No configured Model Cards are available in this workspace. Ask OMA will use the platform default if one is configured; otherwise, select a Model Card to enable it.</p>}
          </div>
          <div className="space-y-3 border-t border-border pt-6">
          <h2 id="document-analysis-title" className="font-semibold">Execution Environment</h2>
          <p className="text-sm text-fg-muted">Ask OMA uses this isolated Environment for its Sessions and document processing. A connected sandbox worker is required.</p>
          <p className="text-sm text-fg-muted" role="status">
            {data.status === "ready" && "Ready"}
            {data.status === "unconfigured" && "Disabled. Select an isolated Environment to enable Ask OMA."}
            {data.runtime_issue === "requires_external_execution" && "Ask OMA requires external sandbox execution on this deployment."}
            {data.runtime_issue === "worker_unavailable" && "Connect a compatible sandbox worker to the selected Environment to enable Ask OMA."}
            {data.status === "unavailable" && !data.runtime_issue && "The selected Environment is unavailable. Choose a ready Environment to restore Ask OMA."}
          </p>
          {data.source === "legacy" && <p className="text-sm text-fg-muted">This workspace is using the previous deployment setting. Save the selection to keep it when that setting is removed.</p>}
          <div className="space-y-2">
            <label htmlFor="ask-oma-environment" className="block text-sm font-medium">Ask OMA Environment</label>
            <select
              id="ask-oma-environment"
              className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm"
              value={selected}
              disabled={save.isPending}
              onChange={(event) => setSelection(event.target.value)}
            >
              <option value="">Disabled</option>
              {selected && !selectedIsReady && <option value={selected} disabled>Unavailable ({selected})</option>}
              {data.environments.map(({ id, name }) => <option key={id} value={id}>{name} ({id})</option>)}
            </select>
            {data.environments.length === 0 && <p className="text-sm text-fg-muted">Set up a ready isolated Environment under <Link to="/environments" className="underline">Environments</Link>.</p>}
          </div>
          <Button disabled={!canSave || save.isPending} onClick={() => save.mutate({
            path, method: "PUT", body: { environment_id: selected || null, model_card_id: selectedModelCard || null },
          })}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
          </div>
        </section>
      )}
    </Page>
  );
}
