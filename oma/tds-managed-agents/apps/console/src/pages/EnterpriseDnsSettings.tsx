import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";

type Profile = { deployment_id: string; profile_id: string; revision: string; role: "primary" | "standby";
  checks: Array<{ hostname: string; expected_cidrs: string[] }> };
type DnsState = { version: number; enabled: boolean; profiles: Profile[]; active_profile_id: string | null;
  active_observation: { checked_at: string; sandbox_id: string } | null;
  last_check: { work_id: string; requirement: Profile; environment_id: string } | null;
  check: { status: "none" | "pending" | "passed" | "failed" | "expired"; error?: string } };

const emptyProfile = (role: Profile["role"]): Profile => ({ role, deployment_id: "", profile_id: role,
  revision: "1", checks: [{ hostname: "", expected_cidrs: [] }] });

export function EnterpriseDnsSettings() {
  const { api } = useApi();
  const query = useApiQuery<DnsState>("/v1/oma/org/sandbox-dns");
  const environments = useApiQuery<{ data: Array<{ id: string; name: string; config: { type: string }; status?: string }> }>("/v1/environments?limit=100");
  const [enabled, setEnabled] = useState(false);
  const [deployment, setDeployment] = useState("");
  const [primary, setPrimary] = useState<Profile>(emptyProfile("primary"));
  const [standby, setStandby] = useState<Profile>(emptyProfile("standby"));
  const [hasStandby, setHasStandby] = useState(false);
  const [target, setTarget] = useState("");
  const [environment, setEnvironment] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const state = query.data;

  useEffect(() => {
    if (!state || dirty) return;
    setEnabled(state.enabled);
    const p = state.profiles.find((p) => p.role === "primary") ?? emptyProfile("primary");
    const s = state.profiles.find((p) => p.role === "standby") ?? emptyProfile("standby");
    setDeployment(p.deployment_id); setPrimary(p); setStandby(s);
    setHasStandby(state.profiles.some((p) => p.role === "standby"));
    setTarget((current) => state.profiles.some((p) => p.profile_id === current) ? current : state.active_profile_id ?? p.profile_id);
  }, [state, dirty]);

  useEffect(() => {
    if (state?.check.status !== "pending" && state?.check.status !== "passed") return;
    const timer = window.setInterval(() => void query.refetch(), 2000);
    return () => window.clearInterval(timer);
  }, [state?.check.status, query.refetch]);

  const run = async (path: string, method: string, body: unknown) => {
    setBusy(true);
    try {
      await api(`/v1/oma/org/sandbox-dns${path}`, { method, body: JSON.stringify(body) });
      setDirty(false);
      await query.refetch();
    } catch { /* useApi presents the server error; preserve the administrator's draft. */
    } finally { setBusy(false); }
  };

  if (!state) return <section className="rounded-lg border border-border p-4 text-sm text-fg-muted">Loading enterprise DNS configuration…</section>;
  const choices = environments.data?.data.filter((e) => e.status === "ready" && e.config.type !== "local_subprocess" && e.config.type !== "local_runtime") ?? [];
  return (
    <section className="rounded-lg border border-border bg-bg lg:col-span-2">
      <div className="border-b border-border p-4">
        <h2 className="font-display text-lg font-semibold text-fg">Enterprise DNS</h2>
        <p className="mt-1 text-sm text-fg-muted">One organization default for OpenSandbox Environments. Configure resolvers on the OpenSandbox deployment, update its worker declaration, then verify and confirm the active configuration here.</p>
      </div>
      <div className="space-y-4 p-4 text-sm">
        <p>Active: <strong>{state.active_profile_id ?? "Not confirmed"}</strong>{state.active_observation && <span className="text-fg-muted"> · Last checked {new Date(state.active_observation.checked_at).toLocaleString()}</span>}</p>
        <p className="text-xs text-fg-muted">A passed check records application resolution at that time. It does not certify DNS upstream identity or network policy. Existing sandboxes keep their recorded binding; recreate them after a configuration switch.</p>
        <label className="flex gap-2"><input type="checkbox" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); setDirty(true); }} />Require enterprise DNS for OpenSandbox</label>
        <label className="block">Deployment ID<input className="input mt-1 w-full" value={deployment} onChange={(e) => { setDeployment(e.target.value); setDirty(true); }} placeholder="corp-opensandbox" /></label>
        <div className="grid gap-4 md:grid-cols-2">
          <ProfileFields title="Primary" value={primary} onChange={(value) => { setPrimary(value); setDirty(true); }} />
          <div className="space-y-3">
            <label className="flex gap-2"><input type="checkbox" checked={hasStandby} onChange={(e) => { setHasStandby(e.target.checked); setDirty(true); }} />Configure standby</label>
            {hasStandby && <ProfileFields title="Standby" value={standby} onChange={(value) => { setStandby(value); setDirty(true); }} />}
          </div>
        </div>
        <Button size="sm" disabled={busy || !dirty} onClick={() => void run("", "PUT", { expected_version: state.version, enabled,
          profiles: deployment ? [primary, ...(hasStandby ? [standby] : [])].map((p) => ({ ...p, deployment_id: deployment.trim(),
            checks: p.checks.map((c) => ({ ...c, expected_cidrs: c.expected_cidrs.filter(Boolean) })) })) : [] })}>Save configuration</Button>
        <div className="space-y-3 border-t border-border pt-4">
          <p className="text-fg-muted">After changing the deployment resolver and worker declaration, choose a configuration and a ready OpenSandbox Environment in this workspace. Verification creates and deletes a temporary sandbox.</p>
          <div className="flex flex-wrap gap-3">
            <select className="input" aria-label="DNS configuration to verify" value={target} onChange={(e) => setTarget(e.target.value)}>
              {state.profiles.map((p) => <option key={p.profile_id} value={p.profile_id}>{p.role}: {p.profile_id} ({p.revision})</option>)}
            </select>
            <select className="input" aria-label="OpenSandbox verification Environment" value={environment} onChange={(e) => setEnvironment(e.target.value)}>
              <option value="">Select verification Environment</option>
              {choices.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
            <Button size="sm" variant="outline" disabled={busy || dirty || !state.enabled || !target || !environment || state.check.status === "pending"}
              onClick={() => void run("/verify", "POST", { expected_version: state.version, profile_id: target, environment_id: environment })}>Verify in new sandbox</Button>
            <Button size="sm" disabled={busy || dirty || state.check.status !== "passed" || !state.last_check}
              onClick={() => void run("/activate", "POST", { expected_version: state.version, work_id: state.last_check!.work_id })}>Confirm verified configuration as active</Button>
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Refresh status</Button>
          </div>
          <p role="status">Verification: {state.check.status}{state.last_check && ` · ${state.last_check.requirement.profile_id}`}{state.check.error && ` · ${state.check.error}`}</p>
        </div>
      </div>
    </section>
  );
}

