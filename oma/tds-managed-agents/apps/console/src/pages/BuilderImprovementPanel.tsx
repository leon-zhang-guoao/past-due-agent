import { useEffect, useState, type ReactNode } from "react";
import type {
  BuilderImprovement, BuilderImprovementDecision, BuilderImprovementProposalDraft, BuilderImprovementRetest,
} from "@open-managed-agents/api-types";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, useApi } from "../lib/api";

const emptyDraft: BuilderImprovementProposalDraft = {
  attribution: "",
  evidence_gaps: "",
  system: "",
  retest_prompt: "",
  retest_criteria: "",
  requires_runtime: false,
};

const fields = [
  ["attribution", "Likely cause and supporting evidence", 4000],
  ["evidence_gaps", "Evidence gaps", 4000],
  ["system", "Proposed system instructions", 32000],
  ["retest_prompt", "Retest prompt", 12000],
  ["retest_criteria", "Retest criteria", 4000],
] as const;

const retestLabels: Record<BuilderImprovementRetest["status"], string> = {
  running: "Running",
  review_required: "Ready for review",
  incomplete: "Incomplete",
  dependency_failure: "Dependency failure",
  platform_failure: "Platform failure",
};

function EvidenceText({ label, children }: { label: string; children: ReactNode }) {
  return <div className="space-y-1">
    <h3 className="text-sm font-semibold">{label}</h3>
    <p className="whitespace-pre-wrap break-words text-sm">{children}</p>
  </div>;
}

