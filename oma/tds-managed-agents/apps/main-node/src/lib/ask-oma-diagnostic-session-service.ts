import type { AskOmaBuilderConversation, AskOmaBuilderSummary, AskOmaBuilderTurnResult } from "@open-managed-agents/api-types";
import type { AgentRow } from "@open-managed-agents/agents-store";
import { builderAgentCatalog, normalizeAgentRecommendations } from "./ask-oma-builder-agents.js";
import type { EvalRunRow } from "@open-managed-agents/evals-store";
import type { SessionRow, SessionService } from "@open-managed-agents/sessions-store";
import type { SessionRouter } from "@open-managed-agents/session-runtime";
import type { EnvironmentConfig, SessionEvent, UserMessageEvent } from "@open-managed-agents/shared";
import type { AgentConfig } from "@open-managed-agents/shared";
import { buildAskOmaAgentInspectionEvidence } from "./ask-oma-agent-inspection.js";
import type { AskOmaEvidenceBuilder } from "./ask-oma-evidence-builder.js";
import {
  renderAskOmaDiagnosticReport,
  resolveAskOmaDiagnosticReport,
  type AskOmaDiagnosticReport,
} from "./ask-oma-diagnostic-report.js";
import { createAskOmaAgentInspectionAgent, createAskOmaBuilderAgent, createAskOmaBuilderConversationAgent, createAskOmaDiagnosticAgent, createAskOmaDiagnosticEnvironment, createAskOmaReadAgent } from "./ask-oma-diagnostic-agent.js";
import { AskOmaDiagnosticSessionStore } from "./ask-oma-diagnostic-session-store.js";

export interface AskOmaSessionPrincipal {
  type: "user" | "api_key" | "service" | "system";
  id: string;
}

export interface AskOmaHistoryEntry {
  id: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string | null;
  kind: "diagnostic" | "builder" | "read";
  target: AskOmaDiagnosticTarget | null;
}

const OMA_PLATFORM_PRINCIPAL: AskOmaSessionPrincipal = { type: "system", id: "oma_platform" };

type AskOmaMetadata = Record<string, unknown> & {
  internal: true;
  ask_oma_requested_by?: AskOmaSessionPrincipal;
};

function askOmaMetadata(createdBy: AskOmaSessionPrincipal | undefined, values: Record<string, unknown>): AskOmaMetadata {
  return {
    internal: true,
    ...values,
    ...(createdBy ? { ask_oma_requested_by: createdBy } : {}),
  };
}

/**
 * The private Ask OMA session keeps its machine-readable turns for auditing,
 * but the History API deliberately returns the already-rendered transcript.
 * This prevents a second UI from accidentally exposing the model's diagnostic
 * JSON contract as end-user prose.
 */
export interface AskOmaHistoryTranscriptEntry {
  role: "user" | "assistant";
  text: string;
}

export interface AskOmaBuilderAvailableSkill {
  skill_id: string;
  name: string;
  description: string;
}

export interface AskOmaBuilderAvailableConnection {
  connection_id: string;
  name: string;
  description: string;
  systems: string[];
  data: string[];
}

export type AskOmaDiagnosticTarget =
  | { type: "eval_run"; id: string }
  | { type: "session"; id: string }
  | { type: "agent"; id: string };

/** A bounded, user-facing failure from a private Ask OMA session. */
export class AskOmaSessionResponseError extends Error {
  constructor(
    readonly code:
      | "ask_oma_session_failed"
      | "ask_oma_response_timeout"
      | "ask_oma_builder_not_found"
      | "ask_oma_builder_invalid_response",
    readonly status: 404 | 502 | 504,
    readonly retryable: boolean,
    message: string,
  ) {
    super(message);
    this.name = "AskOmaSessionResponseError";
  }
}

export class AskOmaDiagnosticSessionService {
  constructor(private readonly deps: {
    sessions: SessionService;
    router: SessionRouter;
    store: AskOmaDiagnosticSessionStore;
    evidence: AskOmaEvidenceBuilder;
    listAvailableAgents?: (input: {
      tenantId: string;
      actor: { type: "user" | "api_key"; id: string };
    }) => Promise<AgentRow[]>;
    resolveModelId: (tenantId: string) => Promise<string>;
    /** Resolves the tenant's real Built-in Quick Start environment for Ask OMA Sessions. */
    resolveEnvironment?: (tenantId: string) => Promise<EnvironmentConfig>;
    /** Enqueue an already-persisted user message on the standard Session work path. */
    enqueueSession: (input: { tenantId: string; sessionId: string }) => Promise<void>;
    waitMs?: number;
  }) {}

  async analyze(input: { tenantId: string; run: EvalRunRow; question: string; createdBy?: AskOmaSessionPrincipal }): Promise<{ answer: string; report: AskOmaDiagnosticReport; session_id: string }> {
    const evidence = await this.deps.evidence.buildRun({ tenantId: input.tenantId, run: input.run });
    return this.analyzeEvidence({ tenantId: input.tenantId, targetKey: input.run.id, target: { type: "eval_run", id: input.run.id }, evidence, question: input.question, createdBy: input.createdBy });
  }

