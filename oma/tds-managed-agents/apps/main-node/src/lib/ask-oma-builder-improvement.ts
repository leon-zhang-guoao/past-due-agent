import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentService } from "@open-managed-agents/agents-store";
import type {
  BuilderEvidenceDiscussionEvidence, BuilderImprovement, BuilderImprovementDecision, BuilderImprovementProposal,
  BuilderImprovementProposalDraft, BuilderImprovementRetest, BuilderImprovementTarget,
  CreateBuilderImprovementProposalInput,
} from "@open-managed-agents/api-types";
import type { SessionService } from "@open-managed-agents/sessions-store";
import type { AgentConfig } from "@open-managed-agents/shared";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { AskOmaBuilderEvidence } from "./ask-oma-builder-evidence.js";
import type { NodeResourceAccess } from "./resource-access.js";

type Scope = Parameters<AskOmaBuilderEvidence["get"]>[0];
type Candidate = {
  id: string;
  evidence_digest: string;
  draft: string;
  execution: string;
  status: BuilderImprovementProposal["status"];
  published_version: number | null;
  accepted_retest_id: string | null;
  publishing_at: number | null;
  created_at: string;
};
type Retest = Pick<BuilderImprovementRetest, "status" | "reply" | "detail">;
const promotionMarker = "builder_improvement_proposal_id";
const retestTimeoutMs = 30_000;

export class BuilderImprovementError extends Error {
  constructor(readonly status: 404 | 409 | 422 | 502, message: string) {
    super(message);
  }
}

function digest(evidence: BuilderEvidenceDiscussionEvidence) {
  return createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
}

const comparableFields = [
  "name", "description", "system", "model", "harness", "harness_config", "runtime_binding", "tools", "skills",
  "mcp_servers", "callable_agents", "aux_model", "appendable_prompts", "presentation",
  "enable_general_subagent", "notification_destinations", "notification_allowed_email_domains",
] as const satisfies readonly (keyof AgentConfig)[];

function requireCandidate(candidate: Candidate | null, id: string, evidence: BuilderEvidenceDiscussionEvidence) {
  if (!candidate || candidate.id !== id) throw new BuilderImprovementError(404, "Improvement Proposal not found.");
  if (candidate.evidence_digest !== digest(evidence)) {
    throw new BuilderImprovementError(409, "The selected evidence changed after this proposal was saved.");
  }
  return candidate;
}

export class AskOmaBuilderImprovement {
  constructor(private readonly deps: {
    sql: SqlClient;
    agents: Pick<AgentService, "get" | "getVersion" | "update">;
    sessions: Pick<SessionService, "get" | "validateAgentSnapshot">;
    access: Pick<NodeResourceAccess, "can">;
    evidence: Pick<AskOmaBuilderEvidence, "get" | "withArtifactExcerpts">;
    authDisabled: boolean;
    suggest(input: {
      tenantId: string; reason: string; targetSystem: string;
    } & Awaited<ReturnType<AskOmaBuilderEvidence["withArtifactExcerpts"]>>): Promise<BuilderImprovementProposalDraft>;
    retest(input: { tenantId: string; model: AgentConfig["model"]; system: string; prompt: string; signal: AbortSignal }): Promise<Retest>;
  }) {}

  async ensureSchema() {
    await this.deps.sql.exec(`
      CREATE TABLE IF NOT EXISTS ask_oma_builder_improvement_candidates (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, discussion_id TEXT NOT NULL,
        evidence_digest TEXT NOT NULL, draft TEXT NOT NULL, execution TEXT NOT NULL, status TEXT NOT NULL,
        published_version BIGINT, accepted_retest_id TEXT, publishing_at BIGINT, created_at TEXT NOT NULL,
        UNIQUE (tenant_id, discussion_id)
      );
      CREATE TABLE IF NOT EXISTS ask_oma_builder_improvement_retests (
        id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL REFERENCES ask_oma_builder_improvement_candidates(id),
        status TEXT NOT NULL, reply TEXT, detail TEXT, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_builder_improvement_retests_candidate
        ON ask_oma_builder_improvement_retests (candidate_id, created_at, id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_builder_improvement_running_retest
        ON ask_oma_builder_improvement_retests (candidate_id) WHERE status = 'running';
    `);
  }

