import type { SqlClient } from "@open-managed-agents/sql-client";

interface SessionEventRow {
  seq: number;
  type: string;
  data: string;
  ts: number;
  processed_at: number | null;
  cancelled_at: number | null;
  session_thread_id: string | null;
  client_event_id: string | null;
  model_admitted_after_seq: number | null;
}

/** Copy one immutable event prefix into an empty Session log atomically. */
export async function copySessionEventPrefix(
  sql: SqlClient,
  input: { sourceSessionId: string; branchSessionId: string; responseSeq: number },
): Promise<void> {
  const source = await sql.prepare(
    `SELECT seq, type, data, ts, processed_at, cancelled_at, session_thread_id, client_event_id, model_admitted_after_seq
       FROM session_events WHERE session_id = ? AND seq <= ? ORDER BY seq`,
  ).bind(input.sourceSessionId, input.responseSeq).all<SessionEventRow>();
  const rows = source.results ?? [];
  if (!rows.length || rows[rows.length - 1]?.seq !== input.responseSeq) {
    throw new Error("Branch response event prefix is incomplete");
  }
  await sql.batch([...rows.map((event) => sql.prepare(
    `INSERT INTO session_events (session_id, seq, type, data, ts, processed_at, cancelled_at, session_thread_id, client_event_id, model_admitted_after_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(input.branchSessionId, event.seq, event.type, event.data, event.ts, event.processed_at,
    event.cancelled_at, event.session_thread_id, event.client_event_id, event.model_admitted_after_seq)),
  sql.prepare(
    `INSERT INTO session_branch_execution_boundaries (session_id, inherited_through_seq) VALUES (?, ?)
     ON CONFLICT(session_id) DO UPDATE SET inherited_through_seq = excluded.inherited_through_seq`,
  ).bind(input.branchSessionId, input.responseSeq)]);
}

export async function removeSessionEventLog(sql: SqlClient, sessionId: string): Promise<void> {
  await sql.batch([
    sql.prepare("DELETE FROM session_events WHERE session_id = ?").bind(sessionId),
    sql.prepare("DELETE FROM session_branch_execution_boundaries WHERE session_id = ?").bind(sessionId),
  ]);
}
