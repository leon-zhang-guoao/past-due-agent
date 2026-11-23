import { randomUUID } from "node:crypto";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { SessionRow } from "@open-managed-agents/sessions-store";
import type {
  AskOmaBuilderSessionEvidenceSelection, BuilderEvidenceDiscussion, BuilderEvidenceDiscussionEvidence, BuilderEvidenceDiscussionList, BuilderEvidenceDiscussionSummary, BuilderEvidencePreview,
  BuilderEvidenceSource, BuilderEvidenceSubmissionInput, BuilderEvidenceTurn, SessionResponseFeedback,
} from "@open-managed-agents/api-types";
import type { NodeResourceAccess } from "./resource-access.js";
import type { NodeSessionArtifactStore } from "./node-session-artifacts.js";
import type { NodeSessionResponseFeedbackStore } from "./node-session-response-feedback.js";
import { extractAgentResponse } from "./node-response-share.js";

type Actor = SessionResponseFeedback["author"];
type RequestScope = { tenantId: string; actor: Actor };
type Source = BuilderEvidenceSource;
type Selection = { include_response: boolean; trace_seqs: number[]; artifact_ids: string[]; include_feedback: boolean };
type DiscussionRow = Source & {
  id: string;
  agent_id: string | null;
  author_type: Actor["type"];
  author_id: string;
  claimed_type: Actor["type"] | null;
  claimed_id: string | null;
  selection: string;
  reason: string;
  created_at: string;
};
type EventRow = { seq: number; type: string; data: string };
const trajectoryTypes = [
  "agent.message", "agent.tool_use", "agent.tool_result", "agent.mcp_tool_use",
  "agent.mcp_tool_result", "agent.custom_tool_use",
] as const;
const trajectoryLimit = 25;
const artifactLimit = 20;
const artifactId = /^artifact-[a-f0-9]{64}$/;

function excerpt(text: string, limit: number) {
  return { text: text.slice(0, limit), truncated: text.length > limit };
}

function trajectorySummary(row: EventRow) {
  const event = JSON.parse(row.data) as { name?: unknown; content?: unknown };
  const detail = typeof event.name === "string" ? event.name
    : typeof event.content === "string" ? event.content : extractAgentResponse(row.data) ?? "";
  return { seq: Number(row.seq), type: row.type, ...excerpt(detail, 1500) };
}

export class AskOmaBuilderEvidence {
  constructor(private readonly deps: {
    sql: SqlClient;
    sessions: { get(input: { tenantId: string; sessionId: string }): Promise<SessionRow | null> };
    access: NodeResourceAccess;
    artifacts: NodeSessionArtifactStore;
    feedback?: Pick<NodeSessionResponseFeedbackStore, "getForResponse">;
    authDisabled?: boolean;
    answer: (input: { tenantId: string; prompt: string }) => Promise<string>;
  }) {}

  async ensureSchema() {
    await this.deps.sql.exec(`
      CREATE TABLE IF NOT EXISTS ask_oma_builder_evidence_discussions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL, response_seq BIGINT NOT NULL,
        agent_id TEXT, author_type TEXT NOT NULL, author_id TEXT NOT NULL, selection TEXT NOT NULL,
        reason TEXT NOT NULL, created_at TEXT NOT NULL, claimed_type TEXT, claimed_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_builder_evidence_discussions_agent
        ON ask_oma_builder_evidence_discussions (tenant_id, agent_id, id);
    `);
  }