  async draftBusinessBrief(input: { tenantId: string; brief: Record<string, unknown>; createdBy?: AskOmaSessionPrincipal; onSessionCreated?: (sessionId: string) => Promise<void> }): Promise<{ draft: Record<string, string>; session_id: string }> {
    const modelId = await this.deps.resolveModelId(input.tenantId);
    const environment = await this.resolveEnvironment(input.tenantId);
    const created = await this.deps.sessions.create({ tenantId: input.tenantId, agentId: "agent_internal_ask_oma_builder", environmentId: environment.id, title: "Ask OMA business brief draft", agentSnapshot: createAskOmaBuilderAgent({ modelId }), environmentSnapshot: environment, metadata: askOmaMetadata(input.createdBy, { ask_oma_builder: true, ask_oma_search_text: searchableText(input.brief) }), createdBy: OMA_PLATFORM_PRINCIPAL });
    await input.onSessionCreated?.(created.session.id);
    await this.deps.router.appendEvent(created.session.id, { type: "user.message", content: [{ type: "text", text: JSON.stringify({ kind: "oma.ask_oma_builder_brief.v1", brief: input.brief }) }] } as SessionEvent);
    await this.enqueueSession(input.tenantId, created.session.id);
    const response = await this.waitForMessage(created.session.id, { messages: 0, errors: 0 });
    await this.updateSearchText(input.tenantId, created.session.id, [input.brief, response]);
    const parsed = JSON.parse(response) as Record<string, unknown>;
    return { draft: Object.fromEntries(["name", "audience", "business_goal", "output_format", "rationale"].map((key) => [key, typeof parsed[key] === "string" ? parsed[key] : ""])), session_id: created.session.id };
  }

  /** Start a durable, user-owned Builder conversation on the standard Session substrate. */
  async startBuilderConversation(input: {
    tenantId: string;
    message: string;
    createdBy: AskOmaSessionPrincipal;
    draftContext?: unknown;
    documentAnalysis?: Record<string, unknown>;
    /** A credential-free configuration baseline for an existing Agent edit. */
    agentContext?: Record<string, unknown>;
    sessionEvidence?: unknown[];
    /** Server-authorized Skill catalog exposed to the Builder for this turn. */
    availableSkills?: AskOmaBuilderAvailableSkill[];
    availableConnections?: AskOmaBuilderAvailableConnection[];
  }): Promise<AskOmaBuilderTurnResult> {
    const modelId = await this.deps.resolveModelId(input.tenantId);
    const environment = await this.resolveEnvironment(input.tenantId);
    const created = await this.deps.sessions.create({
      tenantId: input.tenantId,
      agentId: "agent_internal_ask_oma_builder_conversation",
      environmentId: environment.id,
      title: "Ask OMA Agent Builder conversation",
      agentSnapshot: createAskOmaBuilderConversationAgent({ modelId }),
      environmentSnapshot: environment,
      metadata: askOmaMetadata(input.createdBy, {
        ask_oma_builder: true,
        ask_oma_builder_conversation: true,
        ask_oma_search_text: input.message,
      }),
      createdBy: OMA_PLATFORM_PRINCIPAL,
    });
    return this.appendBuilderTurn({
      tenantId: input.tenantId,
      sessionId: created.session.id,
      message: input.message,
      createdBy: input.createdBy,
      documentAnalysis: input.documentAnalysis,
      draftContext: input.draftContext,
      agentContext: input.agentContext,
      sessionEvidence: input.sessionEvidence,
      availableSkills: input.availableSkills,
      availableConnections: input.availableConnections,
    });
  }

  async continueBuilderConversation(input: {
    tenantId: string;
    sessionId: string;
    message: string;
    createdBy: AskOmaSessionPrincipal;
    draftContext?: unknown;
    documentAnalysis?: Record<string, unknown>;
    agentContext?: Record<string, unknown>;
    sessionEvidence?: unknown[];
    availableSkills?: AskOmaBuilderAvailableSkill[];
    availableConnections?: AskOmaBuilderAvailableConnection[];
  }): Promise<AskOmaBuilderTurnResult> {
    return this.appendBuilderTurn(input);
  }

  async getBuilderConversation(input: {
    tenantId: string;
    sessionId: string;
    createdBy: AskOmaSessionPrincipal;
    availableSkills?: AskOmaBuilderAvailableSkill[];
    availableConnections?: AskOmaBuilderAvailableConnection[];
  }): Promise<AskOmaBuilderConversation | null> {
    const session = await this.deps.sessions.get({ tenantId: input.tenantId, sessionId: input.sessionId });
    if (!session || !this.isBuilderConversationOwnedBy(session, input.createdBy)) return null;
    const page = await this.deps.router.getEvents(input.sessionId, { limit: 2_000 });
    const events = page.data as unknown as SessionEvent[];
    const summary = builderSummaryFromEvents(events, input.availableSkills, input.availableConnections);
    // Only the server-normalized projection contains trusted version and prerequisite data.
    // Recheck current access and archive state, while keeping the recommended version fixed.
    const stored = session.metadata?.ask_oma_builder_summary as Partial<AskOmaBuilderSummary> | undefined;
    if (stored?.agent_recommendations?.length) {
      const activeIds = new Set((await this.listBuilderAgents(input)).map((agent) => agent.id));
      summary.agent_recommendations = stored.agent_recommendations.filter((agent) => activeIds.has(agent.agent_id));
    }
    return {
      session_id: input.sessionId,
      transcript: events.flatMap((event) => {
        if (event.type !== "user.message" && event.type !== "agent.message") return [];
        const text = historyTranscriptText(event);
        return text ? [{ role: event.type === "user.message" ? "user" as const : "assistant" as const, text }] : [];
      }),
      summary,
    };
  }

