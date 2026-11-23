export interface TemporalStatus { temporal: { adapter: "temporal" | "in-memory"; connected: boolean; namespace?: string; taskQueue?: string; }; }

/** Shared operational status: Console never connects to Temporal directly. */
export function TemporalStatusCard({ status }: { status: TemporalStatus["temporal"] | null }) {
  return <section className="mb-4 rounded-lg border p-4 text-sm">{status === null ? "Checking Temporal adapter…" : status.connected ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="font-medium text-green-700">Temporal connected</span><span className="text-fg-muted">Namespace: {status.namespace}</span><span className="text-fg-muted">Task queue: {status.taskQueue}</span></div> : <div><span className="font-medium text-amber-700">Temporal is not configured</span><p className="mt-1 text-fg-muted">main-node is using the in-memory adapter or cannot reach Temporal. Configure Temporal before starting durable workflows.</p></div>}</section>;
}