export function BuilderImprovementPanel({ path }: { path: string }) {
  const { api } = useApi();
  const [record, setRecord] = useState<BuilderImprovement | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [acceptedRetest, setAcceptedRetest] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void api<BuilderImprovement>(path, { signal: controller.signal, quiet: true }).then((result) => {
      if (!controller.signal.aborted) setRecord(result);
    }).catch((failure: Error) => {
      if (controller.signal.aborted) return;
      setRecord(null);
      if (failure instanceof ApiError && failure.status === 404) return;
      setError(failure.message);
    });
    return () => controller.abort();
  }, [api, path, reload]);

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Builder could not complete the request.");
      if (failure instanceof ApiError && [404, 409].includes(failure.status)) setReload((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }

  if (!record) return error ? <p role="alert" className="text-sm text-danger">{error}</p> : null;
  const proposal = record.proposal;
  const historical = record.original_version !== record.active_version && record.original_system !== null;
  const selectedTarget = target === record.original_version || target === record.active_version ? target : null;
  const targetVersion = historical ? selectedTarget : record.active_version;
  const input = targetVersion === null ? null : { target_version: targetVersion, expected_active_version: record.active_version };
  const stale = proposal && proposal.expected_active_version !== record.active_version;
  const currentRetest = proposal?.retests.find((retest) => retest.status === "running");
  const post = <T,>(suffix: string, body?: unknown) => api<T>(path + suffix, { method: "POST", body: JSON.stringify(body), quiet: true });

  function decide(decision: BuilderImprovementDecision) {
    if (!proposal) return;
    void perform(async () => setRecord(await post<BuilderImprovement>("/" + proposal.id + "/decision", decision)));
  }

  return <section className="space-y-4 rounded-md border border-border p-4" aria-label="Agent improvement">
    <h2 className="font-semibold">Improvement Proposal</h2>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <p className="text-sm">Original v{record.original_version ?? " unavailable"} · Active v{record.active_version}</p>
    {record.changed_fields?.length ? <p className="text-sm">Configuration differences · {record.changed_fields.join(", ")}</p> : null}
    <div className="grid gap-3 md:grid-cols-2">
      {record.original_system !== null && <EvidenceText label="Original system instructions">{record.original_system}</EvidenceText>}
      <EvidenceText label="Active system instructions">{record.active_system}</EvidenceText>
    </div>
    <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
      {record.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
    </ul>
    {record.proposal_evidence_changed && <p role="status" className="text-sm text-fg-muted">The selected evidence changed. The saved proposal and results are unavailable.</p>}
    {!record.proposal_evidence_changed && !proposal && <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault();
      if (input) void perform(async () => setRecord(await post<BuilderImprovement>("", { ...input, ...draft })));
    }}>
      {historical && <label className="block space-y-1 text-sm font-semibold">
        Start from instructions in
        <select className="ml-2 rounded border border-border bg-background p-1 font-normal" value={selectedTarget ?? ""} disabled={busy}
          onChange={(event) => {
            const value = Number(event.target.value);
            setTarget(value || null);
            setDraft({ ...emptyDraft, system: value === record.active_version ? record.active_system : record.original_system ?? "" });
          }}>
          <option value="">Select a version</option>
          <option value={record.original_version ?? ""}>Original version {record.original_version}</option>
          <option value={record.active_version}>Active version {record.active_version}</option>
        </select>
      </label>}
      <Button type="button" variant="outline" disabled={busy || !input} onClick={() => {
        if (input) void perform(async () => setDraft(await post<BuilderImprovementProposalDraft>("/suggest", input)));
      }}>Suggest changes from evidence</Button>
      {fields.map(([key, label, limit]) => <label key={key} className="block space-y-1 text-sm font-semibold">
        {label}
        <Textarea value={draft[key]} disabled={busy} maxLength={limit} rows={key === "system" ? 6 : 2}
          onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
      </label>)}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={draft.requires_runtime} disabled={busy}
          onChange={(event) => setDraft({ ...draft, requires_runtime: event.target.checked })} />
        Retest criteria require tools, Skills, MCP, delegation, an Environment, or multiple turns
      </label>
      <Button type="submit" disabled={busy || !input || fields.some(([key]) => !draft[key].trim())}>Save Candidate for retest</Button>
    </form>}
    {proposal && <div className="space-y-3">
      <p className="text-sm">Instruction baseline v{proposal.target_version} · Publication base v{proposal.expected_active_version}</p>
      {proposal.published_version !== null && <p role="status" className="text-sm">Published version {proposal.published_version}.</p>}
      {proposal.status === "rejected" && <p role="status" className="text-sm">Proposal rejected.</p>}
      {proposal.status === "publishing" && <p role="status" className="text-sm">Publication in progress.</p>}
      {stale && proposal.status === "pending" && <p role="status" className="text-sm">The active version changed after the Candidate was saved.</p>}
      {fields.map(([key, label]) => <EvidenceText key={key} label={label}>{proposal[key]}</EvidenceText>)}
      {proposal.requires_runtime && <p className="text-sm">These criteria require a runtime retest beyond the text trial.</p>}
      {proposal.retests.map((retest) => <article key={retest.id} className="space-y-1 rounded-md border border-border p-3 text-sm">
        <h3 className="font-semibold">{retestLabels[retest.status]} · {new Date(retest.created_at).toLocaleString()}</h3>
        {retest.detail && <p>{retest.detail}</p>}
        {retest.reply && <EvidenceText label="Candidate reply">{retest.reply}</EvidenceText>}
        {proposal.accepted_retest_id === retest.id && proposal.status === "published" && <p>Accepted for publication.</p>}
        {proposal.status === "pending" && !stale && retest.status === "review_required" && <label className="flex items-center gap-2">
          <input type="radio" name="accepted-retest" value={retest.id} checked={acceptedRetest === retest.id}
            onChange={() => { setAcceptedRetest(retest.id); setConfirmed(false); }} />
          This reply meets the retest criteria
        </label>}
      </article>)}
      <div className="flex flex-wrap items-center gap-2">
        {(currentRetest || proposal.status === "publishing") && <Button type="button" variant="outline" disabled={busy}
          onClick={() => setReload((value) => value + 1)}>Refresh result</Button>}
        {proposal.status === "pending" && <>
          <Button type="button" variant="outline" disabled={busy || Boolean(currentRetest)} onClick={() => {
            void perform(async () => {
              await post<BuilderImprovementRetest>("/" + proposal.id + "/retests");
              setRecord(await api<BuilderImprovement>(path, { quiet: true }));
            });
          }}>{busy ? "Working…" : "Retest Candidate"}</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => decide({ decision: "reject" })}>Reject proposal</Button>
        </>}
      </div>
      {((proposal.status === "pending" && acceptedRetest && !stale) || proposal.status === "publishing") && <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          Publish these instructions for future Sessions
        </label>
        <Button type="button" disabled={!confirmed || busy} onClick={() => {
          const retestId = proposal.accepted_retest_id ?? acceptedRetest;
          if (retestId) decide({ decision: "publish", retest_id: retestId, confirmed: true });
        }}>{proposal.status === "publishing" ? "Retry publication" : "Publish new version"}</Button>
      </div>}
    </div>}
  </section>;
}