  async submit(scope: RequestScope, input: BuilderEvidenceSubmissionInput): Promise<
    { status: "not_found" | "invalid_selection" } | { status: "created"; discussion: BuilderEvidenceDiscussion }
  > {
    const preview = await this.preview(scope, input);
    if (!preview) return { status: "not_found" };
    const selection: Selection = {
      include_response: input.include_response ?? true,
      trace_seqs: input.trace_seqs ?? [],
      artifact_ids: input.artifact_ids ?? [],
      include_feedback: input.include_feedback ?? false,
    };
    if (selection.trace_seqs.some((seq) => !preview.trajectory.some((event) => event.seq === seq))
      || selection.artifact_ids.some((id) => !preview.artifacts.some((artifact) => artifact.id === id))) {
      return { status: "invalid_selection" };
    }
    const id = randomUUID();
    const created_at = new Date().toISOString();
    await this.deps.sql.prepare(`
      INSERT INTO ask_oma_builder_evidence_discussions
        (id, tenant_id, session_id, response_seq, agent_id, author_type, author_id, selection, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(id, scope.tenantId, input.session_id, input.response_seq, preview.agent_id, scope.actor.type,
      scope.actor.id, JSON.stringify(selection), input.reason, created_at).run();
    const discussion = await this.get(scope, id);
    if (!discussion) return { status: "not_found" };
    return { status: "created", discussion };
  }

  private async getRow(tenantId: string, id: string): Promise<DiscussionRow | null> {
    return this.deps.sql.prepare(`
      SELECT * FROM ask_oma_builder_evidence_discussions WHERE tenant_id = ? AND id = ?
    `).bind(tenantId, id).first<DiscussionRow>();
  }

  private isAuthor(scope: RequestScope, row: DiscussionRow): boolean {
    return row.author_type === scope.actor.type && row.author_id === scope.actor.id;
  }

  private async canMaintain(scope: RequestScope, row: Pick<DiscussionRow, "agent_id">): Promise<boolean> {
    return !!row.agent_id && (this.deps.authDisabled === true
      || await this.deps.access.can(scope.tenantId, scope.actor, "update", "agent", row.agent_id));
  }

  private summary(row: DiscussionRow): BuilderEvidenceDiscussionSummary {
    return {
      id: row.id, agent_id: row.agent_id, reason: row.reason, created_at: row.created_at,
      claimed_by: row.claimed_type && row.claimed_id ? { type: row.claimed_type, id: row.claimed_id } : null,
    };
  }

  async get(scope: RequestScope, id: string): Promise<BuilderEvidenceDiscussion | null> {
    const row = await this.getRow(scope.tenantId, id);
    if (!row) return null;
    const source = { session_id: row.session_id, response_seq: Number(row.response_seq) };
    const viewer = await this.sourceAccess(scope, source);
    const maintainer = viewer !== null && await this.canMaintain(scope, row);
    const own = this.isAuthor(scope, row);
    if (!own && !maintainer) return null;
    const author = { tenantId: scope.tenantId, actor: { type: row.author_type, id: row.author_id } };
    const authorAccess = own ? viewer : await this.sourceAccess(author, source);
    const preview = viewer && authorAccess
      ? await this.project(scope, source, { session: viewer.session, detailed: viewer.detailed && authorAccess.detailed }, author.actor)
      : null;
    const selection = JSON.parse(row.selection) as Selection;
    const summary = this.summary(row);
    const claimant = summary.claimed_by;
    const claimedByViewer = claimant?.type === scope.actor.type && claimant.id === scope.actor.id;
    const canClaim = maintainer && preview !== null
      && (!claimant || (!claimedByViewer && !await this.claimantStillEligible(scope.tenantId, source, row, claimant)));
    return {
      ...summary,
      evidence: preview ? this.select(preview, selection) : null,
      unavailable_reason: preview ? null : "The source Session or reply was deleted or its access changed.",
      can_claim: canClaim,
      can_discuss: preview !== null && (own || (maintainer && claimedByViewer)),
    };
  }

  private async claimantStillEligible(
    tenantId: string, source: Source, row: Pick<DiscussionRow, "agent_id">, actor: Actor,
  ): Promise<boolean> {
    const claimant = { tenantId, actor };
    return !!await this.sourceAccess(claimant, source) && await this.canMaintain(claimant, row);
  }

  async list(scope: RequestScope, input: { agent_id: string; after_id?: string }): Promise<BuilderEvidenceDiscussionList> {
    const pageSize = 30;
    let cursor = input.after_id ?? "";
    const data: BuilderEvidenceDiscussionSummary[] = [];
    const canMaintain = await this.canMaintain(scope, { agent_id: input.agent_id });
    while (data.length <= pageSize) {
      const { results = [] } = await this.deps.sql.prepare(`
        SELECT * FROM ask_oma_builder_evidence_discussions
        WHERE tenant_id = ? AND agent_id = ? AND id > ?
          AND (? = 1 OR (author_type = ? AND author_id = ?))
        ORDER BY id LIMIT ?
      `).bind(scope.tenantId, input.agent_id, cursor, canMaintain ? 1 : 0, scope.actor.type, scope.actor.id, pageSize + 1)
        .all<DiscussionRow>();
      for (const row of results) {
        if (this.isAuthor(scope, row) || await this.sourceAccess(scope, { session_id: row.session_id, response_seq: Number(row.response_seq) })) data.push(this.summary(row));
        if (data.length > pageSize) return { data: data.slice(0, pageSize), next_cursor: data[pageSize - 1]!.id };
      }
      if (results.length <= pageSize) break;
      cursor = results[pageSize]!.id;
    }
    return { data, next_cursor: null };
  }

  async claim(scope: RequestScope, id: string): Promise<
    { status: "not_found" | "conflict" } | { status: "ok"; discussion: BuilderEvidenceDiscussion }
  > {
    const discussion = await this.get(scope, id);
    if (!discussion?.evidence || !await this.canMaintain(scope, discussion)) return { status: "not_found" };
    if (discussion.claimed_by?.type === scope.actor.type && discussion.claimed_by.id === scope.actor.id) {
      return { status: "ok", discussion };
    }
    if (!discussion.can_claim) return { status: "conflict" };
    const previous = discussion.claimed_by;
    await this.deps.sql.prepare(`
      UPDATE ask_oma_builder_evidence_discussions SET claimed_type = ?, claimed_id = ?
      WHERE tenant_id = ? AND id = ?
        AND ((? = 1 AND claimed_type IS NULL AND claimed_id IS NULL) OR (claimed_type = ? AND claimed_id = ?))
    `).bind(scope.actor.type, scope.actor.id, scope.tenantId, id, previous ? 0 : 1, previous?.type ?? null, previous?.id ?? null).run();
    const current = await this.get(scope, id);
    if (!current?.evidence) return { status: "not_found" };
    if (current.claimed_by?.type !== scope.actor.type || current.claimed_by.id !== scope.actor.id) return { status: "conflict" };
    return { status: "ok", discussion: current };
  }

  async discuss(scope: RequestScope, id: string, message: string): Promise<
    { status: "not_found" | "changed" } | { status: "ok"; turn: BuilderEvidenceTurn }
  > {
    const discussion = await this.get(scope, id);
    if (!discussion?.evidence || !discussion.can_discuss) return { status: "not_found" };
    const evidence = discussion.evidence;
    const { evidence: modelEvidence, attachments } = await this.withArtifactExcerpts(scope, evidence);
    const prompt = JSON.stringify({ message, reason: discussion.reason, evidence: modelEvidence, attachments });
    const current = await this.get(scope, id);
    if (!current?.can_discuss || JSON.stringify(current.evidence) !== JSON.stringify(evidence)) return { status: "changed" };
    const reply = await this.deps.answer({ tenantId: scope.tenantId, prompt });
    const after = await this.get(scope, id);
    if (!after?.can_discuss || JSON.stringify(after.evidence) !== JSON.stringify(evidence)) return { status: "changed" };
    return { status: "ok", turn: { reply, limitations: modelEvidence.limitations } };
  }

  /** Load bounded excerpts from a previously authorized, selected evidence projection. */
  async withArtifactExcerpts(scope: RequestScope, evidence: BuilderEvidenceDiscussionEvidence) {
    const attachments = await Promise.all(evidence.artifacts.map(async (artifact) => {
      if (artifact.status !== "available") return { id: artifact.id, excerpt: null };
      const text = await this.artifactText(scope.tenantId, evidence.session_id, artifact);
      return { id: artifact.id, excerpt: text };
    }));
    const limitations = [...evidence.limitations];
    if (attachments.some(({ excerpt }) => !excerpt)) {
      limitations.push("Some selected Artifacts could only be discussed by reference. Their contents were unavailable, unsupported or too large.");
    }
    if (attachments.some(({ excerpt }) => excerpt?.truncated)) limitations.push("Some Artifact excerpts were truncated.");
    return { evidence: { ...evidence, limitations }, attachments };
  }

  /** Resolve selected historical Sessions for the Builder turn; every reference is re-authorized here. */
  async prepareForBuilder(
    scope: RequestScope,
    agentId: string,
    selections: AskOmaBuilderSessionEvidenceSelection[],
  ): Promise<Array<{ evidence: BuilderEvidenceDiscussionEvidence; attachments: Array<{ id: string; excerpt: ReturnType<typeof excerpt> | null }> }> | null> {
    if (selections.length > 5 || new Set(selections.map((item) => item.session_id)).size !== selections.length) return null;
    const prepared = [];
    for (const item of selections) {
      const preview = await this.preview(scope, item);
      if (!preview || preview.agent_id !== agentId) return null;
      const artifactIds = item.artifact_ids ?? [];
      if (artifactIds.length > 5 || new Set(artifactIds).size !== artifactIds.length
        || artifactIds.some((id) => !preview.artifacts.some((artifact) => artifact.id === id && artifact.status === "available"))) return null;
      const traceSeqs = item.include_trajectory
        ? preview.trajectory.slice(-8).map((event) => event.seq)
        : [];
      const selected = this.select(preview, {
        include_response: item.include_response ?? true,
        trace_seqs: traceSeqs,
        artifact_ids: artifactIds,
        include_feedback: item.include_feedback ?? false,
      });
      const withAttachments = await this.withArtifactExcerpts(scope, selected);
      prepared.push(withAttachments);
    }
    return prepared;
  }

  private async artifactText(tenantId: string, sessionId: string, artifact: { id: string; filename: string; size_bytes: number }) {
    if (artifact.size_bytes > 256 * 1024 || !/\.(?:txt|md|csv|tsv|json|log|ya?ml|xml)$/i.test(artifact.filename)) return null;
    const result = await this.deps.artifacts.read(tenantId, sessionId, artifact.id);
    if (!result || result.size > 256 * 1024) return null;
    try {
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await new Response(result.body).arrayBuffer());
      return excerpt(text, 2_500);
    } catch {
      return null;
    }
  }

  private select(preview: BuilderEvidencePreview, selection: Selection): BuilderEvidenceDiscussionEvidence {
    const trajectory = preview.trajectory.filter((event) => selection.trace_seqs.includes(event.seq));
    const artifacts = selection.artifact_ids.map((id) => preview.artifacts.find((artifact) => artifact.id === id)
      ?? { id, status: "unavailable" as const, filename: null, size_bytes: null });
    const limitations = [...preview.limitations];
    if (trajectory.length < selection.trace_seqs.length) limitations.push("Some selected trajectory events are unavailable.");
    if (artifacts.some((artifact) => artifact.status !== "available")) limitations.push("Some selected Artifacts expired, were deleted, or are restricted.");
    if (selection.include_feedback && !preview.feedback) limitations.push("The selected feedback is unavailable.");
    return {
      ...preview,
      // Older saved discussions predate include_response and always included the reply.
      response: selection.include_response !== false ? preview.response : null,
      trajectory,
      artifacts,
      feedback: selection.include_feedback ? preview.feedback : null,
      limitations,
    };
  }

  private async sourceAccess(scope: RequestScope, source: Source) {
    const sequenceIsValid = Number.isSafeInteger(source.response_seq) && source.response_seq > 0;
    if (!sequenceIsValid) return null;
    const session = await this.deps.sessions.get({ tenantId: scope.tenantId, sessionId: source.session_id });
    if (!session || session.metadata?.internal === true) return null;
    if (this.deps.authDisabled) return { session, detailed: true };
    const access = await this.deps.access.sessionEvidenceScope(scope.tenantId, scope.actor, session.id);
    return access ? { session, detailed: access === "detail" } : null;
  }

  private async turn(sessionId: string, responseSeq: number) {
    const { sql } = this.deps;
    // The discussion is attributed to the Agent in the primary Session snapshot.
    const response = await sql.prepare(`
      SELECT seq, type, data FROM session_events
      WHERE session_id = ? AND seq = ? AND type = 'agent.message'
        AND COALESCE(session_thread_id, 'sthr_primary') = 'sthr_primary'
    `).bind(sessionId, responseSeq).first<EventRow>();
    if (!response) return null;
    const start = await sql.prepare(`
      SELECT MAX(seq) AS seq FROM session_events
      WHERE session_id = ? AND seq < ? AND COALESCE(session_thread_id, 'sthr_primary') = 'sthr_primary'
        AND type IN ('user.message', 'session.status_idle', 'session.status_terminated')
    `).bind(sessionId, responseSeq).first<{ seq: number | null }>();
    return { response, after: Number(start?.seq ?? 0) };
  }

  async preview(scope: RequestScope, source: Source): Promise<BuilderEvidencePreview | null> {
    const access = await this.sourceAccess(scope, source);
    return access ? this.project(scope, source, access, scope.actor) : null;
  }

  private async project(
    scope: RequestScope,
    source: Source,
    access: { session: SessionRow; detailed: boolean },
    feedbackAuthor: Actor,
  ): Promise<BuilderEvidencePreview | null> {
    const { session, detailed } = access;
    const { sql, feedback, artifacts } = this.deps;
    const turn = await this.turn(session.id, source.response_seq);
    const text = turn && extractAgentResponse(turn.response.data);
    if (!turn || !text) return null;
    const [trajectory, deliveries, saved] = await Promise.all([
      detailed ? sql.prepare(`
        SELECT seq, type, data FROM session_events WHERE session_id = ? AND seq > ? AND seq < ?
          AND COALESCE(session_thread_id, 'sthr_primary') = 'sthr_primary'
          AND type IN (${trajectoryTypes.map(() => "?").join(", ")})
        ORDER BY seq DESC LIMIT ?
      `).bind(session.id, turn.after, source.response_seq, ...trajectoryTypes, trajectoryLimit + 1).all<EventRow>() : null,
      detailed ? sql.prepare(`
        SELECT DISTINCT artifact_id FROM session_artifact_deliveries
        WHERE tenant_id = ? AND session_id = ? AND response_seq = ? AND artifact_id IS NOT NULL
        ORDER BY artifact_id LIMIT ?
      `).bind(scope.tenantId, session.id, source.response_seq, artifactLimit + 1).all<{ artifact_id: string }>() : null,
      feedback?.getForResponse({ ...scope, actor: feedbackAuthor, sessionId: session.id, responseSeq: source.response_seq }) ?? null,
    ]);
    const rows = trajectory?.results ?? [];
    const artifactRows = deliveries?.results ?? [];
    const selectedArtifacts = artifactRows.slice(0, artifactLimit).filter(({ artifact_id }) => artifactId.test(artifact_id));
    const currentArtifacts = await Promise.all(selectedArtifacts.map(({ artifact_id }) =>
      artifacts.describe(scope.tenantId, session.id, artifact_id),
    ));
    const response = excerpt(text, 8_000);
    const limitations: string[] = [];
    const agentVersion = session.agent_snapshot?.version;
    const version = typeof agentVersion === "number" && Number.isSafeInteger(agentVersion) && agentVersion > 0
      ? agentVersion : null;
    const environmentId = session.environment_id ?? session.environment_snapshot?.id ?? null;
    if (version === null) limitations.push("Original Agent version is unavailable.");
    if (!environmentId) limitations.push("Original Environment is unavailable.");
    if (!detailed) limitations.push("Your Session access covers the reply. Trajectory and Artifacts are restricted.");
    if (rows.length > 0) limitations.push("Trajectory excerpts contain text and tool names. Tool inputs and non-text content are excluded.");
    if (rows.length > trajectoryLimit) limitations.push("Earlier trajectory events were omitted.");
    if (artifactRows.length > artifactLimit) limitations.push("Additional Artifacts were omitted.");
    return {
      session_id: source.session_id,
      response_seq: source.response_seq,
      agent_id: session.agent_id,
      agent_version: version,
      environment_id: environmentId,
      response: { status: "available" as const, ...response },
      trajectory: rows.slice(0, trajectoryLimit).reverse().map(trajectorySummary),
      artifacts: selectedArtifacts.map(({ artifact_id }, index) => {
        const current = currentArtifacts[index];
        return current
          ? { id: artifact_id, status: "available" as const, filename: current.filename, size_bytes: current.size_bytes }
          : { id: artifact_id, status: "unavailable" as const, filename: null, size_bytes: null };
      }),
      feedback: saved && { rating: saved.rating, reason: saved.reason },
      limitations,
    };
  }
}