  async explain(input: { tenantId: string; question: string; createdBy: AskOmaSessionPrincipal; onSessionCreated?: (sessionId: string) => Promise<void> }): Promise<{ answer: string; session_id: string }> {
    const modelId = await this.deps.resolveModelId(input.tenantId);
    const environment = await this.resolveEnvironment(input.tenantId);
    const created = await this.deps.sessions.create({
      tenantId: input.tenantId,
      agentId: "agent_internal_ask_oma_read",
      environmentId: environment.id,
      title: "Ask OMA explanation",
      agentSnapshot: createAskOmaReadAgent({ modelId }),
      environmentSnapshot: environment,
      metadata: askOmaMetadata(input.createdBy, { ask_oma_read: "explain", ask_oma_search_text: input.question }),
      createdBy: OMA_PLATFORM_PRINCIPAL,
    });
    await input.onSessionCreated?.(created.session.id);
    await this.deps.router.appendEvent(created.session.id, {
      type: "user.message",
      content: [{ type: "text", text: JSON.stringify({ kind: "oma.ask_oma_read_explain.v1", question: input.question }) }],
    } as SessionEvent);
    await this.enqueueSession(input.tenantId, created.session.id);
    const answer = await this.waitForMessage(created.session.id, { messages: 0, errors: 0 });
    await this.updateSearchText(input.tenantId, created.session.id, [input.question, answer]);
    return { answer, session_id: created.session.id };
  }

  async inspectAgent(input: { tenantId: string; agent: AgentConfig; question: string; createdBy: AskOmaSessionPrincipal }): Promise<{ answer: string; report: AskOmaDiagnosticReport; session_id: string }> {
    const modelId = await this.deps.resolveModelId(input.tenantId);
    const evidence = buildAskOmaAgentInspectionEvidence(input.agent);
    const environment = await this.resolveEnvironment(input.tenantId);
    const created = await this.deps.sessions.create({
      tenantId: input.tenantId,
      agentId: "agent_internal_ask_oma_inspect",
      environmentId: environment.id,
      title: `Ask OMA Agent inspection for ${input.agent.id}`,
      agentSnapshot: createAskOmaAgentInspectionAgent({ modelId }),
      environmentSnapshot: environment,
      metadata: askOmaMetadata(input.createdBy, { ask_oma_read: "inspect", ask_oma_target: { type: "agent", id: input.agent.id }, ask_oma_search_text: input.question }),
      createdBy: OMA_PLATFORM_PRINCIPAL,
    });
    await this.deps.router.appendEvent(created.session.id, {
      type: "user.message",
      content: [{ type: "text", text: JSON.stringify({
        kind: "oma.ask_oma_agent_inspection.v1",
        question: input.question,
        evidence,
      }) }],
    } as SessionEvent);
    await this.enqueueSession(input.tenantId, created.session.id);
    const response = await this.waitForMessage(created.session.id, { messages: 0, errors: 0 });
    await this.updateSearchText(input.tenantId, created.session.id, [input.question, response]);
    const report = resolveAskOmaDiagnosticReport({
      getOutput: () => JSON.parse(response) as AskOmaDiagnosticReport,
      text: response,
      evidenceRefs: [],
      evidenceLimitations: evidence.limitations,
    });
    return { answer: renderAskOmaDiagnosticReport(report), report, session_id: created.session.id };
  }

  async analyzeEvidence(input: { tenantId: string; targetKey: string; target?: AskOmaDiagnosticTarget; evidence: { evidence_refs: string[]; limitations: string[] }; question: string; createdBy?: AskOmaSessionPrincipal }): Promise<{ answer: string; report: AskOmaDiagnosticReport; session_id: string }> {
    // User-initiated Ask OMA calls are isolated so the durable history is both
    // attributable and private. The legacy, actor-less path is preserved for
    // existing internal callers that intentionally reuse one Eval Run session.
    const target = input.target ?? { type: "eval_run", id: input.targetKey };
    const sessionId = input.createdBy
      ? await this.createSession({ tenantId: input.tenantId, target, createdBy: input.createdBy })
      : await this.ensureSession({ tenantId: input.tenantId, runId: input.targetKey });
    // Capture the boundary before appending so we never return a prior turn's
    // (possibly legacy raw-JSON) response as the answer to this question.
    const before = await this.deps.router.getEvents(sessionId, { limit: 2_000 });
    const previous = askOmaEventCounts(before.data as unknown as SessionEvent[]);
    const message: UserMessageEvent = {
      type: "user.message",
      content: [{ type: "text", text: JSON.stringify({
        kind: "oma.ask_oma_diagnostic_evidence.v1",
        question: input.question,
        evidence: input.evidence,
      }) }],
    };
    await this.deps.router.appendEvent(sessionId, message as SessionEvent);
    await this.enqueueSession(input.tenantId, sessionId);
    const response = await this.waitForMessage(sessionId, previous);
    await this.updateSearchText(input.tenantId, sessionId, [input.question, response]);
    const report = resolveAskOmaDiagnosticReport({
      getOutput: () => JSON.parse(response) as AskOmaDiagnosticReport,
      text: response,
      evidenceRefs: input.evidence.evidence_refs,
      evidenceLimitations: input.evidence.limitations,
    });
    if (!input.createdBy) await this.deps.store.touch({ tenantId: input.tenantId, runId: input.targetKey });
    return { answer: renderAskOmaDiagnosticReport(report), report, session_id: sessionId };
  }

