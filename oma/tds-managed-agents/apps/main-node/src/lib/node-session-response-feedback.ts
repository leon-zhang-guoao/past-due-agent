import type {
  ListSessionResponseFeedbackResponse,
  SessionResponseFeedback,
  SessionResponseFeedbackInput,
} from "@open-managed-agents/api-types";
import type { SessionRow } from "@open-managed-agents/sessions-store";
import type { SqlDialect } from "@open-managed-agents/event-log/sql";
import type { SqlClient } from "@open-managed-agents/sql-client";

type Author = SessionResponseFeedback["author"];
type ResponseScope = { tenantId: string; sessionId: string; responseSeq: number; actor: Author };
type FeedbackRow = Omit<SessionResponseFeedback, "author"> & { author_type: Author["type"]; author_id: string };

function toFeedback({ author_type, author_id, ...row }: FeedbackRow): SessionResponseFeedback {
  return { ...row, author: { type: author_type, id: author_id } };
}

export class NodeSessionResponseFeedbackStore {
  constructor(private readonly sql: SqlClient) {}

  async ensureSchema(dialect: SqlDialect): Promise<void> {
    await this.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_response_feedback (
        tenant_id TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        response_seq BIGINT NOT NULL,
        author_type TEXT NOT NULL,
        author_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        agent_version INTEGER NOT NULL,
        rating TEXT NOT NULL CHECK (rating IN ('helpful', 'unhelpful')),
        reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, session_id, author_type, author_id, response_seq)
      );
    `);
    // Node SQLite runs with foreign_keys disabled. Clean up with the same
    // Session-row deletion that drives the Postgres cascade.
    if (dialect === "sqlite") {
      await this.sql.exec(`
        CREATE TRIGGER IF NOT EXISTS delete_session_response_feedback
        AFTER DELETE ON sessions
        BEGIN
          DELETE FROM session_response_feedback WHERE tenant_id = OLD.tenant_id AND session_id = OLD.id;
        END;
      `);
    } else {
      await this.sql.exec("CREATE INDEX IF NOT EXISTS idx_session_response_feedback_session ON session_response_feedback (session_id)");
    }
  }

  /** The caller must authorize read access to the Session before reading feedback. */
  async getForResponse({ tenantId, sessionId, responseSeq, actor }: ResponseScope): Promise<SessionResponseFeedback | null> {
    const row = await this.sql.prepare(`
      SELECT feedback.response_seq, feedback.session_id, feedback.agent_id, feedback.agent_version,
        feedback.author_type, feedback.author_id, feedback.rating, feedback.reason, feedback.created_at, feedback.updated_at
      FROM session_response_feedback feedback
      JOIN session_events event ON event.session_id = feedback.session_id AND event.seq = feedback.response_seq
      WHERE feedback.tenant_id = ? AND feedback.session_id = ? AND feedback.author_type = ?
        AND feedback.author_id = ? AND feedback.response_seq = ? AND event.type = 'agent.message'
    `).bind(tenantId, sessionId, actor.type, actor.id, responseSeq).first<FeedbackRow>();
    return row ? toFeedback(row) : null;
  }

  async list(session: SessionRow, actor: Author): Promise<ListSessionResponseFeedbackResponse> {
    const [sequences, saved] = await Promise.all([
      this.completedResponseSequences(session),
      this.sql.prepare(`
        SELECT response_seq, session_id, agent_id, agent_version, author_type, author_id, rating, reason, created_at, updated_at
        FROM session_response_feedback
        WHERE tenant_id = ? AND session_id = ? AND author_type = ? AND author_id = ?
      `).bind(session.tenant_id, session.id, actor.type, actor.id).all<FeedbackRow>(),
    ]);
    const bySequence = new Map((saved.results ?? []).map((row) => [row.response_seq, toFeedback(row)]));
    return { responses: sequences.map((response_seq) => ({ response_seq, feedback: bySequence.get(response_seq) ?? null })) };
  }

  async set(session: SessionRow, actor: Author, responseSeq: number, input: SessionResponseFeedbackInput): Promise<SessionResponseFeedback | null> {
    const agentVersion = session.agent_snapshot?.version;
    if (!agentVersion || !(await this.completedResponseSequences(session)).includes(responseSeq)) return null;

    const now = new Date().toISOString();
    const row = await this.sql.prepare(`
      INSERT INTO session_response_feedback (
        tenant_id, session_id, response_seq, author_type, author_id, agent_id, agent_version, rating, reason, created_at, updated_at
      )
      SELECT tenant_id, id, ?, ?, ?, agent_id, ?, ?, ?, ?, ?
      FROM sessions WHERE tenant_id = ? AND id = ?
      ON CONFLICT (tenant_id, session_id, author_type, author_id, response_seq) DO UPDATE
      SET rating = excluded.rating,
        reason = CASE WHEN ? = 1 THEN excluded.reason ELSE session_response_feedback.reason END,
        updated_at = excluded.updated_at
      RETURNING response_seq, session_id, agent_id, agent_version, author_type, author_id, rating, reason, created_at, updated_at
    `).bind(responseSeq, actor.type, actor.id, agentVersion, input.rating, input.reason ?? null, now, now,
      session.tenant_id, session.id, input.reason === undefined ? 0 : 1).first<FeedbackRow>();
    return row ? toFeedback(row) : null;
  }

  private async completedResponseSequences(session: SessionRow): Promise<number[]> {
    const agentVersion = session.agent_snapshot?.version;
    if (!session.agent_id || typeof agentVersion !== "number" || !Number.isSafeInteger(agentVersion) || agentVersion < 1) return [];
    const [events, interruptedStreams] = await Promise.all([
      this.sql.prepare(`
        SELECT seq, type, data FROM session_events
        WHERE session_id = ? AND COALESCE(session_thread_id, 'sthr_primary') = 'sthr_primary'
          AND seq > COALESCE((SELECT inherited_through_seq FROM session_branch_execution_boundaries WHERE session_id = ?), 0)
          AND type IN ('agent.message', 'session.status_idle', 'session.status_running',
            'session.status_rescheduled', 'session.status_terminated', 'session.error', 'session.requires_action', 'user.interrupt')
        ORDER BY seq
      `).bind(session.id, session.id).all<{ seq: number; type: string; data: string }>(),
      this.sql.prepare(`
        SELECT message_id FROM session_streams WHERE session_id = ? AND status = 'interrupted'
      `).bind(session.id).all<{ message_id: string }>(),
    ]);
    const interrupted = new Set((interruptedStreams.results ?? []).map(({ message_id }) => message_id));
    const completed: number[] = [];
    let candidate: number | undefined;
    for (const { seq, type, data } of events.results ?? []) {
      if (type === "agent.message") {
        const event = JSON.parse(data) as { content?: Array<{ type: string; text?: string }>; message_id?: string };
        if (event.message_id && interrupted.has(event.message_id)) {
          candidate = undefined;
        } else if (event.content?.some((block) => block.type === "text" && block.text?.trim())) {
          candidate = seq;
        }
        continue;
      }
      // Successful historical turns may lack a stop reason. Every lifecycle
      // boundary consumes the candidate, so approval and idle replay cannot
      // turn an earlier message into a new feedback target.
      if (type === "session.status_idle" && candidate !== undefined) {
        const { stop_reason } = JSON.parse(data) as { stop_reason?: { type?: string } };
        if (!stop_reason || stop_reason.type === "end_turn") completed.push(candidate);
      }
      candidate = undefined;
    }
    return completed;
  }
}
