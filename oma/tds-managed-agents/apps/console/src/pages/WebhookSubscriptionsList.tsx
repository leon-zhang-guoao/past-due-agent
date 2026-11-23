import { useEffect, useMemo, useState } from "react";
import {
  CopyIcon,
  PencilIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  RotateCcwIcon,
  Trash2Icon,
  WebhookIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useApi } from "../lib/api";
import { formatLocalDateTime } from "../lib/format";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { Modal } from "../components/Modal";
import { Button } from "@/components/ui/button";
import { DataTable, type ColumnDef } from "../components/DataTable";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const SESSION_EVENTS = [
  "session.status_running",
  "session.status_idle",
  "session.status_rescheduled",
  "session.status_terminated",
  "session.error",
  "session.requires_action",
] as const;

type WebhookEventType = (typeof SESSION_EVENTS)[number];

interface WebhookSubscription {
  id: string;
  url: string;
  event_types: WebhookEventType[];
  app_ids: string[];
  agent_ids: string[];
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

interface CreatedWebhookSubscription extends WebhookSubscription {
  signing_secret: string;
}

interface WebhookDelivery {
  id: string;
  webhook_event_id: string;
  event_type: WebhookEventType;
  session_id: string;
  status: "pending" | "delivering" | "delivered" | "failed";
  attempt_count: number;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
}

interface ScopeResource {
  id: string;
  name: string;
}

const inputCls =
  "w-full border border-border rounded-md px-3 py-2 min-h-11 sm:min-h-0 text-sm bg-bg text-fg outline-none focus:border-brand transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] placeholder:text-fg-subtle";

function eventLabel(eventType: WebhookEventType): string {
  return eventType.replace(/^session(?:\.status)?_/, "").replaceAll("_", " ");
}

async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // Clipboard API requires HTTPS in most browsers. The textarea fallback
    // keeps on-prem HTTP deployments usable without weakening the secret UI.
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    if (!copied) throw new Error("Clipboard access was denied");
  }
}