  async listHistory(input: { tenantId: string; createdBy: AskOmaSessionPrincipal; limit?: number; includeActivityArchived?: boolean }): Promise<AskOmaHistoryEntry[]> {
    const limit = input.limit ?? 100;
    const sessions = await this.deps.sessions.list({
      tenantId: input.tenantId,
      includeArchived: true,
      order: "desc",
      limit: Math.max(100, Math.min(1_000, limit * 10)),
    });
    return sessions.flatMap((session) => this.toHistoryEntry(session, input.createdBy, input.includeActivityArchived) ?? []).slice(0, limit);
  }

  async listHistoryPage(input: { tenantId: string; createdBy: AskOmaSessionPrincipal; limit?: number; cursor?: string; includeActivityArchived?: boolean; activityArchived?: boolean; kind?: AskOmaHistoryEntry["kind"]; status?: string; q?: string; createdAfter?: string; createdBefore?: string; order?: "asc" | "desc" }): Promise<{ data: AskOmaHistoryEntry[]; nextCursor?: string }> {
    const limit = input.limit ?? 50;
    const query = input.q?.trim().toLowerCase();
    let entries: AskOmaHistoryEntry[] = [];
    let cursor = input.cursor;
    // Ask OMA sessions are interleaved with ordinary workspace sessions. Walk
    // several stable session pages to fill one activity page while retaining a
    // cursor for the next request; this avoids a fixed global history window.
    for (let pages = 0; pages < 10; pages += 1) {
      const page = await this.deps.sessions.listPage({ tenantId: input.tenantId, includeArchived: true, limit, cursor, order: input.order });
      const pageEntries: AskOmaHistoryEntry[] = [];
      for (const session of page.items) {
        const entry = this.toHistoryEntry(session, input.createdBy, input.includeActivityArchived || input.activityArchived === true);
        if (!entry || (input.kind && entry.kind !== input.kind) || (input.status && entry.status !== input.status)) continue;
        if (input.activityArchived !== undefined && Boolean(session.metadata?.ask_oma_activity_archived) !== input.activityArchived) continue;
        if ((input.createdAfter && entry.created_at < input.createdAfter) || (input.createdBefore && entry.created_at > input.createdBefore)) continue;
        const searchable = [entry.title, historyKindLabel(entry), entry.target?.id ?? "", typeof session.metadata?.ask_oma_search_text === "string" ? session.metadata.ask_oma_search_text : ""].join(" ").toLowerCase();
        if (query && !searchable.includes(query)) continue;
        pageEntries.push(entry);
      }
      entries.push(...pageEntries);
      cursor = page.nextCursor;
      // Continue through ordinary-session pages so a sparse date range still
      // arrives as one useful result page. Load more is reserved for a real
      // volume of matching Ask OMA output, not merely another source page.
      if (entries.length >= limit || !cursor) break;
    }
    return { data: entries, ...(cursor ? { nextCursor: cursor } : {}) };
  }

  async getHistory(input: { tenantId: string; createdBy: AskOmaSessionPrincipal; sessionId: string; includeActivityArchived?: boolean }): Promise<{ entry: AskOmaHistoryEntry; transcript: AskOmaHistoryTranscriptEntry[] } | null> {
    const session = await this.deps.sessions.get({ tenantId: input.tenantId, sessionId: input.sessionId });
    if (!session) return null;
    const entry = this.toHistoryEntry(session, input.createdBy, input.includeActivityArchived);
    if (!entry) return null;
    const page = await this.deps.router.getEvents(input.sessionId, { limit: 2_000 });
    const events = (page.data as unknown as SessionEvent[]).filter(
      (event): event is Extract<SessionEvent, { type: "user.message" | "agent.message" }> =>
        event.type === "user.message" || event.type === "agent.message",
    );
    return {
      entry,
      transcript: events.flatMap((event) => {
        const text = historyTranscriptText(event);
        return text ? [{ role: event.type === "user.message" ? "user" as const : "assistant" as const, text }] : [];
      }),
    };
  }

