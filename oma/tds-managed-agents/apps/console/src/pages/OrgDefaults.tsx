import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { Skeleton } from "../components/Skeleton";
import { useApiQuery } from "../lib/useApiQuery";
import { useApi } from "../lib/api";
import { EnterpriseDnsSettings } from "./EnterpriseDnsSettings";

interface OrgModelDefault {
  type: "model_card";
  tenant_id: string;
  card_id: string;
  model_id: string;
}

interface DeploymentModelDefault {
  model_id: string;
  provider: string;
}

interface OrgDefaultProfile {
  type: "org_default_profile";
  org_id: string;
  default_model: OrgModelDefault | null;
  deployment_default_model: DeploymentModelDefault | null;
  allowed_harnesses: string[];
  default_harness: string | null;
  policy: {
    allow_byok: boolean;
    allow_dedicated_environment: boolean;
    networking: Record<string, unknown> | null;
  };
  created_at: string;
  updated_at: string;
}

interface AskOmaRoutingPolicy {
  configured: boolean;
  auto_routing_enabled: boolean;
  low_confidence_threshold: number | null;
  updated_at: number | null;
}

export function OrgDefaults() {
  const { api } = useApi();
  const orgQuery = useApiQuery<OrgDefaultProfile>("/v1/oma/org/defaults");
  const routingQuery = useApiQuery<AskOmaRoutingPolicy>("/v1/oma/org/ask-oma-routing");
  const [routingEnabled, setRoutingEnabled] = useState(false);
  const [routingThreshold, setRoutingThreshold] = useState("");
  const [savingRouting, setSavingRouting] = useState(false);
  const profile = orgQuery.data;
  const loading = orgQuery.isLoading;

  useEffect(() => {
    if (!routingQuery.data) return;
    setRoutingEnabled(routingQuery.data.auto_routing_enabled);
    setRoutingThreshold(routingQuery.data.low_confidence_threshold?.toString() ?? "");
  }, [routingQuery.data]);

  const saveRouting = async () => {
    const threshold = Number(routingThreshold);
    if (routingEnabled && (!Number.isFinite(threshold) || threshold < 0 || threshold > 1)) return;
    try {
      setSavingRouting(true);
      await api("/v1/oma/org/ask-oma-routing", {
        method: "PUT",
        body: JSON.stringify({
          auto_routing_enabled: routingEnabled,
          ...(routingEnabled ? { low_confidence_threshold: threshold } : { low_confidence_threshold: null }),
        }),
      });
      await routingQuery.refetch();
    } finally {
      setSavingRouting(false);
    }
  };
  const effectiveModel = profile?.default_model
    ? { id: profile.default_model.model_id, source: "Organization Model Card" }
    : profile?.deployment_default_model
      ? { id: profile.deployment_default_model.model_id, source: `Deployment default · ${profile.deployment_default_model.provider}` }
      : null;

  return (
    <Page
      header={
        <PageHeader
          title="Organization"
          subtitle="Organization-level defaults and policies inherited by workspaces."
          actions={
            <Button variant="outline" onClick={() => void orgQuery.refetch()}>
              Refresh
            </Button>
          }
        />
      }
      className="space-y-4 pt-4"
    >
      {loading ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-56 w-full" rounded="lg" />
          <Skeleton className="h-56 w-full" rounded="lg" />
        </div>
      ) : (
        <>
          <section className="grid gap-4 lg:grid-cols-3">
            <SummaryCard label="Effective default model" value={effectiveModel ? `${effectiveModel.id} (${effectiveModel.source})` : "Not configured"} />
            <SummaryCard label="Default harness" value={profile?.default_harness ?? "Not configured"} />
            <SummaryCard label="BYOK" value={profile?.policy.allow_byok ? "Allowed" : "Disabled"} />
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <EnterpriseDnsSettings />
            <section className="rounded-lg border border-border bg-bg">
              <PanelHeader
                title="Organization profile"
                subtitle="Stored at the Org layer. These are defaults and policies, not runtime ownership."
              />
              <KeyValueRows
                rows={[
                  ["Org ID", profile?.org_id ?? "unknown"],
                  ["Organization Model Card", profile?.default_model ? `${profile.default_model.model_id} (${profile.default_model.card_id})` : "Not configured"],
                  ["Deployment default", profile?.deployment_default_model ? `${profile.deployment_default_model.model_id} (${profile.deployment_default_model.provider})` : "Not configured"],
                  ["Effective default", effectiveModel ? `${effectiveModel.id} (${effectiveModel.source})` : "Not configured"],
                  ["Allowed harnesses", profile?.allowed_harnesses.join(", ") || "None"],
                  ["Default harness", profile?.default_harness ?? "Not configured"],
                  ["BYOK", profile?.policy.allow_byok ? "Allowed" : "Disabled"],
                  ["Dedicated environment", profile?.policy.allow_dedicated_environment ? "Allowed" : "Disabled"],
                ]}
              />
            </section>

            <section className="rounded-lg border border-border bg-bg">
              <PanelHeader
                title="Organization policies"
                subtitle="Policy values inherited by workspaces unless the platform later allows scoped overrides."
              />
              <KeyValueRows
                rows={[
                  ["Allowed harnesses", profile?.allowed_harnesses.join(", ") || "None"],
                  ["Default harness", profile?.default_harness ?? "Not configured"],
                  ["Allow BYOK", profile?.policy.allow_byok ? "Yes" : "No"],
                  ["Allow dedicated environment", profile?.policy.allow_dedicated_environment ? "Yes" : "No"],
                  ["Networking policy", profile?.policy.networking ? "Configured" : "Not configured"],
                ]}
              />
              {profile?.policy.networking && (
                <JsonBlock title="Networking policy" value={profile.policy.networking} />
              )}
            </section>

            <section className="rounded-lg border border-border bg-bg">
              <PanelHeader
                title="Ask OMA intent routing"
                subtitle="Automatic routing is opt-in. Keep it off until you have reviewed confidence and fallback evidence for your workspace."
              />
              <div className="space-y-4 p-4 text-sm">
                <label className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={routingEnabled}
                    onChange={(event) => setRoutingEnabled(event.currentTarget.checked)}
                  />
                  <span>
                    <span className="block font-medium text-fg">Enable automatic intent routing</span>
                    <span className="mt-1 block text-xs text-fg-muted">When disabled, Ask OMA always asks the user to choose a bounded, authorized intent.</span>
                  </span>
                </label>
                <label className="block text-sm text-fg-muted">
                  <span className="mb-1 block">Low-confidence threshold</span>
                  <input
                    className="input w-40"
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    disabled={!routingEnabled}
                    value={routingThreshold}
                    onChange={(event) => setRoutingThreshold(event.currentTarget.value)}
                    placeholder="0.00–1.00"
                  />
                  <span className="mt-1 block text-xs text-fg-subtle">Requests below this model confidence ask the user to choose. OMA does not prescribe a magic value; calibrate it from routing logs and regression evidence.</span>
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <Button size="sm" disabled={savingRouting || (routingEnabled && (!routingThreshold || !Number.isFinite(Number(routingThreshold)) || Number(routingThreshold) < 0 || Number(routingThreshold) > 1))} onClick={() => void saveRouting()}>
                    {savingRouting ? "Saving…" : "Save routing policy"}
                  </Button>
                  <span className="text-xs text-fg-subtle">
                    {routingQuery.data?.configured ? `Last updated ${routingQuery.data.updated_at ? new Date(routingQuery.data.updated_at).toLocaleString() : "unknown"}` : "No organization policy saved; automatic routing is off by default."}
                  </span>
                </div>
              </div>
            </section>
          </div>
        </>
      )}
    </Page>
  );
}

function SummaryCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-bg p-4">
      <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-fg-muted">
        {label}
      </div>
      <div className="mt-2 text-sm font-medium text-fg">{value}</div>
    </div>
  );
}

function PanelHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="border-b border-border p-4">
      <h2 className="font-display text-lg font-semibold text-fg">{title}</h2>
      <p className="mt-1 text-sm text-fg-muted">{subtitle}</p>
    </div>
  );
}

function KeyValueRows({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="divide-y divide-border">
      {rows.map(([label, value]) => (
        <div key={label} className="grid gap-1 px-4 py-3 sm:grid-cols-[180px_1fr]">
          <dt className="text-[12px] font-medium uppercase tracking-[0.08em] text-fg-muted">{label}</dt>
          <dd className="min-w-0 break-words text-sm text-fg">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function JsonBlock({ title, value }: { title: string; value: unknown }) {
  return (
    <div className="border-t border-border p-4">
      <div className="mb-2 text-[12px] font-medium uppercase tracking-[0.08em] text-fg-muted">{title}</div>
      <pre className="max-h-72 overflow-auto rounded-md border border-border bg-bg-surface/50 p-3 text-[12px] leading-5 text-fg-muted">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}
