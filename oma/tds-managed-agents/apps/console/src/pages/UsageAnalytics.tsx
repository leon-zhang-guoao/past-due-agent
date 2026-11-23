import { useMemo, useState } from "react";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { Skeleton } from "../components/Skeleton";
import { useApiQuery } from "../lib/useApiQuery";

type Mode = "usage" | "cost";
type Range = "7" | "30" | "90";
type UsageView = "bars" | "timeline";
type TimeOrder = "asc" | "desc";

interface UsageRow {
  starting_at: string;
  ending_at: string;
  api_key_id?: string | null;
  account_id?: string | null;
  workspace_id?: string;
  model?: string | null;
  app_id?: string | null;
  app_name?: string | null;
  account_name?: string | null;
  workspace_name?: string | null;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cost?: number;
  token_cost?: number;
}

interface UsageResponse {
  data: UsageRow[];
  data_refreshed_at?: string;
}

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
}
interface WorkspaceMember { user_id: string; name: string; email: string; }
interface AppOption { id: string; name: string; }

const number = new Intl.NumberFormat("en-US");
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });

function shortDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function dateTime(value: string): string {
  return new Date(value).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function tokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return number.format(value);
}

export function UsageAnalytics() {
  const [mode, setMode] = useState<Mode>("usage");
  const [range, setRange] = useState<Range>("30");
  const [apiKeyId, setApiKeyId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [model, setModel] = useState("");
  const [appId, setAppId] = useState("");
  const [groupBy, setGroupBy] = useState("model");
  const [view, setView] = useState<UsageView>("bars");
  const [timeOrder, setTimeOrder] = useState<TimeOrder>("asc");
  const [now, setNow] = useState(() => Date.now());
  const startingAt = new Date(now - Number(range) * 86400000).toISOString();
  const endpoint = mode === "usage" ? "/v1/oma/analytics/usage_report" : "/v1/oma/analytics/cost_report";
  const params = useMemo(() => ({
    starting_at: startingAt,
    ending_at: new Date(now).toISOString(),
    bucket_width: view === "timeline" ? "1h" : "1d",
    // Include model only when it is an active filter. This keeps the unfiltered
    // bar view grouped solely by the selected dimension.
    group_by: model && groupBy !== "model" ? `${groupBy},model` : groupBy,
    api_key_ids: apiKeyId || undefined,
    account_ids: accountId || undefined,
    app_ids: appId || undefined,
  }), [accountId, apiKeyId, appId, groupBy, model, now, startingAt, view]);
  const report = useApiQuery<UsageResponse>(endpoint, params);
  const keys = useApiQuery<{ data: ApiKey[] }>("/v1/api_keys", undefined, { staleTime: 60_000 });
  const members = useApiQuery<{ data: WorkspaceMember[] }>("/v1/tenants/current/members", undefined, { staleTime: 60_000 });
  const apps = useApiQuery<{ data: AppOption[] }>("/v1/apps", { limit: "200" }, { staleTime: 60_000 });
  const modelCatalog = useApiQuery<UsageResponse>(endpoint, {
    starting_at: startingAt,
    ending_at: new Date(now).toISOString(),
    bucket_width: "1d",
    group_by: "model",
    api_key_ids: apiKeyId || undefined,
    account_ids: accountId || undefined,
    app_ids: appId || undefined,
  });
  const rows = report.data?.data ?? [];
  const accounts = members.data?.data ?? [];
  const models = useMemo(() => Array.from(new Set((modelCatalog.data?.data ?? []).map((row) => row.model).filter((value): value is string => Boolean(value)))).sort(), [modelCatalog.data?.data]);
  const filteredRows = useMemo(() => model ? rows.filter((row) => row.model === model) : rows, [model, rows]);
  const orderedRows = useMemo(() => [...filteredRows].sort((a, b) => {
    const byTime = new Date(a.starting_at).getTime() - new Date(b.starting_at).getTime();
    return timeOrder === "asc" ? byTime : -byTime;
  }), [filteredRows, timeOrder]);
  const totalInput = filteredRows.reduce((sum, row) => sum + Number(row.input_tokens || 0), 0);
  const totalOutput = filteredRows.reduce((sum, row) => sum + Number(row.output_tokens || 0), 0);
  const totalRequests = filteredRows.reduce((sum, row) => sum + Number(row.requests || 0), 0);
  const totalCost = filteredRows.reduce((sum, row) => sum + Number(row.cost || 0), 0);
  const maxValue = Math.max(1, ...orderedRows.map((row) => mode === "cost" ? Number(row.cost || 0) : Number(row.input_tokens || 0) + Number(row.output_tokens || 0)));
  const timeline = useMemo(() => {
    const values = new Map<string, number>();
    for (const row of filteredRows) {
      const current = values.get(row.starting_at) ?? 0;
      values.set(row.starting_at, current + Number(row.input_tokens || 0) + Number(row.output_tokens || 0));
    }
    return Array.from(values, ([startingAt, value]) => ({ startingAt, value }))
      .sort((a, b) => new Date(a.startingAt).getTime() - new Date(b.startingAt).getTime());
  }, [filteredRows]);
  const dimensionLabel = (row: UsageRow) => {
    if (groupBy === "app_id") return row.app_name || row.app_id || "Unattributed app";
    if (groupBy === "model") return row.model || "Unknown model";
    if (groupBy === "api_key_id") return row.api_key_id || "Console / service";
    if (groupBy === "account_id") return row.account_name || row.account_id || "Unattributed account";
    return row.workspace_name || row.workspace_id || "Current workspace";
  };

  return (
    <Page
      header={<PageHeader title="Usage" subtitle="Token usage and cost for the current workspace." />}
    >
      <div className="space-y-5">
        <section className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-bg-surface/30 p-3">
          <div className="flex rounded-md border border-border p-0.5">
            {(["usage", "cost"] as const).map((value) => (
              <button key={value} type="button" onClick={() => setMode(value)} className={`rounded px-3 py-1.5 text-[13px] font-medium ${mode === value ? "bg-brand text-brand-fg" : "text-fg-muted hover:text-fg"}`}>
                {value === "usage" ? "Usage" : "Cost"}
              </button>
            ))}
          </div>
          <select aria-label="Date range" value={range} onChange={(event) => setRange(event.target.value as Range)} className="rounded-md border border-border bg-bg px-3 py-2 text-[13px] text-fg">
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </select>
          <button type="button" onClick={() => { setRange("30"); setApiKeyId(""); setAccountId(""); setModel(""); setAppId(""); setGroupBy("model"); setView("bars"); setTimeOrder("asc"); setNow(Date.now()); }} className="rounded-md px-3 py-2 text-[13px] font-medium text-fg-muted hover:bg-bg hover:text-fg">Reset</button>
        </section>

        <section aria-label="Usage filters" className="flex flex-wrap items-center gap-2">
          <span className="rounded-md border border-border bg-bg px-3 py-2 text-[13px] text-fg"><span className="text-fg-muted">Workspace</span> Current</span>
          <select aria-label="API key" value={apiKeyId} onChange={(event) => setApiKeyId(event.target.value)} className="rounded-md border border-border bg-bg px-3 py-2 text-[13px] text-fg">
            <option value="">API key · All</option>
            {(keys.data?.data ?? []).map((key) => <option key={key.id} value={key.id}>{key.name} ({key.prefix})</option>)}
          </select>
          <select aria-label="Account" value={accountId} onChange={(event) => setAccountId(event.target.value)} className="max-w-52 rounded-md border border-border bg-bg px-3 py-2 text-[13px] text-fg"><option value="">Account · All</option>{accounts.map((account) => <option key={account.user_id} value={account.user_id}>{account.name || account.email}</option>)}</select>
          <select aria-label="Model" value={model} onChange={(event) => setModel(event.target.value)} className="rounded-md border border-border bg-bg px-3 py-2 text-[13px] text-fg">
            <option value="">Model · All</option>
            {models.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
          <select aria-label="App" value={appId} onChange={(event) => setAppId(event.target.value)} className="max-w-52 rounded-md border border-border bg-bg px-3 py-2 text-[13px] text-fg"><option value="">App · All</option>{(apps.data?.data ?? []).map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}</select>
          <select aria-label="Group by" value={groupBy} onChange={(event) => setGroupBy(event.target.value)} className="rounded-md border border-border bg-bg px-3 py-2 text-[13px] text-fg">
            <option value="model">Group by · Model</option>
            <option value="api_key_id">Group by · API key</option>
            <option value="account_id">Group by · Account</option>
            <option value="workspace_id">Group by · Workspace</option>
            <option value="app_id">Group by · App</option>
          </select>
        </section>

        {report.isLoading ? <div className="grid gap-3 md:grid-cols-3"><Skeleton className="h-24" rounded="lg" /><Skeleton className="h-24" rounded="lg" /><Skeleton className="h-24" rounded="lg" /></div> : (
          <div className="grid gap-3 md:grid-cols-3">
            <Metric label="Total tokens in" value={tokens(totalInput)} />
            <Metric label="Total tokens out" value={tokens(totalOutput)} />
            <Metric label={mode === "usage" ? "Requests" : "Total cost"} value={mode === "usage" ? number.format(totalRequests) : money.format(totalCost)} />
          </div>
        )}

        <section className="rounded-lg border border-border bg-bg p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="font-display text-lg font-semibold text-fg">{mode === "usage" ? "Token usage" : "Daily token cost"}</h2><p className="mt-1 text-sm text-fg-muted">Workspace: current · refreshed {report.data?.data_refreshed_at ? new Date(report.data.data_refreshed_at).toLocaleTimeString() : "—"}</p></div>
            <div className="flex items-center gap-2">
              {mode === "usage" && <div className="flex rounded-md border border-border p-0.5" role="tablist" aria-label="Token chart view">
                <button type="button" role="tab" aria-selected={view === "bars"} onClick={() => setView("bars")} className={`rounded px-2.5 py-1 text-xs font-medium ${view === "bars" ? "bg-brand text-brand-fg" : "text-fg-muted hover:text-fg"}`}>Bars</button>
                <button type="button" role="tab" aria-selected={view === "timeline"} onClick={() => setView("timeline")} className={`rounded px-2.5 py-1 text-xs font-medium ${view === "timeline" ? "bg-brand text-brand-fg" : "text-fg-muted hover:text-fg"}`}>Timeline</button>
              </div>}
              {view === "bars" && <button type="button" onClick={() => setTimeOrder((value) => value === "asc" ? "desc" : "asc")} className="rounded-md border border-border px-2.5 py-1 text-xs text-fg-muted hover:text-fg" aria-label={`Sort time ${timeOrder === "asc" ? "descending" : "ascending"}`}>{timeOrder === "asc" ? "Oldest first" : "Newest first"}</button>}
              <span className="text-xs text-fg-subtle">UTC buckets</span>
            </div>
          </div>
          {report.error ? <p className="mt-8 text-sm text-danger">Unable to load analytics: {report.error.message}</p> : filteredRows.length === 0 ? <p className="mt-12 text-center text-sm text-fg-muted">No usage data for this range.</p> : view === "timeline" && mode === "usage" ? (
            <TokenTimeline data={timeline} />
          ) : (
            <div className="mt-6 space-y-3">
              {orderedRows.map((row, index) => {
                const value = mode === "cost" ? Number(row.cost || 0) : Number(row.input_tokens || 0) + Number(row.output_tokens || 0);
                return <div key={`${row.starting_at}-${dimensionLabel(row)}-${index}`} className="grid grid-cols-[150px_1fr_100px] items-center gap-3 text-[12px]"><span className="truncate text-fg-muted" title={dimensionLabel(row)}>{shortDate(row.starting_at)} · {dimensionLabel(row)}</span><div className="h-7 overflow-hidden rounded bg-bg-surface"><div className="h-full rounded bg-brand/80" style={{ width: `${Math.max(2, (value / maxValue) * 100)}%` }} /></div><span className="text-right font-mono text-fg">{mode === "cost" ? money.format(value) : tokens(value)}</span></div>;
              })}
            </div>
          )}
        </section>
      </div>
    </Page>
  );
}

function TokenTimeline({ data }: { data: Array<{ startingAt: string; value: number }> }) {
  const width = 800;
  const height = 250;
  const padding = 28;
  const maximum = Math.max(1, ...data.map((point) => point.value));
  const points = data.map((point, index) => {
    const x = data.length === 1 ? width / 2 : padding + (index / (data.length - 1)) * (width - padding * 2);
    const y = height - padding - (point.value / maximum) * (height - padding * 2);
    return `${x},${y}`;
  }).join(" ");
  const labels = data.filter((_, index) => index === 0 || index === data.length - 1 || (data.length > 6 && index === Math.floor(data.length / 2)));

  return <div className="mt-6 overflow-x-auto" aria-label="Token usage over time">
    <svg viewBox={`0 0 ${width} ${height}`} className="min-w-[600px] w-full" role="img" aria-label="Token usage line chart">
      <line x1={padding} x2={width - padding} y1={height - padding} y2={height - padding} className="stroke-border" />
      <polyline points={points} fill="none" className="stroke-brand" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      {data.map((point, index) => {
        const x = data.length === 1 ? width / 2 : padding + (index / (data.length - 1)) * (width - padding * 2);
        const y = height - padding - (point.value / maximum) * (height - padding * 2);
        return <circle key={point.startingAt} cx={x} cy={y} r="3" className="fill-brand"><title>{`${dateTime(point.startingAt)}: ${tokens(point.value)} tokens`}</title></circle>;
      })}
    </svg>
    <div className="mt-2 flex justify-between gap-3 text-xs text-fg-muted">
      {labels.map((point) => <span key={point.startingAt}>{dateTime(point.startingAt)}</span>)}
    </div>
  </div>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <section className="rounded-lg border border-border bg-bg p-4"><p className="text-sm text-fg-muted">{label}</p><p className="mt-3 text-2xl font-semibold tracking-tight text-fg">{value}</p></section>;
}