  /** Hide a personal activity without deleting its session evidence or target resource. */
  async setHistoryArchived(input: { tenantId: string; createdBy: AskOmaSessionPrincipal; sessionIds: string[]; archived: boolean }): Promise<{ updated: string[]; missing: string[]; failed: string[] }> {
    const updated: string[] = [];
    const missing: string[] = [];
    const failed: string[] = [];
    for (const sessionId of [...new Set(input.sessionIds)]) {
      const session = await this.deps.sessions.get({ tenantId: input.tenantId, sessionId });
      if (!session || !this.toHistoryEntry(session, input.createdBy, true)) {
        missing.push(sessionId);
        continue;
      }
      try {
        await this.deps.sessions.update({
          tenantId: input.tenantId,
          sessionId,
          metadata: { ask_oma_activity_archived: input.archived },
        });
        updated.push(sessionId);
      } catch {
        failed.push(sessionId);
      }
    }
    return { updated, missing, failed };
  }

  async archiveForRun(input: { tenantId: string; runId: string }): Promise<void> {
    const mapping = await this.deps.store.get(input);
    if (!mapping || mapping.archived_at !== null) return;
    await this.deps.sessions.archive({ tenantId: input.tenantId, sessionId: mapping.session_id });
    await this.deps.store.archive(input);
  }

  async archiveExpired(): Promise<void> {
    for (const mapping of await this.deps.store.listExpired()) {
      await this.deps.sessions.archive({ tenantId: mapping.tenant_id, sessionId: mapping.session_id });
      await this.deps.store.archive({ tenantId: mapping.tenant_id, runId: mapping.eval_run_id });
    }
  }

  private async ensureSession(input: { tenantId: string; runId: string }): Promise<string> {
    const existing = await this.deps.store.get(input);
    if (existing && existing.archived_at === null) {
      // Internal diagnostic sessions created by an earlier deployment can be
      // terminal (for example after a disabled runner or a provider error).
      // Reusing one makes the public Eval Run endpoint fail with a generic
      // 500 when appendEvent rejects it. Retire it and create a fresh
      // diagnostic session instead.
      const session = await this.deps.sessions.get({
        tenantId: input.tenantId,
        sessionId: existing.session_id,
      });
      if (session && session.status !== "terminated") return existing.session_id;
      await this.deps.store.archive(input);
    }
    const created = await this.createSession({
      tenantId: input.tenantId,
      target: { type: "eval_run", id: input.runId },
    });
    await this.deps.store.create({ tenantId: input.tenantId, runId: input.runId, sessionId: created });
    return created;
  }

  private async appendBuilderTurn(input: {
    tenantId: string;
    sessionId: string;
    message: string;
    createdBy: AskOmaSessionPrincipal;
    draftContext?: unknown;
    documentAnalysis?: Record<string, unknown>;
    agentContext?: Record<string, unknown>;
    sessionEvidence?: unknown[];
    availableSkills?: AskOmaBuilderAvailableSkill[];
    availableConnections?: AskOmaBuilderAvailableConnection[];
  }): Promise<AskOmaBuilderTurnResult> {
    const session = await this.deps.sessions.get({ tenantId: input.tenantId, sessionId: input.sessionId });
    if (!session || !this.isBuilderConversationOwnedBy(session, input.createdBy)) {
      throw new AskOmaSessionResponseError("ask_oma_builder_not_found", 404, false, "Ask OMA Builder conversation was not found.");
    }
    const availableAgents = builderAgentCatalog(await this.listBuilderAgents(input), input.message);
    const draftContext = normalizeBuilderDraftContext(input.draftContext, input.availableSkills, input.availableConnections);
    const before = await this.deps.router.getEvents(input.sessionId, { limit: 2_000 });
    const previous = askOmaEventCounts(before.data as unknown as SessionEvent[]);
    await this.deps.router.appendEvent(input.sessionId, {
      type: "user.message",
      content: [{ type: "text", text: JSON.stringify({
        kind: "oma.ask_oma_builder_conversation_turn.v1",
        message: input.message.trim(),
        ...(input.documentAnalysis ? { document_analysis: input.documentAnalysis } : {}),
        ...(input.agentContext ? { agent_context: input.agentContext } : {}),
        ...(input.sessionEvidence !== undefined ? { session_evidence: input.sessionEvidence } : {}),
        ...(draftContext ? { draft_context: draftContext } : {}),
        available_skills: input.availableSkills ?? [],
        available_connections: input.availableConnections ?? [],
        available_agents: availableAgents,
      }) }],
    } as SessionEvent);
    await this.enqueueSession(input.tenantId, input.sessionId);
    const raw = await this.waitForMessage(input.sessionId, previous);
    const parsed = parseBuilderConversationResponse(raw, input.availableSkills, input.availableConnections, availableAgents);
    await this.deps.sessions.update({
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      metadata: {
        ask_oma_builder_summary: parsed.summary,
        ask_oma_search_text: searchableText([input.message, parsed.reply, parsed.summary]),
      },
    });
    const conversation = await this.getBuilderConversation(input);
    if (!conversation) throw new AskOmaSessionResponseError("ask_oma_builder_not_found", 404, false, "Ask OMA Builder conversation was not found.");
    return { ...conversation, reply: parsed.reply };
  }

  private async listBuilderAgents(input: { tenantId: string; createdBy: AskOmaSessionPrincipal }): Promise<AgentRow[]> {
    const { tenantId, createdBy } = input;
    if (createdBy.type !== "user" && createdBy.type !== "api_key") return [];
    return await this.deps.listAvailableAgents?.({ tenantId, actor: { type: createdBy.type, id: createdBy.id } }) ?? [];
  }