  private async context(scope: Scope, id: string) {
    const discussion = await this.deps.evidence.get(scope, id);
    const evidence = discussion?.evidence;
    if (!discussion?.agent_id || !evidence || !discussion.can_discuss
      || discussion.claimed_by?.type !== scope.actor.type || discussion.claimed_by.id !== scope.actor.id
      || (!this.deps.authDisabled && !await this.deps.access.can(scope.tenantId, scope.actor, "update", "agent", discussion.agent_id))) {
      throw new BuilderImprovementError(404, "Claim the evidence discussion with Agent edit access.");
    }
    const active = await this.deps.agents.get({ tenantId: scope.tenantId, agentId: discussion.agent_id });
    if (!active || active.archived_at || active.metadata?.internal || active.metadata?.restricted_package_test) {
      throw new BuilderImprovementError(404, "The Agent is unavailable for improvement.");
    }
    const session = await this.deps.sessions.get({ tenantId: scope.tenantId, sessionId: evidence.session_id });
    const snapshot = session?.agent_snapshot;
    const original = evidence.agent_version !== null && snapshot?.id === active.id && snapshot.version === evidence.agent_version
      ? snapshot : null;
    return { evidence, original, active, reason: discussion.reason };
  }

  private async getCandidate(tenantId: string, id: string) {
    return this.deps.sql.prepare(`
      SELECT * FROM ask_oma_builder_improvement_candidates WHERE tenant_id = ? AND discussion_id = ?
    `).bind(tenantId, id).first<Candidate>();
  }

  private async promotionVersion(tenantId: string, active: AgentConfig, candidate: Candidate) {
    const draft = JSON.parse(candidate.draft) as CreateBuilderImprovementProposalInput;
    const version = draft.expected_active_version + 1;
    if (active.version < version) return null;
    const promoted = active.version === version ? active : (await this.deps.agents.getVersion({
      tenantId, agentId: active.id, version,
    }))?.snapshot;
    return promoted?.metadata?.[promotionMarker] === candidate.id ? version : null;
  }

  private async finishPromotion(candidateId: string, version: number) {
    await this.deps.sql.prepare(`
      UPDATE ask_oma_builder_improvement_candidates SET status = 'published', published_version = ?, publishing_at = NULL
      WHERE id = ? AND status = 'publishing'
    `).bind(version, candidateId).run();
  }

  private async resetPublication(candidateId: string, publicationStartedAt: number | null) {
    await this.deps.sql.prepare(`
      UPDATE ask_oma_builder_improvement_candidates SET status = 'pending', accepted_retest_id = NULL, publishing_at = NULL
      WHERE id = ? AND status = 'publishing' AND publishing_at = ?
    `).bind(candidateId, publicationStartedAt).run();
  }