function ProfileFields({ title, value, onChange }: { title: string; value: Profile; onChange(value: Profile): void }) {
  return <div className="space-y-3 rounded border border-border p-3">
    <h3 className="font-medium">{title}</h3>
    <label className="block">Configuration ID<input className="input mt-1 w-full" value={value.profile_id} onChange={(e) => onChange({ ...value, profile_id: e.target.value })} /></label>
    <label className="block">Configuration revision<input className="input mt-1 w-full" value={value.revision} onChange={(e) => onChange({ ...value, revision: e.target.value })} /></label>
    {value.checks.map((check, index) => <div key={index} className="space-y-3">
      <label className="block">Test hostname (FQDN)<input className="input mt-1 w-full" value={check.hostname} onChange={(e) => onChange({ ...value,
        checks: value.checks.map((c, i) => i === index ? { ...c, hostname: e.target.value.trim().toLowerCase() } : c) })} placeholder="dns-health.corp.example" /></label>
      <label className="block">Expected IPv4 CIDRs<input className="input mt-1 w-full" value={check.expected_cidrs.join(", ")} onChange={(e) => onChange({ ...value,
        checks: value.checks.map((c, i) => i === index ? { ...c, expected_cidrs: e.target.value.split(",").map((s) => s.trim()) } : c) })} placeholder="10.20.0.0/16" /></label>
    </div>)}
  </div>;
}