  private isBuilderConversationOwnedBy(session: SessionRow, createdBy: AskOmaSessionPrincipal): boolean {
    const metadata = session.metadata;
    const requestedBy = metadata?.ask_oma_requested_by;
    return metadata?.internal === true
      && metadata.ask_oma_builder_conversation === true
      && isAskOmaSessionPrincipal(requestedBy)
      && requestedBy.type === createdBy.type
      && requestedBy.id === createdBy.id;
  }

  private async createSession(input: { tenantId: string; target: AskOmaDiagnosticTarget; createdBy?: AskOmaSessionPrincipal }): Promise<string> {
    const modelId = await this.deps.resolveModelId(input.tenantId);
    const environment = await this.resolveEnvironment(input.tenantId);
    const created = await this.deps.sessions.create({
      tenantId: input.tenantId,
      agentId: "agent_internal_ask_oma_diagnostic",
      environmentId: environment.id,
      title: `Ask OMA diagnostic for ${input.target.type === "eval_run" ? "Eval Run" : input.target.type === "session" ? "Session" : "Agent"} ${input.target.id}`,
      agentSnapshot: createAskOmaDiagnosticAgent({ modelId }),
      environmentSnapshot: environment,
      metadata: askOmaMetadata(input.createdBy, {
        ask_oma_diagnostic: true,
        ask_oma_target: input.target,
        ...(input.target.type === "eval_run" ? { eval_run_id: input.target.id } : {}),
      }),
      createdBy: OMA_PLATFORM_PRINCIPAL,
    });
    return created.session.id;
  }

  private async resolveEnvironment(tenantId: string): Promise<EnvironmentConfig> {
    // The fallback keeps lightweight unit-test fakes self-contained. Main Node
    // always injects EmbeddedQuickStartEnvironment, which materializes a real
    // tenant environment before any Ask OMA Session is created.
    return this.deps.resolveEnvironment?.(tenantId) ?? createAskOmaDiagnosticEnvironment();
  }

  private toHistoryEntry(session: SessionRow, createdBy: AskOmaSessionPrincipal, includeActivityArchived = false): AskOmaHistoryEntry | null {
    const metadata = session.metadata;
    const requestedBy = metadata?.ask_oma_requested_by;
    const isOwned = (session.created_by_type === createdBy.type && session.created_by_id === createdBy.id)
      || (isAskOmaSessionPrincipal(requestedBy) && requestedBy.type === createdBy.type && requestedBy.id === createdBy.id);
    if (!isOwned || metadata?.internal !== true || (!includeActivityArchived && metadata.ask_oma_activity_archived === true)) return null;
    if (metadata.ask_oma_diagnostic === true && isAskOmaDiagnosticTarget(metadata.ask_oma_target)) {
      return {
        id: session.id,
        title: session.title,
        status: session.status,
        created_at: session.created_at,
        updated_at: session.updated_at,
        kind: "diagnostic",
        target: metadata.ask_oma_target,
      };
    }
    // Sessions created before the explicit target contract are Eval Run
    // diagnostics. Keep their history readable without treating arbitrary
    // metadata as a target.
    if (metadata.ask_oma_diagnostic === true && typeof metadata.eval_run_id === "string") {
      return {
        id: session.id,
        title: session.title,
        status: session.status,
        created_at: session.created_at,
        updated_at: session.updated_at,
        kind: "diagnostic",
        target: { type: "eval_run", id: metadata.eval_run_id },
      };
    }
    if (metadata.ask_oma_builder === true) {
      return {
        id: session.id,
        title: session.title,
        status: session.status,
        created_at: session.created_at,
        updated_at: session.updated_at,
        kind: "builder",
        target: null,
      };
    }
    if (metadata.ask_oma_read === "explain") {
      return {
        id: session.id,
        title: session.title,
        status: session.status,
        created_at: session.created_at,
        updated_at: session.updated_at,
        kind: "read",
        target: null,
      };
    }
    if (metadata.ask_oma_read === "inspect" && isAskOmaDiagnosticTarget(metadata.ask_oma_target)) {
      return {
        id: session.id,
        title: session.title,
        status: session.status,
        created_at: session.created_at,
        updated_at: session.updated_at,
        kind: "read",
        target: metadata.ask_oma_target,
      };
    }
    return null;
  }

  private async updateSearchText(tenantId: string, sessionId: string, values: unknown[]): Promise<void> {
    try {
      await this.deps.sessions.update({ tenantId, sessionId, metadata: { ask_oma_search_text: searchableText(values) } });
    } catch {
      // Search indexing improves discovery but must never hide a completed Ask OMA response.
    }
  }

  private async enqueueSession(tenantId: string, sessionId: string): Promise<void> {
    await this.deps.enqueueSession({ tenantId, sessionId });
  }