  async get(scope: Scope, id: string): Promise<BuilderImprovement> {
    const { evidence, original, active } = await this.context(scope, id);
    const candidate = await this.getCandidate(scope.tenantId, id);
    let proposal: BuilderImprovementProposal | null = null;
    const proposalEvidenceChanged = !!candidate && candidate.evidence_digest !== digest(evidence);
    if (candidate && !proposalEvidenceChanged) {
      if (candidate.status === "publishing") {
        const version = await this.promotionVersion(scope.tenantId, active, candidate);
        if (version !== null) {
          await this.finishPromotion(candidate.id, version);
          candidate.status = "published";
          candidate.published_version = version;
        } else if (active.version > (JSON.parse(candidate.draft) as CreateBuilderImprovementProposalInput).expected_active_version) {
          await this.resetPublication(candidate.id, candidate.publishing_at);
          candidate.status = "pending";
          candidate.accepted_retest_id = null;
        }
      }
      const { results = [] } = await this.deps.sql.prepare(`
        SELECT id, status, reply, detail, created_at FROM ask_oma_builder_improvement_retests
        WHERE candidate_id = ? ORDER BY created_at DESC, id DESC LIMIT 20
      `).bind(candidate.id).all<BuilderImprovementRetest>();
      proposal = {
        ...(JSON.parse(candidate.draft) as CreateBuilderImprovementProposalInput),
        id: candidate.id,
        status: candidate.status,
        created_at: candidate.created_at,
        published_version: candidate.published_version === null ? null : Number(candidate.published_version),
        accepted_retest_id: candidate.accepted_retest_id,
        retests: results.map((retest) => retest.status === "running" && Date.now() - Date.parse(retest.created_at) > retestTimeoutMs + 5_000
          ? { ...retest, status: "incomplete", detail: "This retest stopped before recording a result. You can run it again." } : retest),
      };
    }
    const limitations = [
      ...evidence.limitations,
      "The candidate changes system instructions. Other settings come from the active version at proposal creation.",
      "The retest covers a single text turn. Tools, Skills, MCP, delegation, additional prompts, and the Environment are outside its scope.",
      "The retest resolves the configured model at run time. Model Card and provider settings can change independently of the Agent version.",
    ];
    if (!original && evidence.agent_version !== null) limitations.push("The original Agent configuration is unavailable.");
    return {
      source: { session_id: evidence.session_id, response_seq: evidence.response_seq },
      agent_id: active.id,
      original_version: evidence.agent_version,
      original_system: original?.system ?? null,
      active_version: active.version,
      active_system: active.system,
      changed_fields: original ? comparableFields.filter((field) => !isDeepStrictEqual(original[field], active[field])) : null,
      limitations,
      proposal,
      proposal_evidence_changed: proposalEvidenceChanged,
    };
  }

  private async target(scope: Scope, id: string, target: BuilderImprovementTarget) {
    const context = await this.context(scope, id);
    if (context.active.version !== target.expected_active_version) {
      throw new BuilderImprovementError(409, "The active Agent version changed. Reload and review the comparison.");
    }
    const selected = target.target_version === context.active.version ? context.active
      : target.target_version === context.original?.version ? context.original : null;
    if (!selected) throw new BuilderImprovementError(422, "Select the original or active Agent version as the instruction baseline.");
    return { ...context, selected };
  }

  async suggest(scope: Scope, id: string, target: BuilderImprovementTarget) {
    const { evidence, selected, reason } = await this.target(scope, id, target);
    const modelEvidence = await this.deps.evidence.withArtifactExcerpts(scope, evidence);
    const before = await this.target(scope, id, target);
    if (digest(before.evidence) !== digest(evidence)) throw new BuilderImprovementError(409, "The selected evidence changed.");
    let draft: BuilderImprovementProposalDraft;
    try {
      draft = await this.deps.suggest({ tenantId: scope.tenantId, reason, ...modelEvidence, targetSystem: selected.system });
    } catch {
      throw new BuilderImprovementError(502, "Builder could not prepare the suggestion. You can enter the proposal manually.");
    }
    const current = await this.target(scope, id, target);
    if (digest(current.evidence) !== digest(evidence)) throw new BuilderImprovementError(409, "The selected evidence changed.");
    return draft;
  }

