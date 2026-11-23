import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";
import { Skeleton } from "../components/Skeleton";

function WorkspaceReadinessPanel({
  readiness,
  loading,
  preflight,
  preflightError,
  preflightRunning,
  onNavigate,
  onRefresh,
  onRunPreflight,
}: {
  readiness: WorkspaceReadiness | null;
  loading: boolean;
  preflight: WorkspacePreflight | null;
  preflightError: string | null;
  preflightRunning: boolean;
  onNavigate: (to: string) => void;
  onRefresh: () => void;
  onRunPreflight: () => void;
}) {
  if (loading && !readiness) {
    return <Skeleton className="h-44 w-full" rounded="lg" />;
  }

  if (!readiness) {
    return (
      <section className="rounded-lg border border-danger/30 bg-danger-subtle p-5">
        <p className="font-medium text-danger">Workspace readiness could not be loaded.</p>
        <button type="button" className="mt-3 text-sm text-danger underline" onClick={onRefresh}>
          Try again
        </button>
      </section>
    );
  }

  const executionDetail = readiness.checks.execution.requires_worker
    ? `${readiness.checks.execution.compatible_workers} compatible / ${readiness.checks.execution.online_workers} online`
    : "Embedded execution";
  const checks = [
    ["Model", readiness.checks.model.status, readiness.checks.model.model_id],
    ["Environment", readiness.checks.environment.status, readiness.checks.environment.name],
    ["Execution", readiness.checks.execution.status, executionDetail],
    ["API access", readiness.checks.api_access.status, readiness.checks.api_access.required ? undefined : "Optional for Console"],
  ] as const;
  const ready = readiness.status === "ready";
  const visiblePreflight = ready ? preflight : null;

  return (
    <section className="overflow-hidden rounded-lg border border-border bg-bg">
      <div className="flex flex-col gap-4 border-b border-border p-5 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-lg font-semibold text-fg">Workspace readiness</h2>
            <span className={`rounded border px-2 py-0.5 text-[11px] font-medium uppercase tracking-wider ${
              ready
                ? "border-success/30 bg-success-subtle text-success"
                : "border-warning/30 bg-warning-subtle text-warning"
            }`}>
              {readiness.status.replace("_", " ")}
            </span>
          </div>
          <p className="mt-1 text-sm text-fg-muted">
            Configuration checks are passive. Preflight verifies the selected model and a real sandbox round trip.
          </p>
          {readiness.checks.environment.source === "deployment_builtin" && (
            <p className="mt-2 text-xs text-warning">
              Quick Start uses OMA's built-in local subprocess execution. It is intended for evaluation, not production workloads.
            </p>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-md border border-border px-3 py-2 text-[13px] font-medium text-fg hover:border-border-strong"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={onRunPreflight}
            disabled={!ready || preflightRunning}
            title={!ready ? "Resolve readiness blockers before running preflight" : undefined}
            className="rounded-md bg-brand px-3 py-2 text-[13px] font-medium text-brand-fg hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            {preflightRunning ? "Running preflight..." : "Run preflight"}
          </button>
        </div>
      </div>

      <div className="grid gap-px bg-border sm:grid-cols-2 lg:grid-cols-4">
        {checks.map(([label, status, detail]) => (
          <div key={label} className="bg-bg px-4 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-fg-muted">{label}</span>
              <span className={status === "ready" ? "text-xs text-success" : "text-xs text-warning"}>
                {status.replace("_", " ")}
              </span>
            </div>
            <p className="mt-1.5 truncate text-[12px] text-fg-subtle" title={detail}>{detail ?? "Not configured"}</p>
          </div>
        ))}
      </div>

      {(readiness.blockers.length > 0 || visiblePreflight || preflightError) && (
        <div className="space-y-2 border-t border-border p-4">
          {readiness.blockers.map((blocker) => (
            <div key={blocker.code} className="flex flex-col gap-2 rounded-md bg-warning-subtle px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[13px] text-warning">{blocker.message}</p>
              <button type="button" onClick={() => onNavigate(blocker.action.href)} className="shrink-0 text-left text-[13px] font-medium text-warning underline">
                {blocker.action.label}
              </button>
            </div>
          ))}
          {visiblePreflight && (
            <div className={`rounded-md px-3 py-2.5 ${visiblePreflight.status === "passed" ? "bg-success-subtle" : "bg-danger-subtle"}`}>
              <p className={`text-[13px] font-medium ${visiblePreflight.status === "passed" ? "text-success" : "text-danger"}`}>
                Preflight {visiblePreflight.status}: model {visiblePreflight.checks.model.status}, sandbox {visiblePreflight.checks.sandbox.status}
              </p>
              <p className="mt-1 text-[12px] text-fg-muted">
                {visiblePreflight.checks.model.detail ?? visiblePreflight.checks.model.error} / {visiblePreflight.checks.sandbox.detail ?? visiblePreflight.checks.sandbox.error}
              </p>
            </div>
          )}
          {preflightError && (
            <div className="rounded-md bg-danger-subtle px-3 py-2.5 text-[13px] text-danger">
              Preflight request failed: {preflightError}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

type ReadinessState = "not_configured" | "degraded" | "ready";
type CheckState = "ready" | "missing" | "waiting_worker" | "incompatible_worker" | "missing_environment";

interface WorkspaceReadiness {
  status: ReadinessState;
  checks: {
    model: { status: "ready" | "missing"; model_id?: string; source?: string };
    environment: {
      status: "ready" | "missing";
      source?: "workspace" | "deployment_builtin";
      environment_id?: string;
      name?: string;
    };
    execution: {
      status: CheckState;
      requires_worker: boolean;
      online_workers: number;
      compatible_workers: number;
    };
    api_access: { status: "ready" | "missing"; required: false };
    preflight: { status: "not_run" };
  };
  blockers: Array<{
    code: string;
    message: string;
    action: { label: string; href: string };
  }>;
}

interface WorkspacePreflight {
  status: "passed" | "failed";
  checks: {
    model: { status: "passed" | "failed"; detail?: string; error?: string };
    sandbox: { status: "passed" | "failed"; detail?: string; error?: string };
  };
}

export function WorkspaceSettingsHome() {
  const navigate = useNavigate();
  const { api } = useApi();
  const [preflight, setPreflight] = useState<WorkspacePreflight | null>(null);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [preflightRunning, setPreflightRunning] = useState(false);
  const readinessQuery = useApiQuery<WorkspaceReadiness>("/v1/oma/workspace/readiness", undefined, { staleTime: 15_000 });

  const runPreflight = async () => {
    if (preflightRunning) return;
    setPreflightRunning(true);
    setPreflight(null);
    setPreflightError(null);
    try {
      const result = await api<WorkspacePreflight>("/v1/oma/workspace/preflight", { method: "POST" });
      setPreflight(result);
      if (result.status === "passed") toast.success("Workspace preflight passed");
    } catch (error) {
      setPreflightError(error instanceof Error ? error.message : "Unknown error");
    } finally {
      setPreflightRunning(false);
      void readinessQuery.refetch();
    }
  };

  return (
    <main className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-6 px-5 py-8 lg:px-8">
        <header>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-brand">Workspace configuration</p>
          <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-fg">Workspace Settings</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-fg-muted">Check whether this workspace is ready to run Agents, then manage its configuration.</p>
        </header>
        <WorkspaceReadinessPanel
          readiness={readinessQuery.data ?? null}
          loading={readinessQuery.isLoading}
          preflight={preflight}
          preflightError={preflightError}
          preflightRunning={preflightRunning}
          onNavigate={navigate}
          onRefresh={() => { setPreflight(null); setPreflightError(null); void readinessQuery.refetch(); }}
          onRunPreflight={() => void runPreflight()}
        />
        <section aria-labelledby="settings-sections-heading" className="rounded-lg border border-border bg-bg p-5">
          <h2 id="settings-sections-heading" className="font-display text-lg font-semibold text-fg">Configuration</h2>
          <p className="mt-1 text-sm text-fg-muted">Manage workspace access, connections, and shared services from the settings navigation.</p>
        </section>
      </div>
    </main>
  );
}
