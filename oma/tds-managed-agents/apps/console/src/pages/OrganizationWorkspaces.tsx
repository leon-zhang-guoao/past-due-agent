import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { SkeletonRows } from "../components/Skeleton";
import { TextInput } from "../components/Input";
import { Modal } from "../components/Modal";
import { useApi } from "../lib/api";
import { setActiveTenantId } from "../lib/api";
import { formatLocalDateTime } from "../lib/format";
import { useApiQuery } from "../lib/useApiQuery";

interface OrgWorkspace {
  id: string;
  name: string;
  created_at: string;
  api_key_count: number;
  tags: string[];
  experimental_features: ExperimentalFeature[];
}

const EXPERIMENTAL_FEATURES = [
  "workflow_catalog",
  "workflow_runs",
  "evaluation_plans",
  "eval_runs",
] as const;
type ExperimentalFeature = (typeof EXPERIMENTAL_FEATURES)[number];
const EXPERIMENTAL_LABELS: Record<ExperimentalFeature, string> = {
  workflow_catalog: "Workflow Catalog",
  workflow_runs: "Workflow Runs",
  evaluation_plans: "Evaluation Plans",
  eval_runs: "Eval Runs",
};

interface OrgWorkspacesResponse {
  type: "org_workspaces";
  data: OrgWorkspace[];
}

export function OrganizationWorkspaces() {
  const navigate = useNavigate();
  const { api } = useApi();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [experimentalWorkspace, setExperimentalWorkspace] = useState<OrgWorkspace | null>(null);
  const queryParams = useMemo(() => ({ q: search.trim() || undefined }), [search]);
  const workspacesQuery = useApiQuery<OrgWorkspacesResponse>(
    "/v1/oma/org/workspaces",
    queryParams,
  );
  const workspaces = workspacesQuery.data?.data ?? [];

  function manageApiKeys(workspace: OrgWorkspace) {
    setActiveTenantId(workspace.id);
    toast.info(`Switched to ${workspace.name}. Opening API keys.`);
    navigate("/api-keys");
  }

  return (
    <Page
      header={
        <PageHeader
          title="Workspaces"
          subtitle="All workspaces managed by this organization."
          actions={<Button onClick={() => setCreateOpen(true)}>Create workspace</Button>}
          toolbar={
            <TextInput
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search workspaces..."
              className="w-full sm:w-72"
            />
          }
        />
      }
      className="pt-4"
    >
      <section className="overflow-hidden rounded-lg border border-border bg-bg">
        <div className="grid grid-cols-[minmax(180px,1.4fr)_minmax(160px,1fr)_130px_100px_minmax(120px,1fr)_140px] gap-3 border-b border-border px-4 py-2.5 text-[11px] font-medium uppercase tracking-[0.08em] text-fg-muted">
          <div>Name</div>
          <div>ID</div>
          <div>Created</div>
          <div>API Keys</div>
          <div>Tags</div>
          <div className="text-right">Actions</div>
        </div>
        {workspacesQuery.isLoading ? (
          <SkeletonRows count={5} />
        ) : workspaces.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-fg">No workspaces found</p>
            <p className="mt-1 text-sm text-fg-muted">
              {search.trim() ? "Try a different search term." : "Create the first workspace for this organization."}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {workspaces.map((workspace) => (
              <div
                key={workspace.id}
                className="grid grid-cols-[minmax(180px,1.4fr)_minmax(160px,1fr)_130px_100px_minmax(120px,1fr)_140px] items-center gap-3 px-4 py-3 text-sm"
              >
                <div className="min-w-0 truncate font-medium text-fg">{workspace.name}</div>
                <div className="min-w-0 truncate font-mono text-xs text-fg-muted">{workspace.id}</div>
                <div className="text-xs text-fg-muted">{formatLocalDateTime(workspace.created_at)}</div>
                <div className="text-sm text-fg">{workspace.api_key_count}</div>
                <div className="min-w-0 text-xs text-fg-muted">
                  {workspace.tags.length ? workspace.tags.join(", ") : "None"}
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => manageApiKeys(workspace)}>
                    Manage API Keys
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setExperimentalWorkspace(workspace)}>
                    Experimental
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <CreateWorkspaceModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void workspacesQuery.refetch();
        }}
      />
      {experimentalWorkspace && (
        <ExperimentalFeaturesModal
          workspace={experimentalWorkspace}
          onClose={() => setExperimentalWorkspace(null)}
          onSaved={() => {
            setExperimentalWorkspace(null);
            void workspacesQuery.refetch();
          }}
        />
      )}
    </Page>
  );
}

function ExperimentalFeaturesModal({
  workspace,
  onClose,
  onSaved,
}: {
  workspace: OrgWorkspace;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api } = useApi();
  const [enabled, setEnabled] = useState<ExperimentalFeature[]>(workspace.experimental_features ?? []);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api(`/v1/oma/org/workspaces/${workspace.id}/experimental-features`, {
        method: "PUT",
        body: JSON.stringify({ features: enabled }),
      });
      toast.success("Experimental access updated");
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  function toggle(feature: ExperimentalFeature) {
    setEnabled((current) => current.includes(feature)
      ? current.filter((value) => value !== feature)
      : [...current, feature]);
  }

  return (
    <Modal open onClose={() => !saving && onClose()} title={`Experimental access · ${workspace.name}`}>
      <div className="space-y-4">
        <p className="text-sm text-fg-muted">
          Disabled features are hidden from this workspace and rejected by the OMA API.
        </p>
        <div className="space-y-2">
          {EXPERIMENTAL_FEATURES.map((feature) => (
            <label key={feature} className="flex cursor-pointer items-center gap-3 rounded-md border border-border p-3 text-sm">
              <input
                type="checkbox"
                checked={enabled.includes(feature)}
                onChange={() => toggle(feature)}
                disabled={saving}
              />
              <span>{EXPERIMENTAL_LABELS[feature]}</span>
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => void save()} loading={saving}>Save access</Button>
        </div>
      </div>
    </Modal>
  );
}

function CreateWorkspaceModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { api } = useApi();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);

  async function create() {
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      await api<OrgWorkspace>("/v1/oma/org/workspaces", {
        method: "POST",
        body: JSON.stringify({ name: trimmed }),
      });
      toast.success("Workspace created");
      setName("");
      onCreated();
    } finally {
      setCreating(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Create workspace">
      <div className="space-y-4">
        <p className="text-sm text-fg-muted">
          The workspace will belong to this organization and inherit Org defaults.
        </p>
        <TextInput
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void create()}
          placeholder="e.g. Finance Automation"
          autoFocus
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={creating}>Cancel</Button>
          <Button onClick={() => void create()} disabled={!name.trim()} loading={creating}>
            Create workspace
          </Button>
        </div>
      </div>
    </Modal>
  );
}