  private async waitForMessage(sessionId: string, previous: { messages: number; errors: number }): Promise<string> {
    // Reasoning models can legitimately take longer than a normal chat turn.
    // Keep this bounded and configurable, but do not misreport an in-progress
    // private session as an immediate platform failure after 45 seconds.
    const deadline = Date.now() + (this.deps.waitMs ?? 120_000);
    while (Date.now() < deadline) {
      const page = await this.deps.router.getEvents(sessionId, { limit: 2_000 });
      const events = page.data as unknown as SessionEvent[];
      const messages = events.filter((event): event is Extract<SessionEvent, { type: "agent.message" }> => event.type === "agent.message");
      if (messages.length > previous.messages) {
        const latest = messages[messages.length - 1]!;
        const text = latest.content.map((block) => block.type === "text" ? block.text : "").join("\n").trim();
        if (text) return text;
      }
      const errors = events.filter((event) => event.type === "session.error");
      if (errors.length > previous.errors) {
        const latestStatus = [...events].reverse().find((event) =>
          event.type === "session.status_running" || event.type === "session.status_idle" || event.type === "session.status_terminated",
        );
        // Another lease can report an open failure while a valid turn is
        // still producing its answer. Prefer that answer; fail only after
        // the in-flight turn has left the running state.
        if (latestStatus?.type === "session.status_running") {
          await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        const latest = errors[errors.length - 1] as { error?: { message?: unknown; retry_status?: unknown } };
        const message = typeof latest.error?.message === "string"
          ? latest.error.message
          : "The private Ask OMA session failed before producing a response.";
        throw new AskOmaSessionResponseError(
          "ask_oma_session_failed",
          502,
          latest.error?.retry_status !== "non_retryable",
          `Ask OMA could not complete this request: ${message}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new AskOmaSessionResponseError(
      "ask_oma_response_timeout",
      504,
      true,
      "Ask OMA is still processing after the response window. Check Ask OMA History for the private session's eventual result, then retry only if it did not complete.",
    );
  }
}

function historyTranscriptText(event: Extract<SessionEvent, { type: "user.message" | "agent.message" }>): string | null {
  const raw = event.content
    .map((block) => block.type === "text" ? block.text : "")
    .join("\n")
    .trim();
  if (!raw) return null;

  const value = parseHistoryJson(raw);
  if (!value) return raw;

  if (event.type === "user.message") {
    if (typeof value.question === "string") return value.question;
    if (typeof value.message === "string") return value.message;
    if (value.brief && typeof value.brief === "object" && !Array.isArray(value.brief)) {
      const request = (value.brief as Record<string, unknown>).request;
      if (typeof request === "string") return request;
    }
    return raw;
  }

  if (typeof value.reply === "string" && value.summary && typeof value.summary === "object") {
    return value.reply;
  }

  if (value.schema_version === "oma.ask-oma-diagnostic-report.v1") {
    const report = resolveAskOmaDiagnosticReport({
      getOutput: () => value as unknown as AskOmaDiagnosticReport,
      text: raw,
      evidenceRefs: [],
      evidenceLimitations: [],
    });
    return renderAskOmaDiagnosticReport(report);
  }
  if (typeof value.business_goal === "string") {
    return [
      "## Agent draft",
      `**Goal:** ${value.business_goal}`,
      typeof value.name === "string" ? `**Name:** ${value.name}` : null,
      typeof value.audience === "string" ? `**For:** ${value.audience}` : null,
      typeof value.output_format === "string" ? `**Output:** ${value.output_format}` : null,
    ].filter((line): line is string => line !== null).join("\n\n");
  }
  return raw;
}

function normalizeBuilderDraftContext(
  value: unknown,
  skills: AskOmaBuilderAvailableSkill[] = [],
  connections: AskOmaBuilderAvailableConnection[] = [],
) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const draft = value as Record<string, unknown>;
  const strings = (field: string, max: number) => Array.isArray(draft[field])
    ? draft[field].filter((entry): entry is string => typeof entry === "string" && Boolean(entry.trim()))
      .slice(0, max).map((entry) => entry.trim().slice(0, 300))
    : [];
  const availableSkills = new Set(skills.map((skill) => skill.skill_id));
  const availableConnections = new Set(connections.map((connection) => connection.connection_id));
  return {
    task_gaps: strings("task_gaps", 5),
    selected_skill_ids: strings("selected_skill_ids", 100).filter((id) => availableSkills.has(id)),
    selected_connection_ids: strings("selected_connection_ids", 50).filter((id) => availableConnections.has(id)),
  };
}

const EMPTY_BUILDER_SUMMARY: AskOmaBuilderSummary = {
  agent_name: "",
  business_goal: "",
  audience: "",
  inputs: [],
  outputs: [],
  constraints: [],
  confirmed: [],
  suggestions: [],
  open_questions: [],
  source_notes: [],
  agent_recommendations: [],
  skill_recommendations: [],
  connection_recommendations: [],
};

function parseBuilderConversationResponse(
  raw: string,
  availableSkills: AskOmaBuilderAvailableSkill[] | undefined,
  availableConnections: AskOmaBuilderAvailableConnection[] | undefined,
  availableAgents: ReturnType<typeof builderAgentCatalog>,
): { reply: string; summary: AskOmaBuilderSummary } {
  const value = parseHistoryJson(raw);
  if (!value || typeof value.reply !== "string" || !value.reply.trim()) {
    throw new AskOmaSessionResponseError(
      "ask_oma_builder_invalid_response",
      502,
      true,
      "Ask OMA returned an invalid Builder response. No Agent draft was created; please retry this turn.",
    );
  }
  return {
    reply: value.reply.trim(),
    summary: normalizeBuilderSummary(value.summary, availableSkills, availableConnections, availableAgents),
  };
}

function normalizeBuilderSummary(
  value: unknown,
  availableSkills?: AskOmaBuilderAvailableSkill[],
  availableConnections?: AskOmaBuilderAvailableConnection[],
  availableAgents: ReturnType<typeof builderAgentCatalog> = [],
): AskOmaBuilderSummary {
  const record = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const list = (key: keyof Omit<AskOmaBuilderSummary, "agent_name" | "business_goal" | "audience">) =>
    Array.isArray(record[key]) ? record[key].filter((item): item is string => typeof item === "string").slice(0, 20) : [];
  const allowedSkillIds = new Set((availableSkills ?? []).map((skill) => skill.skill_id));
  const skillRecommendations = Array.isArray(record.skill_recommendations)
    ? record.skill_recommendations.flatMap((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      const recommendation = value as Record<string, unknown>;
      if (typeof recommendation.skill_id !== "string" || !allowedSkillIds.has(recommendation.skill_id)) return [];
      if (typeof recommendation.reason !== "string" || !recommendation.reason.trim()) return [];
      return [{ skill_id: recommendation.skill_id, reason: recommendation.reason.trim().slice(0, 500) }];
    }).filter((recommendation, index, all) => all.findIndex((item) => item.skill_id === recommendation.skill_id) === index).slice(0, 6)
    : [];
  const allowedConnectionIds = new Set((availableConnections ?? []).map((connection) => connection.connection_id));
  const connectionRecommendations = Array.isArray(record.connection_recommendations)
    ? record.connection_recommendations.flatMap((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      const recommendation = value as Record<string, unknown>;
      if (typeof recommendation.connection_id !== "string" || !allowedConnectionIds.has(recommendation.connection_id)) return [];
      if (typeof recommendation.reason !== "string" || !recommendation.reason.trim()) return [];
      return [{ connection_id: recommendation.connection_id, reason: recommendation.reason.trim().slice(0, 500) }];
    }).filter((recommendation, index, all) => all.findIndex((item) => item.connection_id === recommendation.connection_id) === index).slice(0, 6)
    : [];
  return {
    agent_name: typeof record.agent_name === "string" ? record.agent_name.trim() : "",
    business_goal: typeof record.business_goal === "string" ? record.business_goal.trim() : "",
    audience: typeof record.audience === "string" ? record.audience.trim() : "",
    inputs: list("inputs"),
    outputs: list("outputs"),
    constraints: list("constraints"),
    confirmed: list("confirmed"),
    suggestions: list("suggestions"),
    open_questions: list("open_questions"),
    source_notes: list("source_notes"),
    agent_recommendations: normalizeAgentRecommendations(record.agent_recommendations, availableAgents),
    skill_recommendations: skillRecommendations,
    connection_recommendations: connectionRecommendations,
  };
}

function builderSummaryFromEvents(events: SessionEvent[], availableSkills?: AskOmaBuilderAvailableSkill[], availableConnections?: AskOmaBuilderAvailableConnection[]): AskOmaBuilderSummary {
  for (const event of [...events].reverse()) {
    if (event.type !== "agent.message") continue;
    const raw = event.content.map((block) => block.type === "text" ? block.text : "").join("\n").trim();
    const value = parseHistoryJson(raw);
    if (value && value.summary && typeof value.summary === "object") return normalizeBuilderSummary(value.summary, availableSkills, availableConnections);
  }
  return { ...EMPTY_BUILDER_SUMMARY };
}

function parseHistoryJson(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function askOmaEventCounts(events: SessionEvent[]): { messages: number; errors: number } {
  return {
    messages: events.filter((event) => event.type === "agent.message").length,
    errors: events.filter((event) => event.type === "session.error").length,
  };
}

function isAskOmaDiagnosticTarget(value: unknown): value is AskOmaDiagnosticTarget {
  return !!value && typeof value === "object" &&
    ((value as { type?: unknown }).type === "eval_run" || (value as { type?: unknown }).type === "session" || (value as { type?: unknown }).type === "agent") &&
    typeof (value as { id?: unknown }).id === "string";
}

function isAskOmaSessionPrincipal(value: unknown): value is AskOmaSessionPrincipal {
  return !!value && typeof value === "object"
    && ["user", "api_key", "service", "system"].includes(String((value as { type?: unknown }).type))
    && typeof (value as { id?: unknown }).id === "string";
}

function historyKindLabel(entry: AskOmaHistoryEntry): string {
  return entry.kind === "builder" ? "agent design draft"
    : entry.kind === "read" && entry.target?.type === "agent" ? "agent configuration inspection"
      : entry.kind === "read" ? "platform explanation"
        : entry.target?.type === "session" ? "session diagnosis" : "evaluation diagnosis";
}

function searchableText(value: unknown): string {
  try {
    return JSON.stringify(value).slice(0, 8_000);
  } catch {
    return "";
  }
}
