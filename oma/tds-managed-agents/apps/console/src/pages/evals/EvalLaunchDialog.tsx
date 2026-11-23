import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { Modal } from "../../components/Modal";
import { Button } from "@/components/ui/button";
import { useApi } from "../../lib/api";
import { useApiQuery } from "../../lib/useApiQuery";
import type { AgentRecord } from "../../types/agent";

type Environment = { id: string; name: string; status?: string };
type Vault = { id: string; name: string; status?: string };
type PlanId = string;
type LaunchContext = {
  target: {
    agent_id: string;
    agent_name: string;
    agent_version: number;
    environment_id: string;
    deployment: {
      deployment_digest: string;
      model: { id: string };
      harness: { name: string };
      environment: { sandbox?: { provider?: string; image?: string } };
      skills: unknown[];
      mcp_servers: unknown[];
      provenance: { status: "complete" | "partial"; missing: string[] };
    };
  };
  suggested_baseline: { run_id: string; deployment_digest: string } | null;
  live_mcp_candidates: Array<{ server_name: string; tool_name: string }>;
  preflight: { status: "ready" | "diagnostic_only" | "blocked"; reasons: string[] };
  plans: Array<{
    id: PlanId;
    plan_id?: string;
    revision?: number;
    digest?: string;
    label: string;
    description: string;
    category?: string;
    source: "oma" | "inspect_inspired";
    availability: "available" | "unavailable";
    unavailable_reason?: string;
    planned_attempts: number;
    cases?: Array<{
      id: string;
      capability: string;
      difficulty: "simple" | "moderate" | "complex";
      fixture: string;
      trials: number;
    }>;
    coverage?: Array<{
      capability: string;
      status: "covered" | "not_applicable" | "missing_test_fixture";
      reason?: string;
    }>;
  }>;
};

