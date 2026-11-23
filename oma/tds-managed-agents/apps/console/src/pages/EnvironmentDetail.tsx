import { useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";
import { useWorkspaceRole } from "../hooks/useWorkspaceRole";
import { Button } from "@/components/ui/button";
import { Select, SelectOption } from "../components/Select";
import { toast } from "sonner";
import { copyText as copyToClipboard } from "../lib/clipboard";
import { Page } from "../components/Page";
import { Field } from "../components/Field";
import {
  runtimeCapabilitiesPresentation,
  selectRuntimeReportingWorker,
  type RuntimeNetworkingPolicy,
} from "./environment-runtime-capabilities";
import { sandboxProfileForImage } from "./sandbox-profile";
import type {
  EnvironmentWorkerKey,
  MintedEnvironmentWorkerKey,
} from "../lib/environment-types";

// =================================================================
// Types
// =================================================================

/** Package managers exposed in the UI dropdown.
 *  NOTE: `gem` exists in the schema but is intentionally omitted —
 *  OMA's sandbox-base doesn't have ruby installed yet. If the env
 *  already carries gem packages we round-trip them on save so we
 *  don't silently drop user data. */
const MANAGERS = ["apt", "cargo", "go", "npm", "pip"] as const;
type Manager = (typeof MANAGERS)[number];
const ALL_MANAGERS = [...MANAGERS, "gem"] as const;
type AnyManager = (typeof ALL_MANAGERS)[number];

type NetworkingConfig = RuntimeNetworkingPolicy & { type: "unrestricted" | "limited" };

interface EnvConfigBlock {
  type: string;
  kind?: "built_in" | "self_hosted" | "dedicated";
  default?: boolean;
  sandbox?: {
    provider?: string;
    image?: string;
    policy?: string;
    runner?: string;
  };
  packages?: Partial<Record<AnyManager, string[]>>;
  networking?: NetworkingConfig;
  dockerfile?: string;
}

interface Env {
  id: string;
  name: string;
  description?: string;
  config: EnvConfigBlock;
  status?: "building" | "ready" | "error";
  build_error?: string;
  metadata?: Record<string, unknown>;
  image_strategy?: "base_snapshot" | "dockerfile";
  created_at: string;
  updated_at?: string;
  archived_at?: string;
}

interface EnvironmentDetailLocationState {
  createdWorkerKey?: MintedEnvironmentWorkerKey;
}

interface EnvironmentWorker {
  worker_id: string;
  first_seen_at: string;
  last_seen_at: string;
  last_poll_at: string | null;
  last_work_id: string | null;
  work_types: string[];
  status: "online" | "stale";
  age_ms?: number;
  stale_after_ms?: number;
  server_now_at?: string;
  source_address?: string | null;
  user_agent?: string | null;
  capability_fingerprint?: string | null;
  capabilities?: Record<string, unknown> | null;
}

interface RuntimeCapabilityBinding {
  provider: string;
  capability_fingerprint: string;
  capabilities: Record<string, unknown>;
}

// Local editor row shapes — packages and metadata both use ordered
// row arrays so the UI keeps a stable visual position while editing,
// rather than reshuffling whenever the underlying object's key order
// changes during normalize-on-save.
interface PackageRow {
  manager: Manager;
  /** Space-separated package specs, e.g. `pandas numpy==2.0` */
  packages: string;
}
interface MetadataRow {
  key: string;
  value: string;
}

// =================================================================
// Page
// =================================================================

export function EnvironmentDetail() {
  const { canConfigure } = useWorkspaceRole();
  const { id } = useParams<{ id: string }>();
  const { api } = useApi();
  const nav = useNavigate();
  const location = useLocation();
  const navigatedWorkerKey = (location.state as EnvironmentDetailLocationState | null)
    ?.createdWorkerKey;

  const [env, setEnv] = useState<Env | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Editable form state (kept separate from `env` so Cancel can revert
  // without re-fetching, and so we can diff to detect "dirty" later if
  // we ever want to show an unsaved-changes guard).
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [networking, setNetworking] = useState<NetworkingConfig>({
    type: "unrestricted",
    allow_mcp_servers: false,
    allow_package_managers: false,
    allowed_hosts: [],
  });
  const [allowedHostsText, setAllowedHostsText] = useState("");
  const [packageRows, setPackageRows] = useState<PackageRow[]>([]);
  const [metadataRows, setMetadataRows] = useState<MetadataRow[]>([]);
  const [createdWorkerKey, setCreatedWorkerKey] = useState<MintedEnvironmentWorkerKey | null>(
    () => navigatedWorkerKey?.environment_id === id ? (navigatedWorkerKey ?? null) : null,
  );
  const [creatingWorkerKey, setCreatingWorkerKey] = useState(false);
  // `gem` packages aren't editable (no UI row) — preserved verbatim
  // so save doesn't silently strip them.
  const [preservedGem, setPreservedGem] = useState<string[] | undefined>(undefined);

  // Initial load via TQ. Re-renders when the cache is populated; the
  // applyEnv side-effect below seeds the editable form state once per
  // fetched payload (id changes between renders → form re-seeds).
  const { data: fetchedEnv, error: fetchError } = useApiQuery<Env>(
    id ? `/v1/environments/${id}` : null,
  );
  const {
    data: workerKeysResponse,
    refetch: refetchWorkerKeys,
  } = useApiQuery<{ data: EnvironmentWorkerKey[] }>(
    id && canConfigure ? `/v1/environments/${id}/worker_keys` : null,
  );
  const workerKeys = workerKeysResponse?.data ?? [];
  const {
    data: workersResponse,
    refetch: refetchWorkers,
  } = useApiQuery<{ data: EnvironmentWorker[] }>(
    id && canConfigure ? `/v1/environments/${id}/workers` : null,
    undefined,
    { refetchInterval: 10_000 },
  );
  const { data: runtimeCapabilitiesResponse } = useApiQuery<{
    data: RuntimeCapabilityBinding | null;
  }>(id && canConfigure ? `/v1/environments/${id}/runtime_capabilities` : null);
  const { data: dnsStatus } = useApiQuery<{ data: {
    applies_to_environment: boolean; enabled: boolean;
    active: { profile_id: string; revision: string; deployment_id: string } | null;
    last_organization_check_at: string | null;
  } }>(id && canConfigure ? `/v1/environments/${id}/dns_status` : null, undefined, { refetchInterval: 10_000 });
  const workers = workersResponse?.data ?? [];
  const runtimeBinding = runtimeCapabilitiesResponse?.data ?? null;
  const capabilityFingerprints = [
    ...new Set(workers.map((worker) => worker.capability_fingerprint).filter(Boolean)),
  ];
  const reportingWorker = selectRuntimeReportingWorker(
    runtimeBinding
      ? workers.filter(
        (worker) => worker.capability_fingerprint === runtimeBinding.capability_fingerprint,
      )
      : [],
  );
  const runtimeCapabilities = runtimeCapabilitiesPresentation({
    workerStatus: reportingWorker?.status ?? "stale",
    capabilities: runtimeBinding?.capabilities,
    networking: env?.config?.networking,
  });
  const sandboxProfile = sandboxProfileForImage(
    typeof runtimeBinding?.capabilities.opensandbox_image === "string"
      ? runtimeBinding.capabilities.opensandbox_image
      : typeof runtimeBinding?.capabilities.openshell_image === "string"
      ? runtimeBinding.capabilities.openshell_image
      : undefined,
  );

  useEffect(() => {
    if (fetchedEnv) applyEnv(fetchedEnv);
    // applyEnv only depends on `fetchedEnv` (it's a closure over the
    // setters which are stable from useState). Disabled the lint rule
    // because pulling applyEnv into deps would require memoizing every
    // setter chain — simpler to keep this an "on data arrival" effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchedEnv]);
  useEffect(() => {
    if (fetchError) {
      setLoadError(fetchError instanceof Error ? fetchError.message : "load failed");
    }
  }, [fetchError]);
  useEffect(() => {
    if (!navigatedWorkerKey) return;
    // Keep the one-time secret in component memory, not browser history.
    nav(location.pathname, { replace: true, state: null });
  }, [location.pathname, nav, navigatedWorkerKey]);
  useEffect(() => {
    setCreatedWorkerKey((current) => current?.environment_id === id ? current : null);
  }, [id]);

  function applyEnv(e: Env) {
    setEnv(e);
    setName(e.name);
    setDescription(e.description ?? "");

    const net: NetworkingConfig = e.config?.networking ?? { type: "unrestricted" };
    setNetworking({
      type: net.type ?? "unrestricted",
      allow_mcp_servers: !!net.allow_mcp_servers,
      allow_package_managers: !!net.allow_package_managers,
      allowed_hosts: net.allowed_hosts ?? [],
    });
    setAllowedHostsText((net.allowed_hosts ?? []).join(", "));

    setPackageRows(packagesToRows(e.config?.packages));
    setPreservedGem(e.config?.packages?.gem);

    setMetadataRows(metadataToRows(e.metadata));
  }

  async function save() {
    if (!id || !env) return;
    setSaving(true);
    try {
      const config: EnvConfigBlock = {
        // Preserve type ("cloud") and any dockerfile field — we don't expose
        // dockerfile in MVP UI, so it must round-trip untouched.
        type: env.config.type,
        ...(env.config.kind !== undefined ? { kind: env.config.kind } : {}),
        ...(env.config.default !== undefined ? { default: env.config.default } : {}),
        ...(env.config.sandbox !== undefined ? { sandbox: env.config.sandbox } : {}),
        ...(env.config.dockerfile !== undefined ? { dockerfile: env.config.dockerfile } : {}),
        packages: rowsToPackages(packageRows, preservedGem),
        networking: buildNetworking(networking, allowedHostsText),
      };

      const body = {
        name: name.trim(),
        description: description.trim() || undefined,
        config,
        // metadata isn't currently parsed by the PUT route — sent here so
        // the field is present once the backend wires it up. No-op today.
        metadata: rowsToMetadata(metadataRows),
      };

      const updated = await api<Env>(`/v1/environments/${id}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      applyEnv(updated);
      toast.success("Environment saved");
    } catch (err) {
      // useApi already toasts the underlying error; no duplicate here.
      void err;
    } finally {
      setSaving(false);
    }
  }

  function cancel() {
    nav("/environments");
  }

  async function generateWorkerKey() {
    if (!id || !env) return;
    setCreatingWorkerKey(true);
    try {
      const key = await api<MintedEnvironmentWorkerKey>(
        `/v1/environments/${id}/worker_keys`,
        {
          method: "POST",
          body: JSON.stringify({ name: `${env.name || "sandbox"} worker` }),
        },
      );
      setCreatedWorkerKey(key);
      await refetchWorkerKeys();
      toast.success("Environment key generated");
    } catch (err) {
      void err;
    } finally {
      setCreatingWorkerKey(false);
    }
  }

  async function revokeWorkerKey(key: EnvironmentWorkerKey) {
    if (!id) return;
    if (!confirm(`Revoke environment key ${key.name}? Workers using it will stop polling.`)) {
      return;
    }
    await api(`/v1/environments/${id}/worker_keys/${key.id}`, { method: "DELETE" });
    if (createdWorkerKey?.id === key.id) setCreatedWorkerKey(null);
    await refetchWorkerKeys();
    toast.success("Environment key revoked");
  }

  async function removeWorker(worker: EnvironmentWorker) {
    if (!id) return;
    if (
      worker.status === "online" &&
      !confirm(
        `Remove worker entry ${worker.worker_id}? If the worker is still running, it will reappear on the next poll.`,
      )
    ) {
      return;
    }
    await api(`/v1/environments/${id}/workers/${encodeURIComponent(worker.worker_id)}`, {
      method: "DELETE",
    });
    const refreshed = await refetchWorkers();
    const stillPresent = refreshed.data?.data?.some(
      (next) => next.worker_id === worker.worker_id,
    );
    if (stillPresent) {
      toast.warning(
        "Worker entry was removed but reappeared after polling. A worker with this id is still active or polling again.",
      );
      return;
    }
    toast.success("Worker entry removed");
  }

  async function resetRuntimeBinding() {
    if (!id) return;
    if (!confirm("Reset this environment's runtime binding? Stop any old worker first, then restart only the worker with the intended image and work directory.")) return;
    await api(`/v1/environments/${id}/runtime_binding`, { method: "DELETE" });
    toast.success("Runtime binding reset. The next worker poll will bind its current capabilities.");
    await refetchWorkers();
  }

  if (loadError) {
    return (
      <div className="flex-1 p-8">
        <div className="bg-danger-subtle border border-danger/30 rounded-lg p-4 text-danger text-sm">
          {loadError}
        </div>
      </div>
    );
  }
  if (!env) {
    return <div className="flex-1 p-8 text-fg-muted">Loading...</div>;
  }
  if (!canConfigure) {
    return <Page><h1 className="text-xl font-semibold">{env.name}</h1>
      <p className="font-mono text-sm text-fg-muted">{env.id}</p>
      <p className="text-sm text-fg-muted">Environment configuration requires a workspace administrator.</p>
    </Page>;
  }
  if (env.config.type === "local_subprocess" && env.config.kind === "built_in") {
    return (
      <Page>
        <div className="max-w-3xl space-y-5">
          <Button variant="ghost" onClick={() => nav("/environments")}>Back to environments</Button>
          <section className="rounded-lg border border-border bg-bg p-6">
            <span className="text-[11px] font-medium uppercase tracking-wider text-warning">OMA managed</span>
            <h1 className="mt-2 font-display text-2xl font-semibold text-fg">Quick Start execution</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-fg-muted">
              This built-in environment runs OMA&apos;s local subprocess for evaluation and trusted development.
              It has no sandbox worker, environment keys, or editable settings.
            </p>
            <div className="mt-5 rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning">
              Use a self-hosted isolated environment for OpenShell or OpenSandbox workloads.
            </div>
          </section>
        </div>
      </Page>
    );
  }

  return (
    <Page>
      <div className="max-w-5xl space-y-6">
        {/* Header: name input + hosting badge + status */}
        <section className="space-y-3">
          <h1 className="sr-only">{env.name || "Environment"}</h1>
          <div className="flex items-center gap-3 flex-wrap">
            <label className="sr-only" htmlFor="env-name">Environment name</label>
            <input
              id="env-name"
              value={name}
              onChange={(e) => setName(e.target.value.slice(0, 50))}
              className="border border-border rounded-md px-3 py-2 min-h-11 sm:min-h-0 text-sm bg-bg text-fg outline-none focus:border-brand transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] w-full sm:w-72"
              placeholder="environment name"
            />
            <span className="text-[11px] px-2 py-0.5 rounded border border-border bg-bg-surface text-fg-muted font-medium uppercase tracking-wider">
              {formatEnvironmentType(env.config.kind, env.config.type)}
            </span>
            <span className="text-fg-subtle" aria-hidden="true">
              <GlobeIcon />
            </span>
            {/* Status chip + build_error banner removed — env is stateless
                post setup-on-warmup migration; status is always "ready"
                (and the field is no longer surfaced on the wire). Package
                install errors surface on the first session that uses the
                env, not at env-creation time. */}
          </div>

          <div>
            <label className="block text-[13px] font-medium text-fg mb-1.5" htmlFor="env-description">
              Description
            </label>
            <textarea
              id="env-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="w-full border border-border rounded-md px-3 py-2 text-[13px] bg-bg text-fg outline-none focus:border-brand transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] placeholder:text-fg-subtle resize-y"
              placeholder="What is this environment for?"
            />
          </div>
        </section>

        <section className="rounded-lg border border-border bg-bg p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-fg">Sandbox profile</h2>
              <p className="mt-1 text-[13px] text-fg-muted">
                Read-only image resources for choosing this environment. This never contacts or changes a live sandbox.
              </p>
            </div>
            <span className={`shrink-0 text-[11px] px-2 py-0.5 rounded border ${
              runtimeCapabilities.state === "available"
                ? "border-success/30 bg-success-subtle text-success"
                : runtimeCapabilities.state === "stale"
                ? "border-warning/30 bg-warning-subtle text-warning"
                : "border-border bg-bg-surface text-fg-muted"
            }`}>
              {runtimeCapabilities.state === "available" ? "reported" : runtimeCapabilities.state}
            </span>
          </div>
          {runtimeCapabilities.state === "unknown" ? (
            <p className="mt-4 text-[13px] text-fg-subtle">
              No current runtime capability report is available. Start or reconnect an environment worker to populate this summary.
            </p>
          ) : (
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {sandboxProfile && (
                <>
                  <CapabilityGroup title={sandboxProfile.name} entries={[
                    ["Execution user", sandboxProfile.executionUser],
                    ["Filesystem", sandboxProfile.filesystem],
                  ]} />
                  <CapabilityGroup title="Interfaces" entries={sandboxProfile.interfaces.map((value) => [value, "Available"])} />
                  <CapabilityGroup title="Preconfigured services" entries={sandboxProfile.services.map((value) => [value, "Available"])} />
                </>
              )}
              <CapabilityGroup title="Runtime" entries={runtimeCapabilities.identity} />
              <CapabilityGroup title="Filesystem" entries={runtimeCapabilities.access} />
              <CapabilityGroup title="Declared policy" entries={runtimeCapabilities.policy} />
              {dnsStatus?.data.applies_to_environment && <CapabilityGroup title="Enterprise DNS (inherited)" entries={[
                ["Requirement", dnsStatus.data.enabled ? "Enabled" : "Not required"],
                ["Active configuration", dnsStatus.data.active ? `${dnsStatus.data.active.profile_id} (${dnsStatus.data.active.revision})` : "Not confirmed"],
                ["Deployment", dnsStatus.data.active?.deployment_id ?? "Unknown"],
                ["Last organization check", dnsStatus.data.last_organization_check_at ? new Date(dnsStatus.data.last_organization_check_at).toLocaleString() : "No recorded check"],
              ]} />}
              {runtimeCapabilities.image && (
                <>
                  <CapabilityGroup title="Languages and runtimes" entries={runtimeCapabilities.image.runtimes.map((value) => [value, "Declared"])} />
                  <CapabilityGroup title="Tools and libraries" entries={runtimeCapabilities.image.tools.map((value) => [value, "Declared"])} />
                  <CapabilityGroup title="Browser" entries={runtimeCapabilities.image.browser.map((value) => [value, "Declared"])} />
                  <CapabilityGroup title="Files and archives" entries={runtimeCapabilities.image.file_formats.map((value) => [value, "Declared"])} />
                  <CapabilityGroup title="Network clients" entries={runtimeCapabilities.image.network_clients.map((value) => [value, "Declared"])} />
                  <CapabilityGroup title="Suitable tasks" entries={runtimeCapabilities.image.intended_use.map((value) => [value, "Declared"])} />
                  <CapabilityGroup title="Limits" entries={runtimeCapabilities.image.limitations.map((value) => [value, "Declared"])} />
                </>
              )}
            </div>
          )}
          {runtimeCapabilities.state === "stale" && (
            <p className="mt-4 text-[13px] text-warning">
              This report is stale. It may no longer match the sandbox worker&apos;s current runtime.
            </p>
          )}
          {reportingWorker && (
            <p className="mt-4 text-[11px] text-fg-subtle">
              Reported by {reportingWorker.worker_id} · last seen {new Date(reportingWorker.last_seen_at).toLocaleString()}
            </p>
          )}
          {runtimeBinding && (
            <p className="mt-1 text-[11px] text-fg-subtle font-mono">
              Capability {shortFingerprint(runtimeBinding.capability_fingerprint)}
            </p>
          )}
        </section>

        {/* Environment worker keys */}
        <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <SectionCard
            title="Environment keys"
            subtitle="Let a sandbox worker on your infrastructure connect to this environment and pull jobs. Generate one per host so access can be revoked individually."
            action={
              <Button
                size="sm"
                onClick={generateWorkerKey}
                loading={creatingWorkerKey}
                loadingLabel="Generating…"
              >
                Generate environment key
              </Button>
            }
          >
            <div className="space-y-4">
              {createdWorkerKey && (
                <div className="rounded-lg border border-brand/30 bg-brand-subtle/40 p-3 space-y-3">
                  <div>
                    <p className="text-[13px] font-medium text-fg">Copy this key now</p>
                    <p className="text-[12px] text-fg-muted">
                      The full environment key is only shown once. Existing keys only show their prefix.
                    </p>
                  </div>
                  <div className="rounded-md border border-border bg-bg p-3">
                    <code className="block break-all text-[12px] font-mono text-fg select-all">
                      {createdWorkerKey.key}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(createdWorkerKey.key)}
                    className="text-[13px] text-brand hover:underline"
                  >
                    Copy key
                  </button>
                </div>
              )}

              {workerKeys.length === 0 ? (
                <p className="text-[13px] text-fg-subtle italic">
                  No environment keys yet.
                </p>
              ) : (
                <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
                  {workerKeys.map((key) => (
                    <div
                      key={key.id}
                      className="flex items-center justify-between gap-3 px-3 py-2 bg-bg"
                    >
                      <div className="min-w-0">
                        <p className="text-[13px] font-medium text-fg truncate">{key.name}</p>
                        <p className="text-[12px] text-fg-subtle font-mono">
                          {key.prefix}… · {new Date(key.created_at).toLocaleString()}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void revokeWorkerKey(key)}
                      >
                        Revoke
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-4 border-t border-border">
                  <div className="flex items-center justify-between gap-3 mb-2">
                  <div>
                    <p className="text-[13px] font-medium text-fg">Connected workers</p>
                    <p className="text-[12px] text-fg-muted">
                      Workers appear here after they successfully poll this environment.
                    </p>
                    {capabilityFingerprints.length > 1 && (
                      <div className="mt-3 rounded-lg border border-warning/30 bg-warning-subtle px-3 py-2 text-[13px] text-warning">
                        Mixed worker capabilities detected. For HA, workers in the same environment should use the same provider, image, policy, gateway, and runner.
                      </div>
                    )}
                    </div>
                    <Button variant="outline" size="sm" onClick={() => void resetRuntimeBinding()}>
                      Reset runtime binding
                    </Button>
                  </div>
                {workers.length === 0 ? (
                  <p className="text-[13px] text-fg-subtle italic">
                    No workers have polled this environment yet.
                  </p>
                ) : (
                  <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
                    {workers.map((worker) => (
                      <div
                        key={worker.worker_id}
                        className="px-3 py-2 bg-bg space-y-1"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-[13px] font-medium text-fg truncate font-mono">
                            {worker.worker_id}
                          </p>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={`text-[11px] px-2 py-0.5 rounded border ${
                              worker.status === "online"
                                ? "border-success/30 bg-success-subtle text-success"
                                : "border-border bg-bg-surface text-fg-muted"
                            }`}>
                              {worker.status}
                            </span>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void removeWorker(worker)}
                            >
                              Remove
                            </Button>
                          </div>
                        </div>
                        <p className="text-[12px] text-fg-subtle">
                          Last seen {new Date(worker.last_seen_at).toLocaleString()}
                          {typeof worker.age_ms === "number" ? ` (${formatWorkerAge(worker.age_ms)} ago)` : ""}
                          {worker.last_work_id ? ` · last work ${worker.last_work_id}` : ""}
                        </p>
                        {worker.server_now_at && (
                          <p className="text-[11px] text-fg-subtle">
                            Server now {new Date(worker.server_now_at).toLocaleString()}
                            {typeof worker.stale_after_ms === "number"
                              ? ` · stale after ${formatWorkerAge(worker.stale_after_ms)}`
                              : ""}
                          </p>
                        )}
                        {(worker.source_address || worker.user_agent) && (
                          <p className="text-[11px] text-fg-subtle break-all">
                            Source {worker.source_address ?? "unknown"}
                            {worker.user_agent ? ` · ${worker.user_agent}` : ""}
                          </p>
                        )}
                        {worker.capability_fingerprint && (
                          <p className="text-[11px] text-fg-subtle break-all">
                            Capability {shortFingerprint(worker.capability_fingerprint)}
                            {formatWorkerCapabilities(worker.capabilities)
                              ? ` · ${formatWorkerCapabilities(worker.capabilities)}`
                              : ""}
                          </p>
                        )}
                        {worker.work_types.length > 0 && (
                          <p className="text-[11px] text-fg-subtle font-mono break-all">
                            {worker.work_types.join(", ")}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </SectionCard>

          <SectionCard
            title="Set up self-hosted worker"
            subtitle="Run this on the host that owns the sandbox runtime."
          >
            <ol className="space-y-3 text-[13px] text-fg-muted">
              <li>
                <span className="font-medium text-fg">1. Generate an environment key</span>
                <p>Use one key per sandbox-worker host.</p>
              </li>
              <li>
                <span className="font-medium text-fg">2. Export worker environment</span>
                <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-bg p-3 text-[11px] text-fg">
{`export OMA_BASE_URL="${window.location.origin}"
export OMA_ENVIRONMENT_ID="${env.id}"
export OMA_ENVIRONMENT_KEY="${createdWorkerKey?.key ?? "oma_env_..."}"`}
                </pre>
              </li>
              <li>
                <span className="font-medium text-fg">3. Start sandbox-worker</span>
                <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-bg p-3 text-[11px] text-fg">
{`pnpm --filter @open-managed-agents/sandbox-worker start`}
                </pre>
              </li>
            </ol>
          </SectionCard>
        </section>

        {/* Networking */}
        <SectionCard
          title="Networking"
          subtitle="Configure network access policies for sandboxes built from this environment."
        >
          <div className="space-y-4">
            <Field label="Type">
              <div className="w-48">
                <Select
                  value={networking.type}
                  onValueChange={(v) =>
                    setNetworking({
                      ...networking,
                      type: v as NetworkingConfig["type"],
                    })
                  }
                >
                  <SelectOption value="unrestricted">Unrestricted</SelectOption>
                  <SelectOption value="limited">Limited</SelectOption>
                </Select>
              </div>
            </Field>

            <Toggle
              label="Allow MCP server network access"
              checked={!!networking.allow_mcp_servers}
              onChange={(v) =>
                setNetworking({ ...networking, allow_mcp_servers: v })
              }
            />
            <Toggle
              label="Allow package manager network access"
              checked={!!networking.allow_package_managers}
              onChange={(v) =>
                setNetworking({ ...networking, allow_package_managers: v })
              }
            />

            {networking.type === "limited" && (
              <Field
                label="Allowed Hosts"
                hint="Comma-separated hostnames (e.g. www.example1.com, api.example2.com)"
              >
                <textarea
                  value={allowedHostsText}
                  onChange={(e) => setAllowedHostsText(e.target.value)}
                  rows={2}
                  className="w-full border border-border rounded-md px-3 py-2 text-[13px] bg-bg text-fg outline-none focus:border-brand transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] placeholder:text-fg-subtle resize-y"
                  placeholder="www.example1.com, www.example2.com"
                />
              </Field>
            )}
          </div>
        </SectionCard>

        {/* Packages */}
        <SectionCard
          title="Packages"
          subtitle="Specify packages and their versions to install when sandboxes are built."
          action={
            <IconButton
              label="Add package row"
              onClick={() =>
                setPackageRows((rows) => [...rows, { manager: "pip", packages: "" }])
              }
            >
              <PlusIcon />
            </IconButton>
          }
        >
          {packageRows.length === 0 ? (
            <p className="text-[13px] text-fg-subtle italic">
              No packages configured.
            </p>
          ) : (
            <div className="space-y-2">
              {packageRows.map((row, i) => (
                <div key={i} className="flex items-center gap-2">
                  <div className="w-24 shrink-0">
                    <Select
                      value={row.manager}
                      onValueChange={(v) =>
                        setPackageRows((rows) =>
                          rows.map((r, j) =>
                            j === i ? { ...r, manager: v as Manager } : r,
                          ),
                        )
                      }
                    >
                      {MANAGERS.map((m) => (
                        <SelectOption key={m} value={m}>{m}</SelectOption>
                      ))}
                    </Select>
                  </div>
                  <input
                    value={row.packages}
                    onChange={(e) =>
                      setPackageRows((rows) =>
                        rows.map((r, j) =>
                          j === i ? { ...r, packages: e.target.value } : r,
                        ),
                      )
                    }
                    placeholder="package package==1.0.0"
                    className="flex-1 min-w-0 border border-border rounded-md px-3 py-2 text-[13px] bg-bg text-fg outline-none focus:border-brand transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] placeholder:text-fg-subtle font-mono"
                  />
                  <IconButton
                    label="Remove package row"
                    onClick={() =>
                      setPackageRows((rows) => rows.filter((_, j) => j !== i))
                    }
                  >
                    <TrashIcon />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
          {preservedGem && preservedGem.length > 0 && (
            <p className="text-[12px] text-fg-subtle mt-3 pt-3 border-t border-border">
              {preservedGem.length} legacy gem package(s) preserved (not editable
              — Ruby is not in sandbox-base yet).
            </p>
          )}
        </SectionCard>

        {/* Metadata */}
        <SectionCard
          title="Metadata"
          subtitle="Add custom key-value pairs to tag this environment."
          action={
            <IconButton
              label="Add metadata row"
              onClick={() =>
                setMetadataRows((rows) => [...rows, { key: "", value: "" }])
              }
            >
              <PlusIcon />
            </IconButton>
          }
        >
          {metadataRows.length === 0 ? (
            <p className="text-[13px] text-fg-subtle italic">No metadata.</p>
          ) : (
            <div className="space-y-2">
              {metadataRows.map((row, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input
                    value={row.key}
                    onChange={(e) =>
                      setMetadataRows((rows) =>
                        rows.map((r, j) =>
                          j === i ? { ...r, key: e.target.value } : r,
                        ),
                      )
                    }
                    placeholder="client_key"
                    className="flex-1 min-w-0 border border-border rounded-md px-3 py-2 text-[13px] bg-bg text-fg outline-none focus:border-brand transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] placeholder:text-fg-subtle font-mono"
                  />
                  <input
                    value={row.value}
                    onChange={(e) =>
                      setMetadataRows((rows) =>
                        rows.map((r, j) =>
                          j === i ? { ...r, value: e.target.value } : r,
                        ),
                      )
                    }
                    placeholder="Value"
                    className="flex-1 min-w-0 border border-border rounded-md px-3 py-2 text-[13px] bg-bg text-fg outline-none focus:border-brand transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] placeholder:text-fg-subtle"
                  />
                  <IconButton
                    label="Remove metadata row"
                    onClick={() =>
                      setMetadataRows((rows) => rows.filter((_, j) => j !== i))
                    }
                  >
                    <TrashIcon />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        {/* Footer actions */}
        <div className="flex items-center gap-3 pt-2">
          <Button onClick={save} loading={saving} disabled={!name.trim()}>
            Save changes
          </Button>
          <Button variant="ghost" onClick={cancel} disabled={saving}>
            Cancel
          </Button>
          <span className="text-xs text-fg-subtle ml-auto font-mono">
            {env.id}
          </span>
        </div>
      </div>
    </Page>
  );
}

// =================================================================
// Section / form primitives
// =================================================================

function SectionCard({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="border border-border rounded-lg bg-bg-surface/30">
      <header className="px-4 py-3 border-b border-border flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold text-fg">{title}</h2>
          {subtitle && (
            <p className="text-[12px] text-fg-muted mt-0.5">{subtitle}</p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </header>
      <div className="px-4 py-4">{children}</div>
    </section>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-4 min-h-11 sm:min-h-0 cursor-pointer">
      <span className="text-[13px] text-fg">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none ${
          checked ? "bg-brand" : "bg-bg-surface border border-border"
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-bg shadow transition-transform ${
            checked ? "translate-x-5" : "translate-x-0.5"
          }`}
        />
      </button>
    </label>
  );
}

function IconButton({
  children,
  onClick,
  label,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-0 sm:min-h-0 p-1.5 rounded-md text-fg-subtle hover:text-fg hover:bg-bg-surface transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
    >
      {children}
    </button>
  );
}

// =================================================================
// Icons
// =================================================================

function PlusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1.5 14a2 2 0 0 1-2 1.8h-7A2 2 0 0 1 6.5 20L5 6" />
      <path d="M10 11v6M14 11v6" />
      <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18" />
    </svg>
  );
}

// =================================================================
// Pure helpers — kept module-level so they can be unit-tested without
// pulling React in. They handle the schema <-> editor-row mapping for
// packages and metadata.
// =================================================================

function packagesToRows(
  packages: Partial<Record<AnyManager, string[]>> | undefined,
): PackageRow[] {
  if (!packages) return [];
  const rows: PackageRow[] = [];
  for (const m of MANAGERS) {
    const list = packages[m];
    if (list && list.length > 0) {
      rows.push({ manager: m, packages: list.join(" ") });
    }
  }
  return rows;
}

function rowsToPackages(
  rows: PackageRow[],
  preservedGem?: string[],
): Partial<Record<AnyManager, string[]>> {
  const out: Partial<Record<AnyManager, string[]>> = {};
  for (const row of rows) {
    const specs = row.packages
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (specs.length === 0) continue;
    // Multiple rows with the same manager merge — user-friendly default
    // since the UI doesn't enforce uniqueness.
    const existing = out[row.manager] ?? [];
    out[row.manager] = [...existing, ...specs];
  }
  if (preservedGem && preservedGem.length > 0) {
    out.gem = preservedGem;
  }
  return out;
}

function metadataToRows(
  metadata: Record<string, unknown> | undefined,
): MetadataRow[] {
  if (!metadata) return [];
  return Object.entries(metadata).map(([key, value]) => ({
    key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));
}

function rowsToMetadata(rows: MetadataRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (!k) continue;
    out[k] = row.value;
  }
  return out;
}

function CapabilityGroup(props: { title: string; entries: Array<[string, string]> }) {
  return (
    <div className="rounded-md border border-border bg-bg-surface p-3">
      <p className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">{props.title}</p>
      {props.entries.length === 0 ? (
        <p className="mt-2 text-[13px] text-fg-subtle">No facts reported.</p>
      ) : (
        <dl className="mt-2 space-y-1.5 text-[13px]">
          {props.entries.map(([label, value]) => (
            <div key={label} className="flex gap-2">
              <dt className="shrink-0 text-fg-muted">{label}</dt>
              <dd className="min-w-0 break-all font-mono text-fg">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function formatWorkerAge(ms: number): string {
  if (ms < 1_000) return `${ms}ms`;
  const seconds = Math.round(ms / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) return remSeconds ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function shortFingerprint(fingerprint: string): string {
  return fingerprint.length > 16
    ? `${fingerprint.slice(0, 12)}…${fingerprint.slice(-6)}`
    : fingerprint;
}

function formatWorkerCapabilities(
  capabilities: Record<string, unknown> | null | undefined,
): string {
  if (!capabilities) return "";
  const fields = [
    ["provider", capabilities.sandbox_provider],
    ["runner", capabilities.worker_runner],
    ["image", capabilities.openshell_image],
    ["image", capabilities.opensandbox_image],
    ["home", capabilities.sandbox_home_dir],
    ["workspace", capabilities.sandbox_work_dir],
    ["skills", capabilities.sandbox_skills_dir],
    ["outputs", capabilities.session_outputs_mode],
    ["memory", capabilities.memory_mount_mode],
    ["memory-path", capabilities.memory_mount_path_mode],
  ];
  return fields
    .flatMap(([label, value]) =>
      typeof value === "string" && value.trim() ? [`${label}=${value}`] : []
    )
    .join(" · ");
}

function formatEnvironmentType(kind?: string, type?: string): string {
  if (kind === "built_in") return "Built-in";
  if (kind === "self_hosted") return "Self-hosted";
  if (kind === "dedicated") return "Dedicated";
  if (type === "self_hosted" || type === "self-hosted") return "Self-hosted";
  if (type === "built_in" || type === "built-in") return "Built-in";
  if (type === "cloud") return "Cloud";
  return kind || type || "Self-hosted";
}

async function copyText(text: string): Promise<void> {
  try {
    await copyToClipboard(text);
    toast.success("Copied to clipboard");
  } catch {
    toast.error("Copy failed");
  }
}

function buildNetworking(
  net: NetworkingConfig,
  allowedHostsText: string,
): NetworkingConfig {
  const hosts = allowedHostsText
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (net.type === "unrestricted") {
    return {
      type: "unrestricted",
      allow_mcp_servers: !!net.allow_mcp_servers,
      allow_package_managers: !!net.allow_package_managers,
      // Drop allowed_hosts when unrestricted — it's meaningless and the
      // backend may complain about stale entries.
    };
  }
  return {
    type: "limited",
    allow_mcp_servers: !!net.allow_mcp_servers,
    allow_package_managers: !!net.allow_package_managers,
    allowed_hosts: hosts,
  };
}