export function WebhookSubscriptionsList() {
  const { api } = useApi();
  const [subscriptions, setSubscriptions] = useState<WebhookSubscription[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [url, setUrl] = useState("");
  const [eventTypes, setEventTypes] = useState<WebhookEventType[]>(["session.status_idle", "session.status_terminated"]);
  const [appIds, setAppIds] = useState<string[]>([]);
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [apps, setApps] = useState<ScopeResource[]>([]);
  const [agents, setAgents] = useState<ScopeResource[]>([]);
  const [created, setCreated] = useState<CreatedWebhookSubscription | null>(null);
  const [error, setError] = useState("");
  const [deliverySubscription, setDeliverySubscription] = useState<WebhookSubscription | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [editingSubscription, setEditingSubscription] = useState<WebhookSubscription | null>(null);
  const [editingEventTypes, setEditingEventTypes] = useState<WebhookEventType[]>([]);
  const [editingAppIds, setEditingAppIds] = useState<string[]>([]);
  const [editingAgentIds, setEditingAgentIds] = useState<string[]>([]);

  const load = async () => {
    setLoading(true);
    try {
      setSubscriptions((await api<{ data: WebhookSubscription[] }>("/v1/webhook_subscriptions")).data);
    } catch {
      // useApi already presents the server error.
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    void Promise.all([
      api<{ data: ScopeResource[] }>("/v1/apps?limit=200").catch(() => ({ data: [] })),
      api<{ data: ScopeResource[] }>("/v1/agents?limit=200&status=any").catch(() => ({ data: [] })),
    ]).then(([appResult, agentResult]) => {
      setApps(appResult.data);
      setAgents(agentResult.data);
    });
  }, [api]);

  const create = useAsyncAction(async () => {
    setError("");
    try {
      const result = await api<CreatedWebhookSubscription>("/v1/webhook_subscriptions", {
        method: "POST",
        body: JSON.stringify({ url, event_types: eventTypes, app_ids: appIds, agent_ids: agentIds }),
      });
      setCreated(result);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create webhook subscription");
    }
  });

  const updateEnabled = async (subscription: WebhookSubscription) => {
    try {
      await api(`/v1/webhook_subscriptions/${subscription.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !subscription.enabled }),
      });
      await load();
    } catch {
      // useApi already presents the server error.
    }
  };

  const remove = async (subscription: WebhookSubscription) => {
    if (!confirm(`Delete webhook subscription for ${subscription.url}?`)) return;
    try {
      await api(`/v1/webhook_subscriptions/${subscription.id}`, { method: "DELETE" });
      await load();
    } catch {
      // useApi already presents the server error.
    }
  };

  const loadDeliveries = async (subscription: WebhookSubscription) => {
    setDeliverySubscription(subscription);
    setDeliveriesLoading(true);
    try {
      setDeliveries((await api<{ data: WebhookDelivery[] }>(`/v1/webhook_subscriptions/${subscription.id}/deliveries`)).data);
    } catch {
      setDeliveries([]);
    } finally {
      setDeliveriesLoading(false);
    }
  };

  const retryDelivery = async (delivery: WebhookDelivery) => {
    if (!deliverySubscription) return;
    try {
      await api(`/v1/webhook_subscriptions/${deliverySubscription.id}/deliveries/${delivery.id}/retry`, { method: "POST" });
      toast.success("Webhook delivery queued for retry");
      await loadDeliveries(deliverySubscription);
    } catch {
      // useApi already presents the server error.
    }
  };

  const saveEventTypes = useAsyncAction(async () => {
    if (!editingSubscription) return;
    await api(`/v1/webhook_subscriptions/${editingSubscription.id}`, {
      method: "PATCH",
        body: JSON.stringify({ event_types: editingEventTypes, app_ids: editingAppIds, agent_ids: editingAgentIds }),
    });
    setEditingSubscription(null);
    await load();
  });

  const closeDialog = () => {
    setShowCreate(false);
    setUrl("");
    setEventTypes(["session.status_idle", "session.status_terminated"]);
    setAppIds([]);
    setAgentIds([]);
    setCreated(null);
    setError("");
  };

  const toggleEvent = (eventType: WebhookEventType) => {
    setEventTypes((current) => current.includes(eventType)
      ? current.filter((item) => item !== eventType)
      : [...current, eventType]);
  };

  const toggleEditingEvent = (eventType: WebhookEventType) => {
    setEditingEventTypes((current) => current.includes(eventType)
      ? current.filter((item) => item !== eventType)
      : [...current, eventType]);
  };

  const copySigningSecret = async () => {
    if (!created) return;
    try {
      await copyText(created.signing_secret);
      toast.success("Signing secret copied");
    } catch {
      toast.error("Could not copy automatically. Select the secret and copy it manually.");
    }
  };

  const columns = useMemo<ColumnDef<WebhookSubscription>[]>(
    () => [
      {
        id: "endpoint",
        accessorKey: "url",
        header: "Endpoint",
        cell: ({ row }) => (
          <div className="max-w-[32rem]">
            <div className="truncate font-mono text-xs text-fg" title={row.original.url}>{row.original.url}</div>
            <div className="mt-1 flex flex-wrap gap-1">
              {row.original.event_types.map((eventType) => (
                <span key={eventType} className="rounded bg-bg-surface px-1.5 py-0.5 text-[10px] text-fg-muted">
                  {eventLabel(eventType)}
                </span>
              ))}
              {row.original.app_ids.length > 0 && <span className="rounded bg-bg-surface px-1.5 py-0.5 text-[10px] text-fg-muted">{row.original.app_ids.length} app filter{row.original.app_ids.length === 1 ? "" : "s"}</span>}
              {row.original.agent_ids.length > 0 && <span className="rounded bg-bg-surface px-1.5 py-0.5 text-[10px] text-fg-muted">{row.original.agent_ids.length} agent filter{row.original.agent_ids.length === 1 ? "" : "s"}</span>}
            </div>
          </div>
        ),
        enableHiding: false,
      },
      {
        id: "status",
        header: "Status",
        cell: ({ row }) => (
          <span className={row.original.enabled
            ? "rounded-full bg-success-subtle px-2 py-1 text-xs text-success"
            : "rounded-full bg-bg-surface px-2 py-1 text-xs text-fg-muted"}>
            {row.original.enabled ? "Enabled" : "Disabled"}
          </span>
        ),
      },
      {
        id: "created",
        accessorKey: "created_at",
        header: "Created",
        cell: ({ row }) => <span className="text-xs text-fg-muted">{formatLocalDateTime(row.original.created_at)}</span>,
      },
      {
        id: "actions",
        header: "",
        enableHiding: false,
        size: 56,
        cell: ({ row }) => (
          <RowActionsMenu
            label={`Actions for ${row.original.url}`}
            actions={[
              {
                label: "Delivery history",
                icon: <RotateCcwIcon className="size-4" />,
                onSelect: () => { void loadDeliveries(row.original); },
              },
              {
                label: "Edit events",
                icon: <PencilIcon className="size-4" />,
                onSelect: () => {
                  setEditingSubscription(row.original);
                  setEditingEventTypes(row.original.event_types);
                  setEditingAppIds(row.original.app_ids);
                  setEditingAgentIds(row.original.agent_ids);
                },
              },
              {
                label: row.original.enabled ? "Disable" : "Enable",
                icon: row.original.enabled ? <PauseCircleIcon className="size-4" /> : <PlayCircleIcon className="size-4" />,
                onSelect: () => { void updateEnabled(row.original); },
              },
              {
                label: "Delete",
                icon: <Trash2Icon className="size-4" />,
                destructive: true,
                onSelect: () => { void remove(row.original); },
              },
            ]}
          />
        ),
      },
    ],
    [],
  );

  return (
    <DataTable<WebhookSubscription>
      title="Webhooks"
      subtitle="Notify external systems when a managed session changes state."
      createLabel="+ New webhook"
      onCreate={() => setShowCreate(true)}
      data={subscriptions}
      loading={loading}
      getRowId={(subscription) => subscription.id}
      emptyTitle="No webhook subscriptions yet"
      emptySubtitle="Create a subscription to notify your workflow or service when sessions complete."
      emptyIcon={<WebhookIcon className="size-7" />}
      columns={columns}
    >
      <Modal
        open={showCreate}
        onClose={closeDialog}
        title={created ? "Webhook Signing Secret" : "New Webhook"}
        footer={created ? (
          <Button onClick={closeDialog}>Done</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={closeDialog} disabled={create.loading}>Cancel</Button>
            <Button onClick={create.run} loading={create.loading} loadingLabel="Creating..." disabled={!url || eventTypes.length === 0}>Create webhook</Button>
          </>
        )}
      >
        {created ? (
          <div className="space-y-3">
            <p className="text-sm text-fg-muted">Copy this signing secret now. It cannot be viewed again after this dialog closes.</p>
            <div className="rounded-lg border border-border bg-bg-surface p-3">
              <code className="break-all select-all font-mono text-sm text-fg">{created.signing_secret}</code>
            </div>
            <Button variant="outline" size="sm" onClick={() => void copySigningSecret()}>
              <CopyIcon className="size-4" /> Copy signing secret
            </Button>
            <div className="rounded-lg border border-border bg-bg-surface p-3 text-xs leading-5 text-fg-muted">
              <p className="font-medium text-fg">Use this secret in your receiving service to verify each request.</p>
              <p className="mt-1">Compute `HMAC-SHA256(secret, webhook-id + &quot;.&quot; + webhook-timestamp + &quot;.&quot; + raw request body)` and compare it with `webhook-signature` (`v1,&lt;base64&gt;`).</p>
              <p className="mt-1">Also reject stale timestamps and deduplicate repeated deliveries with `webhook-id`.</p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {error && <div className="rounded-lg border border-danger/30 bg-danger-subtle px-3 py-2 text-sm text-danger">{error}</div>}
            <div>
              <label htmlFor="webhook-url" className="mb-1 block text-sm text-fg-muted">Endpoint URL</label>
              <input id="webhook-url" value={url} onChange={(event) => setUrl(event.target.value)} className={inputCls} placeholder="https://automation.example.com/oma/events" autoComplete="url" />
              <p className="mt-1 text-xs text-fg-subtle">OMA sends a signed HTTP POST and retries transient failures.</p>
            </div>
            <fieldset>
              <legend className="mb-2 text-sm text-fg-muted">Session events</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {SESSION_EVENTS.map((eventType) => (
                  <label key={eventType} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg hover:border-brand">
                    <input type="checkbox" checked={eventTypes.includes(eventType)} onChange={() => toggleEvent(eventType)} className="size-4 accent-[var(--brand)]" />
                    <span className="capitalize">{eventLabel(eventType)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <WebhookFilters apps={apps} agents={agents} appIds={appIds} agentIds={agentIds} onAppIdsChange={setAppIds} onAgentIdsChange={setAgentIds} />
          </div>
        )}
      </Modal>
      <Modal
        open={editingSubscription !== null}
        onClose={() => setEditingSubscription(null)}
        title="Webhook Events"
        footer={(
          <>
            <Button variant="ghost" onClick={() => setEditingSubscription(null)} disabled={saveEventTypes.loading}>Cancel</Button>
            <Button onClick={saveEventTypes.run} loading={saveEventTypes.loading} loadingLabel="Saving..." disabled={editingEventTypes.length === 0}>Save events</Button>
          </>
        )}
      >
        <div className="space-y-3">
          <p className="truncate font-mono text-xs text-fg-muted">{editingSubscription?.url}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {SESSION_EVENTS.map((eventType) => (
              <label key={eventType} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg hover:border-brand">
                <input type="checkbox" checked={editingEventTypes.includes(eventType)} onChange={() => toggleEditingEvent(eventType)} className="size-4 accent-[var(--brand)]" />
                <span className="capitalize">{eventLabel(eventType)}</span>
              </label>
            ))}
          </div>
          <WebhookFilters apps={apps} agents={agents} appIds={editingAppIds} agentIds={editingAgentIds} onAppIdsChange={setEditingAppIds} onAgentIdsChange={setEditingAgentIds} />
        </div>
      </Modal>
      <Modal
        open={deliverySubscription !== null}
        onClose={() => setDeliverySubscription(null)}
        title="Webhook Delivery History"
        footer={<Button onClick={() => setDeliverySubscription(null)}>Close</Button>}
      >
        <div className="space-y-3">
          <p className="truncate font-mono text-xs text-fg-muted">{deliverySubscription?.url}</p>
          {deliveriesLoading ? (
            <p className="py-6 text-center text-sm text-fg-muted">Loading deliveries...</p>
          ) : deliveries.length === 0 ? (
            <p className="py-6 text-center text-sm text-fg-muted">No deliveries yet.</p>
          ) : (
            <div className="max-h-[28rem] space-y-2 overflow-y-auto pr-1">
              {deliveries.map((delivery) => (
                <div key={delivery.id} className="rounded-lg border border-border bg-bg-surface p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm text-fg">{eventLabel(delivery.event_type)}</p>
                      <p className="mt-1 font-mono text-[11px] text-fg-subtle">{delivery.session_id}</p>
                    </div>
                    <span className={delivery.status === "delivered"
                      ? "rounded-full bg-success-subtle px-2 py-1 text-xs text-success"
                      : delivery.status === "failed"
                        ? "rounded-full bg-danger-subtle px-2 py-1 text-xs text-danger"
                        : "rounded-full bg-bg px-2 py-1 text-xs text-fg-muted"}>
                      {delivery.status}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-fg-muted">{new Date(delivery.created_at).toLocaleString()} · {delivery.attempt_count} attempt{delivery.attempt_count === 1 ? "" : "s"}</p>
                  {delivery.last_error && <p className="mt-1 break-words text-xs text-danger">{delivery.last_error}</p>}
                  {delivery.status === "failed" && (
                    <Button className="mt-3" variant="outline" size="sm" onClick={() => void retryDelivery(delivery)}>
                      <RotateCcwIcon className="size-4" /> Retry delivery
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>
    </DataTable>
  );
}

function WebhookFilters(props: { apps: ScopeResource[]; agents: ScopeResource[]; appIds: string[]; agentIds: string[]; onAppIdsChange: (value: string[]) => void; onAgentIdsChange: (value: string[]) => void }) {
  return <fieldset className="space-y-3">
    <legend className="text-sm text-fg-muted">Scope filters <span className="text-fg-subtle">(optional)</span></legend>
    <p className="text-xs text-fg-subtle">Leave both empty for all sessions. When both are set, a session must match an App and an Agent.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <ScopeMultiSelect label="Apps" resources={props.apps} selectedIds={props.appIds} onChange={props.onAppIdsChange} emptyLabel="No Apps available" />
      <ScopeMultiSelect label="Agents" resources={props.agents} selectedIds={props.agentIds} onChange={props.onAgentIdsChange} emptyLabel="No Agents available" />
    </div>
  </fieldset>;
}

function ScopeMultiSelect(props: { label: string; resources: ScopeResource[]; selectedIds: string[]; onChange: (ids: string[]) => void; emptyLabel: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const visible = props.resources.filter((resource) => `${resource.name} ${resource.id}`.toLowerCase().includes(query.toLowerCase()));
  const toggle = (id: string) => props.onChange(props.selectedIds.includes(id)
    ? props.selectedIds.filter((selected) => selected !== id)
    : [...props.selectedIds, id]);
  return <div>
    <label className="block text-sm text-fg-muted">{props.label}</label>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={`${inputCls} mt-1 flex items-center justify-between text-left`}>
          <span className={props.selectedIds.length ? "text-fg" : "text-fg-subtle"}>{props.selectedIds.length ? `${props.selectedIds.length} selected` : `All ${props.label}`}</span>
          <span aria-hidden="true">⌄</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-2">
        <input value={query} onChange={(event) => setQuery(event.target.value)} className={inputCls} placeholder={`Search ${props.label.toLowerCase()}...`} autoFocus />
        <div className="mt-2 max-h-56 space-y-1 overflow-y-auto">
          {visible.length === 0 && <p className="px-2 py-3 text-xs text-fg-subtle">{props.emptyLabel}</p>}
          {visible.map((resource) => <label key={resource.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-sm hover:bg-bg-surface">
            <input type="checkbox" checked={props.selectedIds.includes(resource.id)} onChange={() => toggle(resource.id)} className="size-4 accent-[var(--brand)]" />
            <span className="min-w-0"><span className="block truncate text-fg">{resource.name}</span><span className="block truncate font-mono text-[10px] text-fg-subtle">{resource.id}</span></span>
          </label>)}
        </div>
      </PopoverContent>
    </Popover>
  </div>;
}
