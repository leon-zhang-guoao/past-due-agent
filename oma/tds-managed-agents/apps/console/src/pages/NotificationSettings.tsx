import { useState } from "react";
import { Bell, Mail, Pencil, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../components/ui/button";
import { Modal } from "../components/Modal";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";

type SmtpConfig = { id: string; name: string; host: string; port: number; security: "none" | "starttls" | "tls"; from_address: string; username: string | null; has_password: boolean };
type TeamsMentionRecipient = { id: string; name: string };
type Endpoint = { id: string; name: string; channel: "slack" | "teams"; mention_recipients?: TeamsMentionRecipient[] };

export function NotificationSettings() {
  const { api } = useApi();
  const smtpQuery = useApiQuery<{ data: SmtpConfig[] }>("/v1/notification-settings/smtp");
  const endpointQuery = useApiQuery<{ data: Endpoint[] }>("/v1/notification-settings/endpoints");
  const [kind, setKind] = useState<"smtp" | "endpoint" | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [testSmtp, setTestSmtp] = useState<SmtpConfig | null>(null);
  const [testRecipient, setTestRecipient] = useState("");
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [smtp, setSmtp] = useState({ name: "", host: "", port: "587", security: "starttls", from_address: "", username: "", password: "" });
  const [endpoint, setEndpoint] = useState({ name: "", channel: "slack", url: "", mentionRecipients: "" });

  async function save() {
    try {
      setSaving(true);
      if (kind === "smtp") {
        await api(editingId ? `/v1/notification-settings/smtp/${editingId}` : "/v1/notification-settings/smtp", { method: editingId ? "PATCH" : "POST", body: JSON.stringify({ ...smtp, port: Number(smtp.port), username: smtp.username || undefined, password: smtp.password || undefined }) });
        await smtpQuery.refetch();
      } else if (kind === "endpoint") {
        await api(editingId ? `/v1/notification-settings/endpoints/${editingId}` : "/v1/notification-settings/endpoints", { method: editingId ? "PATCH" : "POST", body: JSON.stringify({ name: endpoint.name, channel: endpoint.channel, url: endpoint.url || undefined, mention_recipients: parseMentionRecipients(endpoint.mentionRecipients) }) });
        await endpointQuery.refetch();
      }
      closeEditor();
      toast.success("Notification setting saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save notification setting.");
    } finally { setSaving(false); }
  }

  function closeEditor() { setKind(null); setEditingId(null); }
  function add(kind: "smtp" | "endpoint") {
    setEditingId(null); setKind(kind);
    if (kind === "smtp") setSmtp({ name: "", host: "", port: "587", security: "starttls", from_address: "", username: "", password: "" });
    else setEndpoint({ name: "", channel: "slack", url: "", mentionRecipients: "" });
  }
  function editSmtp(item: SmtpConfig) {
    setSmtp({ name: item.name, host: item.host, port: String(item.port), security: item.security, from_address: item.from_address, username: item.username ?? "", password: "" });
    setEditingId(item.id); setKind("smtp");
  }
  function editEndpoint(item: Endpoint) { setEndpoint({ name: item.name, channel: item.channel, url: "", mentionRecipients: formatMentionRecipients(item.mention_recipients ?? []) }); setEditingId(item.id); setKind("endpoint"); }
  async function sendTestEmail() {
    if (!testSmtp) return;
    try {
      setTesting(true);
      await api(`/v1/notification-settings/smtp/${testSmtp.id}/test`, { method: "POST", body: JSON.stringify({ recipient: testRecipient }) });
      toast.success("Test email accepted by SMTP server."); setTestSmtp(null); setTestRecipient("");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not send test email."); }
    finally { setTesting(false); }
  }

  async function deleteEndpoint(item: Endpoint) {
    if (!confirm(`Remove ${item.name}? Schedules using it will no longer deliver to this endpoint.`)) return;
    try { await api(`/v1/notification-settings/endpoints/${item.id}`, { method: "DELETE" }); await endpointQuery.refetch(); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Could not remove endpoint."); }
  }

  return <Page header={<PageHeader title="Notification settings" subtitle="Shared email and chat delivery settings for scheduled agent runs." actions={<div className="flex gap-2"><Button variant="outline" onClick={() => add("endpoint")}><Send className="mr-1.5 size-4" />Add webhook</Button><Button onClick={() => add("smtp")}><Mail className="mr-1.5 size-4" />Add SMTP</Button></div>} />} className="pt-4">
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="rounded-lg border border-border bg-bg"><div className="flex items-center gap-2 border-b border-border px-4 py-3"><Mail className="size-4 text-brand" /><div><h2 className="font-medium text-fg">SMTP configurations</h2><p className="text-xs text-fg-muted">Available to schedules for email delivery.</p></div></div><div className="divide-y divide-border">{(smtpQuery.data?.data ?? []).map((item) => <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-3"><div><p className="font-medium text-sm text-fg">{item.name}</p><p className="mt-1 text-xs text-fg-muted">{item.host}:{item.port} · {item.security.toUpperCase()} · from {item.from_address}</p></div><div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => { setTestSmtp(item); setTestRecipient(item.from_address); }}><Send className="mr-1 size-3.5" />Test</Button><Button variant="ghost" size="icon" aria-label={`Edit ${item.name}`} onClick={() => editSmtp(item)}><Pencil className="size-4" /></Button></div></div>)}{!smtpQuery.isLoading && (smtpQuery.data?.data ?? []).length === 0 && <Empty text="No SMTP configuration yet." />}</div></section>
      <section className="rounded-lg border border-border bg-bg"><div className="flex items-center gap-2 border-b border-border px-4 py-3"><Bell className="size-4 text-brand" /><div><h2 className="font-medium text-fg">Slack and Teams endpoints</h2><p className="text-xs text-fg-muted">Webhook URLs are encrypted and never shown again.</p></div></div><div className="divide-y divide-border">{(endpointQuery.data?.data ?? []).map((item) => <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-3"><div><p className="font-medium text-sm text-fg">{item.name}</p><p className="mt-1 text-xs capitalize text-fg-muted">{item.channel} incoming webhook{item.channel === "teams" && item.mention_recipients?.length ? ` · ${item.mention_recipients.length} mention${item.mention_recipients.length === 1 ? "" : "s"}` : ""}</p></div><div className="flex gap-1"><Button variant="ghost" size="icon" aria-label={`Edit ${item.name}`} onClick={() => editEndpoint(item)}><Pencil className="size-4" /></Button><Button variant="ghost" size="icon" aria-label={`Delete ${item.name}`} onClick={() => void deleteEndpoint(item)}><Trash2 className="size-4 text-danger" /></Button></div></div>)}{!endpointQuery.isLoading && (endpointQuery.data?.data ?? []).length === 0 && <Empty text="No notification endpoints yet." />}</div></section>
    </div>
    <Modal open={kind !== null} onClose={() => !saving && closeEditor()} title={kind === "smtp" ? `${editingId ? "Edit" : "Add"} SMTP configuration` : `${editingId ? "Edit" : "Add"} notification endpoint`} subtitle={kind === "smtp" ? "Credentials are encrypted. Leave password empty to keep the existing value. Choose None for an internal relay without TLS." : "Webhook URLs are encrypted. Leave it blank while editing to keep the existing URL."} footer={<><Button variant="ghost" disabled={saving} onClick={closeEditor}>Cancel</Button><Button disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button></>}>
      {kind === "smtp" ? <div className="grid gap-3 sm:grid-cols-2"><Input label="Name" value={smtp.name} onChange={(value) => setSmtp({ ...smtp, name: value })} /><Input label="From address" value={smtp.from_address} onChange={(value) => setSmtp({ ...smtp, from_address: value })} /><Input label="SMTP host" value={smtp.host} onChange={(value) => setSmtp({ ...smtp, host: value })} /><Input label="Port" type="number" value={smtp.port} onChange={(value) => setSmtp({ ...smtp, port: value })} /><label className="block text-sm text-fg-muted"><span className="mb-1 block">Security</span><select className="input" value={smtp.security} onChange={(event) => setSmtp({ ...smtp, security: event.target.value })}><option value="none">None</option><option value="starttls">STARTTLS</option><option value="tls">TLS / SSL</option></select></label><Input label="SMTP username (optional)" value={smtp.username} onChange={(value) => setSmtp({ ...smtp, username: value })} /><div className="sm:col-span-2"><Input label="SMTP password (optional)" type="password" value={smtp.password} onChange={(value) => setSmtp({ ...smtp, password: value })} /></div></div> : <div className="space-y-3"><Input label="Name" value={endpoint.name} onChange={(value) => setEndpoint({ ...endpoint, name: value })} /><label className="block text-sm text-fg-muted"><span className="mb-1 block">Channel</span><select className="input" value={endpoint.channel} onChange={(event) => setEndpoint({ ...endpoint, channel: event.target.value })}><option value="slack">Slack</option><option value="teams">Microsoft Teams</option></select></label><Input label="Incoming webhook URL" value={endpoint.url} onChange={(value) => setEndpoint({ ...endpoint, url: value })} />{endpoint.channel === "teams" && <label className="block text-sm text-fg-muted"><span className="mb-1 block">Mention recipients (optional)</span><textarea className="input min-h-24" value={endpoint.mentionRecipients} onChange={(event) => setEndpoint({ ...endpoint, mentionRecipients: event.target.value })} placeholder={"Adele Vance | adele@contoso.com\nSam Lee | 3f1265e5-5538-4b71-95f3-d2574ff246e6"} /><span className="mt-1 block text-xs text-fg-subtle">One per line: display name | Microsoft Entra UPN or Object ID. Up to 20 recipients.</span></label>}</div>}
    </Modal>
    <Modal open={!!testSmtp} onClose={() => !testing && setTestSmtp(null)} title="Send SMTP test email" subtitle={testSmtp ? `Tests ${testSmtp.name} using its saved connection settings.` : ""} footer={<><Button variant="ghost" disabled={testing} onClick={() => setTestSmtp(null)}>Cancel</Button><Button disabled={testing || !testRecipient.trim()} onClick={() => void sendTestEmail()}>{testing ? "Sending…" : "Send test"}</Button></>}><Input label="Recipient email" value={testRecipient} onChange={setTestRecipient} type="email" /></Modal>
  </Page>;
}

function Empty({ text }: { text: string }) { return <p className="px-4 py-8 text-center text-sm text-fg-muted">{text}</p>; }
function Input({ label, value, onChange, type = "text" }: { label: string; value: string; onChange: (value: string) => void; type?: string }) { return <label className="block text-sm text-fg-muted"><span className="mb-1 block">{label}</span><input className="input" type={type} value={value} onChange={(event) => onChange(event.target.value)} /></label>; }
function parseMentionRecipients(value: string): TeamsMentionRecipient[] { return value.split(/[\n,]/).map((line) => line.trim()).filter(Boolean).map((line) => { const [name, ...id] = line.split("|").map((part) => part.trim()); return { name, id: id.length ? id.join("|").trim() : name }; }); }
function formatMentionRecipients(recipients: TeamsMentionRecipient[]): string { return recipients.map((recipient) => `${recipient.name} | ${recipient.id}`).join("\n"); }