export function EvalLaunchDialog({ open, onClose, initialAgentId, initialPlanId, lockPlan = false, platformConformance = false }: {
  open: boolean;
  onClose: () => void;
  initialAgentId?: string;
  initialPlanId?: string;
  lockPlan?: boolean;
  /** Platform Plans own their temporary Agent; callers select Environment only. */
  platformConformance?: boolean;
}) {
  const { api } = useApi();
  const nav = useNavigate();
  const [agentId, setAgentId] = useState(initialAgentId ?? "");
  const [environmentId, setEnvironmentId] = useState("");
  const [planId, setPlanId] = useState<PlanId>("quick_check");
  const [liveMcpEnabled, setLiveMcpEnabled] = useState(false);
  const [liveMcpTools, setLiveMcpTools] = useState<Record<string, boolean>>({});
  const [liveMcpServerVaultIds, setLiveMcpServerVaultIds] = useState<Record<string, string>>({});
  const [liveMcpPrompt, setLiveMcpPrompt] = useState("");
  const [liveMcpMarker, setLiveMcpMarker] = useState("");
  const [liveMcpApproved, setLiveMcpApproved] = useState(false);
  const [launching, setLaunching] = useState(false);

  useEffect(() => {
    if (open && initialAgentId) setAgentId(initialAgentId);
  }, [open, initialAgentId]);
  useEffect(() => { if (open && initialPlanId) setPlanId(initialPlanId); }, [open, initialPlanId]);

  const { data: agentsRes } = useApiQuery<{ data: AgentRecord[] }>(
    open ? "/v1/agents" : null,
    { limit: "200", status: "active" },
  );
  const { data: environmentsRes } = useApiQuery<{ data: Environment[] }>(
    open ? "/v1/environments" : null,
    { limit: "100", status: "active" },
  );
  const { data: vaultsRes } = useApiQuery<{ data: Vault[] }>(
    open ? "/v1/vaults" : null,
    { limit: "200" },
  );
  const contextParams = useMemo(
    () => agentId && environmentId ? { agent_id: agentId, environment_id: environmentId } : undefined,
    [agentId, environmentId],
  );
  const { data: context, isLoading: contextLoading, error: contextError } = useApiQuery<LaunchContext>(
    contextParams ? "/v1/evals/launch-context" : null,
    contextParams,
  );
  const selectedPlan = context?.plans.find((plan) => plan.id === planId);
  useEffect(() => {
    if (context?.plans.length && !context.plans.some((plan) => plan.id === planId)) setPlanId(context.plans[0]!.id);
  }, [context, planId]);
  const selectedLiveMcps = (context?.live_mcp_candidates ?? []).filter((candidate) => liveMcpTools[`${candidate.server_name}/${candidate.tool_name}`]);
  const selectedMcpServers = [...new Set(selectedLiveMcps.map((candidate) => candidate.server_name))];

  async function launchPlatformConformance() {
    if (!environmentId || !initialPlanId) return;
    const [id, revisionRaw] = initialPlanId.split("@");
    const revision = Number(revisionRaw);
    if (!id || !Number.isInteger(revision)) { toast.error("This Plan revision cannot be launched."); return; }
    setLaunching(true);
    try {
      const plan = await api<{ digest: string }>(`/v1/evaluation-plans/${id}`);
      const published = (plan as { published_revision_detail?: { revision?: number; digest?: string } }).published_revision_detail;
      if (!published?.digest || published.revision !== revision) throw new Error("Refresh this Plan: its published revision changed.");
      const result = await api<{ run_id: string }>("/v1/evals/launch", { method: "POST", body: JSON.stringify({ environment_id: environmentId, evaluation_plan: { id, revision, digest: published.digest } }) });
      toast.success("Platform conformance evaluation started"); onClose(); nav(`/evals/${result.run_id}`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Unable to start platform conformance evaluation"); }
    finally { setLaunching(false); }
  }

  async function launch() {
    if (!agentId || !environmentId || !selectedPlan || selectedPlan.availability !== "available") return;
    setLaunching(true);
    try {
      const result = await api<{ run_id: string }>("/v1/evals/launch", {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId,
          environment_id: environmentId,
          ...(selectedPlan.plan_id && selectedPlan.revision && selectedPlan.digest
            ? { evaluation_plan: { id: selectedPlan.plan_id, revision: selectedPlan.revision, digest: selectedPlan.digest } }
            : { plan_id: selectedPlan.id }),
          deployment_digest: context?.target.deployment.deployment_digest,
          ...(liveMcpEnabled && selectedLiveMcps.length ? {
            approved_live_mcp: liveMcpApproved,
            live_mcp_scenarios: [{
              tools: selectedLiveMcps.map((candidate) => ({ server_name: candidate.server_name, tool_name: candidate.tool_name })),
              vault_bindings: selectedMcpServers.map((server_name) => ({ server_name, vault_id: liveMcpServerVaultIds[server_name] })),
              prompt: liveMcpPrompt,
              expected_result_marker: liveMcpMarker,
            }],
          } : {}),
        }),
      });
          toast.success(`${selectedPlan.label} started`);
      onClose();
      nav(`/evals/${result.run_id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to start evaluation");
    } finally {
      setLaunching(false);
    }
  }

  const liveMcpReady = !liveMcpEnabled || (selectedLiveMcps.length > 0 && selectedMcpServers.every((serverName) => !!liveMcpServerVaultIds[serverName]) && !!liveMcpPrompt.trim() && liveMcpApproved);
  const canLaunch = !!agentId && !!environmentId && context?.preflight.status !== "blocked" && selectedPlan?.availability === "available" && liveMcpReady && !launching;
  const deployment = context?.target.deployment;
  if (platformConformance) return <Modal open={open} onClose={onClose} title="Manual platform conformance run" subtitle="Eval Runner creates a temporary Agent from the Plan blueprint. Select only an existing ready Environment; OMA never creates or deletes that Environment." maxWidth="max-w-xl" footer={<><Button variant="outline" onClick={onClose} disabled={launching}>Cancel</Button><Button onClick={() => void launchPlatformConformance()} disabled={!environmentId || launching}>{launching ? "Starting…" : "Start manual run"}</Button></>}><div className="space-y-5"><section><h3 className="text-sm font-semibold text-fg">1. Select Environment</h3><p className="mt-1 text-sm text-fg-muted">Eval Runner owns the temporary Agent and Eval Sessions. Existing user Agents are not used.</p><label className="mt-3 grid gap-1.5 text-sm text-fg">Environment<select value={environmentId} onChange={(event) => setEnvironmentId(event.target.value)} className="h-9 rounded-md border border-border bg-bg px-2 text-sm"><option value="">Select a ready environment…</option>{(environmentsRes?.data ?? []).filter((environment) => environment.status === "ready" || !environment.status).map((environment) => <option key={environment.id} value={environment.id}>{environment.name}</option>)}</select></label></section><section className="rounded-lg border border-border bg-bg-surface p-4"><h3 className="text-sm font-semibold text-fg">Resource boundary</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-fg-muted"><li>Eval Runner creates a temporary Agent and isolated Eval Sessions.</li><li>The selected Environment is reused and never deleted.</li><li>Run evidence is retained; Eval Runner archives the temporary Agent after all Trials finish.</li></ul></section></div></Modal>;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New evaluation"
      subtitle="Choose an Agent and its runnable version. OMA freezes the tested version before execution."
      maxWidth="max-w-2xl"
      footer={<>
        <Button variant="outline" onClick={onClose} disabled={launching}>Cancel</Button>
        <Button onClick={() => void launch()} disabled={!canLaunch}>{launching ? "Starting…" : "Start evaluation"}</Button>
      </>}
    >
      <div className="space-y-6">
        <section>
          <h3 className="text-sm font-semibold text-fg">1. Select Agent</h3>
          <p className="mt-1 text-sm text-fg-muted">Select the assistant you want to evaluate and the environment in which it will run.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm text-fg">
              Agent
              <select value={agentId} onChange={(event) => setAgentId(event.target.value)} className="h-9 rounded-md border border-border bg-bg px-2 text-sm">
                <option value="">Select an Agent…</option>
                {(agentsRes?.data ?? []).map((agent) => <option key={agent.id} value={agent.id}>{agent.name} · v{agent.version}</option>)}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm text-fg">
              Environment
              <select value={environmentId} onChange={(event) => setEnvironmentId(event.target.value)} className="h-9 rounded-md border border-border bg-bg px-2 text-sm">
                <option value="">Select an environment…</option>
                {(environmentsRes?.data ?? []).map((environment) => <option key={environment.id} value={environment.id}>{environment.name}</option>)}
              </select>
            </label>
          </div>
        </section>

        {contextLoading && <p className="text-sm text-fg-muted">Resolving tested version and evaluation guidance…</p>}
        {contextError && <p className="rounded-md border border-danger/30 bg-danger-subtle p-3 text-sm text-danger">Unable to prepare this evaluation: {String(contextError)}</p>}
        {context && deployment && <>
          <section className="rounded-lg border border-border bg-bg-surface p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-fg">2. Tested version</h3>
                <p className="mt-1 text-sm text-fg-muted">Recommended candidate · {context.target.agent_name} v{context.target.agent_version}</p>
              </div>
              <span className={`rounded-full px-2 py-0.5 text-xs ${deployment.provenance.status === "complete" ? "bg-success-subtle text-success" : "bg-warning-subtle text-warning"}`}>{deployment.provenance.status} provenance</span>
            </div>
            <p className="mt-3 text-sm text-fg">{deployment.model.id} · {deployment.harness.name} · {deployment.environment.sandbox?.provider ?? "sandbox unknown"}{deployment.environment.sandbox?.image ? ` / ${deployment.environment.sandbox.image}` : ""}</p>
            <p className="mt-1 text-xs text-fg-muted">{deployment.skills.length} Skills · {deployment.mcp_servers.length} MCP servers · <span className="font-mono">{deployment.deployment_digest.slice(0, 18)}…</span></p>
            {context.suggested_baseline && <p className="mt-3 text-xs text-fg-muted">Regression baseline: most recent qualified version from <span className="font-mono">{context.suggested_baseline.run_id}</span>.</p>}
          </section>

          <section>
            <h3 className="text-sm font-semibold text-fg">3. Choose published Evaluation Plan</h3>
            <div className="mt-3 grid gap-2">
              {context.plans.map((plan) => {
                const selected = plan.id === planId;
                const unavailable = plan.availability !== "available";
                return <button key={plan.id} type="button" disabled={lockPlan && !selected} onClick={() => setPlanId(plan.id)} className={`rounded-lg border p-3 text-left transition ${selected ? "border-brand bg-brand-subtle" : "border-border bg-bg hover:bg-bg-surface"} ${unavailable || (lockPlan && !selected) ? "opacity-70" : ""}`}>
                  <div className="flex items-center justify-between gap-3"><span className="font-medium text-fg">{plan.label}</span><span className="text-xs text-fg-muted">{unavailable ? "Fixture required" : `${plan.planned_attempts} attempts`}{plan.revision ? ` · r${plan.revision}` : ""}</span></div>
                  <p className="mt-1 text-sm text-fg-muted">{unavailable ? plan.unavailable_reason : plan.description}</p>
                  {plan.source === "inspect_inspired" && <p className="mt-2 text-xs text-fg-muted">Inspect-inspired · OMA-native scope</p>}
                </button>;
              })}
            </div>
          </section>

          {selectedPlan && <section className="rounded-lg border border-border bg-bg-surface p-4">
            <h3 className="text-sm font-semibold text-fg">4. Planned coverage</h3>
            <p className="mt-1 text-sm text-fg-muted">Cases are selected from the versioned evaluation catalog. Fixture-dependent checks are shown separately and are not silently treated as coverage.</p>
            <ul className="mt-3 space-y-2 text-sm">
              {(selectedPlan.cases ?? []).map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 px-3 py-2">
                <span className="text-fg"><span className="font-medium">{item.capability}</span> · {item.difficulty} · {item.trials} trial{item.trials === 1 ? "" : "s"}</span>
                <span className={`text-xs ${item.fixture === "none" ? "text-success" : "text-warning"}`}>{item.fixture === "none" ? "included" : "fixture required"}</span>
              </li>)}
            </ul>
            {(selectedPlan.coverage ?? []).filter((item) => item.status === "missing_test_fixture").map((item) => <p key={item.capability} className="mt-2 text-xs text-warning">Not executed: {item.capability}. {item.reason}</p>)}
          </section>}

          {context.live_mcp_candidates.length > 0 && <section className="rounded-lg border border-border bg-bg-surface p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-fg">Optional live read-only MCP scenario</h3>
                <p className="mt-1 text-sm text-fg-muted">Choose the real, explicitly allow-listed MCP tools this scenario may use. The Agent may choose any valid path; only calls it actually makes are health-checked.</p>
              </div>
              <input aria-label="Enable live MCP evaluation" type="checkbox" checked={liveMcpEnabled} onChange={(event) => setLiveMcpEnabled(event.target.checked)} />
            </div>
            {liveMcpEnabled && <div className="mt-3 grid gap-3">
              <div className="flex items-center justify-between"><span className="text-sm font-medium text-fg">Allowed MCP tools · {selectedLiveMcps.length} selected</span><span className="flex gap-3 text-xs"><button type="button" className="text-brand hover:underline" onClick={() => setLiveMcpTools(Object.fromEntries(context.live_mcp_candidates.map((candidate) => [`${candidate.server_name}/${candidate.tool_name}`, true]))) }>Select all</button><button type="button" className="text-fg-muted hover:underline" onClick={() => setLiveMcpTools({})}>Select none</button></span></div>
              <div className="grid gap-1 rounded-md border border-border p-2">
                {context.live_mcp_candidates.map((candidate) => {
                  const key = `${candidate.server_name}/${candidate.tool_name}`;
                  const selected = !!liveMcpTools[key];
                  return <label key={key} className="flex items-center gap-2 rounded px-1 py-1 text-sm text-fg hover:bg-bg"><input type="checkbox" checked={selected} onChange={(event) => setLiveMcpTools((current) => ({ ...current, [key]: event.target.checked }))} />{candidate.server_name} · {candidate.tool_name}</label>;
                })}
              </div>
              <div className="grid gap-2 rounded-md border border-border p-3"><p className="text-sm text-fg-muted">Bind one Vault to each selected MCP Server. All selected tools from that Server share its authentication context. OMA mounts the deduplicated Vault set on the trial Session; credentials remain proxy-injected and are never exposed to the task.</p>{selectedMcpServers.map((serverName) => <label key={serverName} className="grid gap-1 text-sm text-fg">Vault for MCP Server: {serverName}<select aria-label={`Vault for MCP Server ${serverName}`} value={liveMcpServerVaultIds[serverName] ?? ""} onChange={(event) => setLiveMcpServerVaultIds((current) => ({ ...current, [serverName]: event.target.value }))} className="h-9 rounded-md border border-border bg-bg px-2 text-sm"><option value="">Bind a Vault…</option>{(vaultsRes?.data ?? []).filter((vault) => vault.status !== "archived").map((vault) => <option key={vault.id} value={vault.id}>{vault.name} · {vault.id}</option>)}</select></label>)}{selectedLiveMcps.length > 0 && (vaultsRes?.data ?? []).length === 0 && <p className="text-xs text-warning">No active Vault is available. Create a Vault with credentials for the selected MCP service before launching.</p>}<label className="grid gap-1 text-sm text-fg">Scenario prompt<textarea value={liveMcpPrompt} onChange={(event) => setLiveMcpPrompt(event.target.value)} placeholder="For example: look up an item, then use its owner ID to retrieve the owner profile, and report the owner name." className="min-h-20 rounded-md border border-border bg-bg p-2 text-sm" /></label><label className="grid gap-1 text-sm text-fg">Final-answer contains <span className="text-fg-muted">(optional)</span><input value={liveMcpMarker} onChange={(event) => setLiveMcpMarker(event.target.value)} placeholder="Use only a stable value you expect in the Agent’s final answer" className="h-9 rounded-md border border-border bg-bg px-2 text-sm" /></label></div>
              <p className="text-xs text-fg-muted">At least one selected tool must complete successfully. Unused selected tools do not fail the scenario.</p>
              <label className="flex items-start gap-2 text-sm text-fg"><input type="checkbox" checked={liveMcpApproved} onChange={(event) => setLiveMcpApproved(event.target.checked)} /><span>I confirm these selected tools are safe for a limited read-only evaluation and may call the live service.</span></label>
            </div>}
          </section>}

          <section className={`rounded-lg border p-3 ${context.preflight.status === "blocked" ? "border-danger/30 bg-danger-subtle" : "border-warning/30 bg-warning-subtle/40"}`}>
            <h3 className="text-sm font-medium text-fg">Preflight: {context.preflight.status === "blocked" ? "blocked" : "diagnostic evaluation"}</h3>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-fg-muted">{context.preflight.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
          </section>
        </>}
      </div>
    </Modal>
  );
}