  async create(scope: Scope, id: string, draft: CreateBuilderImprovementProposalInput) {
    const { active, evidence } = await this.target(scope, id, draft);
    if (draft.system === active.system) throw new BuilderImprovementError(422, "Enter instructions that differ from the active version.");
    const { tenant_id: _tenant, ...snapshot } = active;
    try {
      await this.deps.sessions.validateAgentSnapshot({ tenantId: scope.tenantId, agentSnapshot: snapshot });
    } catch {
      throw new BuilderImprovementError(422, "The active Agent has invalid or unavailable Skill bindings.");
    }
    const current = await this.target(scope, id, draft);
    if (digest(current.evidence) !== digest(evidence)) throw new BuilderImprovementError(409, "The selected evidence changed.");
    const explicitModelCard = (active as AgentConfig & { model_card_id?: string }).model_card_id;
    const execution = {
      model: active.model,
      text: (!active.harness || active.harness === "default") && !active.runtime_binding
        && !explicitModelCard && !active.appendable_prompts?.length,
    };
    const inserted = await this.deps.sql.prepare(`
      INSERT INTO ask_oma_builder_improvement_candidates
        (id, tenant_id, discussion_id, evidence_digest, draft, execution, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
      ON CONFLICT (tenant_id, discussion_id) DO NOTHING
    `).bind(randomUUID(), scope.tenantId, id, digest(evidence), JSON.stringify(draft), JSON.stringify(execution),
      new Date().toISOString()).run();
    if (inserted.meta.changes !== 1) throw new BuilderImprovementError(409, "This discussion already has an Improvement Proposal.");
    return this.get(scope, id);
  }

  async retest(scope: Scope, id: string, candidateId: string): Promise<BuilderImprovementRetest> {
    const { evidence } = await this.context(scope, id);
    const candidate = requireCandidate(await this.getCandidate(scope.tenantId, id), candidateId, evidence);
    if (candidate.status !== "pending") throw new BuilderImprovementError(409, "This proposal is no longer open for retest.");
    const draft = JSON.parse(candidate.draft) as CreateBuilderImprovementProposalInput;
    const retestId = randomUUID();
    const createdAt = new Date().toISOString();
    const expiredBefore = new Date(Date.now() - retestTimeoutMs - 5_000).toISOString();
    await this.deps.sql.prepare(`
      UPDATE ask_oma_builder_improvement_retests SET status = 'incomplete', detail = ?
      WHERE candidate_id = ? AND status = 'running' AND created_at <= ?
    `).bind("This retest stopped before recording a result.", candidateId, expiredBefore).run();
    const inserted = await this.deps.sql.prepare(`
      INSERT INTO ask_oma_builder_improvement_retests (id, candidate_id, status, created_at)
      SELECT ?, id, 'running', ? FROM ask_oma_builder_improvement_candidates
      WHERE id = ? AND status = 'pending'
      ON CONFLICT DO NOTHING
    `).bind(retestId, createdAt, candidateId).run();
    if (inserted.meta.changes !== 1) throw new BuilderImprovementError(409, "A retest is in progress or the proposal was closed.");
    let result: Retest;
    try {
      const current = await this.context(scope, id);
      const latest = requireCandidate(await this.getCandidate(scope.tenantId, id), candidateId, current.evidence);
      const execution = JSON.parse(candidate.execution) as { model: AgentConfig["model"]; text: boolean };
      if (latest.status !== "pending") {
        result = { status: "incomplete", reply: null, detail: "The proposal closed before the trial could start." };
      } else if (draft.requires_runtime || !execution.text) {
        result = { status: "incomplete", reply: null, detail: "These criteria require runtime behavior beyond the text retest." };
      } else {
        result = await this.deps.retest({
          tenantId: scope.tenantId,
          model: execution.model,
          system: draft.system,
          prompt: draft.retest_prompt,
          signal: AbortSignal.timeout(retestTimeoutMs),
        });
      }
    } catch {
      result = { status: "platform_failure", reply: null, detail: "The platform could not complete the retest." };
    }
    const recorded = await this.deps.sql.prepare(`
      UPDATE ask_oma_builder_improvement_retests SET status = ?, reply = ?, detail = ?
      WHERE id = ? AND status = 'running'
    `).bind(result.status, result.reply, result.detail, retestId).run();
    if (recorded.meta.changes !== 1) result = { status: "incomplete", reply: null, detail: "The retest expired." };
    const current = await this.context(scope, id);
    requireCandidate(await this.getCandidate(scope.tenantId, id), candidateId, current.evidence);
    return { id: retestId, created_at: createdAt, ...result };
  }

