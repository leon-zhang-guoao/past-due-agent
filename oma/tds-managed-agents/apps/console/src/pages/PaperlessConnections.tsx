import { useState } from "react";
import { toast } from "sonner";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";

interface Connection {
  id: string; name: string; url: string; approved_scope: string;
  vault_id: string; credential_id: string;
  allowed_principals: Array<{ type: "user" | "api_key"; id: string }>;
  enabled: boolean;
  health: { state: string; api_version: number | null; server_version: string | null; documents: boolean; tasks: boolean; publication: "granted" | "denied" | "unknown"; message: string | null };
}
type Form = { name: string; url: string; approved_scope: string; vault_id: string; credential_id: string; principals: string; enabled: boolean };
const blank: Form = { name: "", url: "", approved_scope: "", vault_id: "", credential_id: "", principals: "", enabled: true };
const inputClass = "w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg";

export function PaperlessConnections() {
  const { api } = useApi();
  const query = useApiQuery<{ data: Connection[] }>("/v1/paperless-connections");
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [working, setWorking] = useState(false);
  const startEdit = (entry: Connection) => {
    setEditing(entry.id);
    setForm({ name: entry.name, url: entry.url, approved_scope: entry.approved_scope,
      vault_id: entry.vault_id, credential_id: entry.credential_id,
      principals: entry.allowed_principals.map((principal) => `${principal.type}:${principal.id}`).join("\n"), enabled: entry.enabled });
  };
  const save = async () => {
    const principals = form.principals.split("\n").map((line) => line.trim()).filter(Boolean);
    if (principals.some((line) => !/^(user|api_key):[^:]+$/.test(line))) {
      toast.error("Enter one user:<id> or api_key:<id> per line"); return;
    }
    setWorking(true);
    try {
      await api(editing ? `/v1/paperless-connections/${encodeURIComponent(editing)}` : "/v1/paperless-connections", {
        method: editing ? "PUT" : "POST",
        body: JSON.stringify({ name: form.name, url: form.url, approved_scope: form.approved_scope,
          vault_id: form.vault_id, credential_id: form.credential_id, enabled: form.enabled,
          allowed_principals: principals.map((line) => { const at = line.indexOf(":"); return { type: line.slice(0, at), id: line.slice(at + 1) }; }) }),
      });
      setEditing(null); setForm(blank); await query.refetch();
    } catch { /* useApi shows the server error; keep the form available. */ }
    finally { setWorking(false); }
  };
  const action = async (id: string, operation: "verify" | "disable") => {
    setWorking(true);
    try { await api(`/v1/paperless-connections/${encodeURIComponent(id)}/${operation}`, { method: "POST" }); await query.refetch(); }
    catch { /* useApi shows the server error. */ }
    finally { setWorking(false); }
  };
  return <Page header={<PageHeader title="Paperless connections" subtitle="Manage approved Paperless instances and check document and task access." />}>
    <div className="max-w-3xl space-y-6 pt-5">
      <form className="space-y-3 rounded-lg border border-border p-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <h2 className="font-semibold">{editing ? "Update connection" : "Add connection"}</h2>
        <p className="text-sm text-fg-muted">The instance origin must be approved by deployment configuration. Store the Paperless API token in an OMA Vault first.</p>
        {(["name", "url", "approved_scope", "vault_id", "credential_id"] as const).map((field) => <label key={field} className="block text-sm">
          <span className="mb-1 block">{{ name: "Name", url: "Instance URL", approved_scope: "Approved scope", vault_id: "Vault ID", credential_id: "Credential ID" }[field]}</span>
          <input className={inputClass} value={form[field]} onChange={(event) => setForm({ ...form, [field]: event.target.value })} required />
        </label>)}
        <label className="block text-sm"><span className="mb-1 block">Allowed principals, one per line</span>
          <textarea className={`${inputClass} min-h-24`} value={form.principals} onChange={(event) => setForm({ ...form, principals: event.target.value })} placeholder="user:account-id&#10;api_key:key-id" />
        </label>
        {editing && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} />Enabled</label>}
        <div className="flex gap-2"><Button type="submit" disabled={working}>{editing ? "Save changes" : "Add connection"}</Button>
          {editing && <Button type="button" variant="outline" onClick={() => { setEditing(null); setForm(blank); }}>Cancel</Button>}</div>
      </form>
      <section className="space-y-3" aria-label="Configured Paperless connections">
        {(query.data?.data ?? []).map((entry) => <article key={entry.id} className="rounded-lg border border-border p-4">
          <div className="flex items-center justify-between gap-2"><h2 className="font-semibold">{entry.name}</h2><span>{entry.enabled ? entry.health.state : "disabled"}</span></div>
          <p className="text-sm text-fg-muted">{entry.url} · {entry.approved_scope}</p>
          <p className="text-xs text-fg-muted">Vault {entry.vault_id} · Credential {entry.credential_id} · API version {entry.health.api_version ?? "unknown"} · Server {entry.health.server_version ?? "unknown"} · Documents {entry.health.documents ? "allowed" : "unverified"} · Tasks {entry.health.tasks ? "allowed" : "unverified"} · Publication {entry.health.publication}</p>
          {entry.health.message && <p className="text-sm text-danger">{entry.health.message}</p>}
          <div className="mt-3 flex gap-2"><Button variant="outline" disabled={working} onClick={() => startEdit(entry)}>Edit</Button>
            <Button variant="outline" disabled={working || !entry.enabled} onClick={() => void action(entry.id, "verify")}>Check connection</Button>
            <Button variant="outline" disabled={working || !entry.enabled} onClick={() => void action(entry.id, "disable")}>Disable</Button></div>
        </article>)}
        {!query.isLoading && (query.data?.data ?? []).length === 0 && <p className="text-sm text-fg-muted">No Paperless connections configured.</p>}
      </section>
    </div>
  </Page>;
}