  async decide(scope: Scope, id: string, candidateId: string, decision: BuilderImprovementDecision) {
    const { evidence, active } = await this.context(scope, id);
    const candidate = requireCandidate(await this.getCandidate(scope.tenantId, id), candidateId, evidence);
    if (decision.decision === "reject") {
      const rejected = await this.deps.sql.prepare(`
        UPDATE ask_oma_builder_improvement_candidates SET status = 'rejected' WHERE id = ? AND status IN ('pending', 'rejected')
      `).bind(candidateId).run();
      if (rejected.meta.changes !== 1) throw new BuilderImprovementError(409, "The proposal is being published or is already published.");
      return this.get(scope, id);
    }
    if ((candidate.status === "published" || candidate.status === "publishing")
      && await this.promotionVersion(scope.tenantId, active, candidate) !== null) {
      if (candidate.accepted_retest_id !== decision.retest_id) throw new BuilderImprovementError(409, "A different retest was accepted.");
      return this.get(scope, id);
    }
    const draft = JSON.parse(candidate.draft) as CreateBuilderImprovementProposalInput;
    if (active.version !== draft.expected_active_version) throw new BuilderImprovementError(409, "The active Agent version changed. Start a new evidence discussion to propose an update against the current version.");
    const retest = await this.deps.sql.prepare(`
      SELECT status FROM ask_oma_builder_improvement_retests WHERE candidate_id = ? AND id = ?
    `).bind(candidateId, decision.retest_id).first<{ status: string }>();
    if (retest?.status !== "review_required" || draft.requires_runtime) {
      throw new BuilderImprovementError(422, "Review a completed candidate retest before publication.");
    }
    const publishingAt = Date.now();
    const claimed = await this.deps.sql.prepare(`
      UPDATE ask_oma_builder_improvement_candidates SET status = 'publishing', accepted_retest_id = ?, publishing_at = ?
      WHERE id = ? AND (status = 'pending' OR (status = 'publishing' AND accepted_retest_id = ? AND publishing_at < ?))
    `).bind(decision.retest_id, publishingAt, candidateId, decision.retest_id, publishingAt - 60_000).run();
    if (claimed.meta.changes !== 1) throw new BuilderImprovementError(409, "The proposal is closed or a publication is in progress.");
    try {
      const current = await this.context(scope, id);
      requireCandidate(await this.getCandidate(scope.tenantId, id), candidateId, current.evidence);
      if (current.active.version !== draft.expected_active_version) throw new BuilderImprovementError(409, "The active Agent version changed.");
      const published = await this.deps.agents.update({
        tenantId: scope.tenantId, agentId: active.id, expectedVersion: draft.expected_active_version,
        input: { system: draft.system, metadata: { [promotionMarker]: candidateId } },
      });
      const version = await this.promotionVersion(scope.tenantId, published, candidate);
      if (version === null) throw new Error("The published candidate version could not be identified.");
      await this.finishPromotion(candidateId, version);
    } catch (error) {
      const current = await this.deps.agents.get({ tenantId: scope.tenantId, agentId: active.id });
      const version = current && await this.promotionVersion(scope.tenantId, current, candidate);
      if (version !== null) {
        await this.finishPromotion(candidateId, version);
      } else {
        await this.resetPublication(candidateId, publishingAt);
        if (error instanceof BuilderImprovementError) throw error;
        if (current?.version !== draft.expected_active_version) throw new BuilderImprovementError(409, "The active Agent version changed.");
        throw new BuilderImprovementError(422, "The latest Agent configuration could not be validated for publication.");
      }
    }
    return this.get(scope, id);
  }
}
