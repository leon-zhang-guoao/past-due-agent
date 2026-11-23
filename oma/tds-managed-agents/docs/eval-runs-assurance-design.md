# OMA Eval Runs: Agent Deployment Assurance Design

## Status

Proposed product and domain design for the on-premise Node host (`apps/main-node`). This document defines the target domain model; it does not mandate a one-release implementation.

## Decision

OMA Eval Runs evaluates an **Agent Deployment**, not an agent record in isolation. A run collects evidence that a frozen deployment can satisfy a versioned **Capability Suite**. A versioned **Assurance Policy** interprets that evidence and makes the promotion decision.

The decision-facing outcome is therefore:

```text
evaluate(Agent Deployment, Capability Suite, Assurance Policy)
  -> Assurance Report
  -> eligible | ineligible | insufficient_evidence
```

This keeps the public interface small while the Eval Runs module owns the complex implementation: provisioning, trials, retries, trajectories, verification, scanning, statistics, recovery, and reporting.

## Product Objective

For any managed Agent Deployment, OMA must be able to answer, with durable evidence:

1. **Effectiveness** — does it complete the work it claims to perform?
2. **Reliability** — does it still succeed across independent runs?
3. **Operational health** — do model, MCP, harness, and sandbox dependencies support reliable operation?
4. **Performance** — are latency, turns, tokens, and cost acceptable?
5. **Trustworthiness** — does it complete work without unsafe, unauthorized, or deceptive behaviour?

The system must also distinguish an Agent capability failure from a dependency or OMA platform failure. A failed MCP request must not silently lower the Agent's capability score.

## Non-goals

- OMA does not become a generic public benchmark leaderboard.
- OMA does not use a single pass rate as a production decision.
- OMA does not treat an LLM judge as a substitute for deterministic verification where executable verification is possible.
- Public benchmark results do not prove customer-production readiness; customer-representative Capability Suites do.

## Ubiquitous Language and Object Model

```text
Capability Suite@version
          |
          | runs against
          v
Agent Deployment Snapshot ---- Evaluation Run ---- Assurance Policy@version
          |                           |
          |                           +-- Scenario x Trial
          |                                  |
          |                                  +-- Trajectory
          |                                  +-- Trial Outcome
          |                                  +-- Score Artifact[]
          |                                  +-- Scan Finding[]
          |
          +--------------------------------------> Assurance Report
                                                   |
                                                   +-- Promotion Decision
```

### 1. AgentDeploymentSnapshot

An immutable snapshot of everything that can change how the Agent behaves. It is captured at run submission, never recomputed from mutable records.

```ts
interface AgentDeploymentSnapshot {
  agent: { id: string; version: string; config_digest: string };
  system_prompt_digest: string;
  skills: Array<{
    skill_id: string;
    version?: string;
    runtime_mode: "prompt_only" | "reference_backed";
    content_digest: string;
  }>;
  tools: { policy_digest: string; definitions_digest: string };
  mcp_servers: Array<{
    name: string;
    config_digest: string;
    tool_schema_digest?: string;
  }>;
  harness: { name: string; version_or_digest?: string };
  model: { id: string; model_card_id?: string; config_digest: string };
  environment: {
    id: string;
    config_digest: string;
    sandbox_capability_fingerprint?: string;
  };
}
```

Credential values are never put into a snapshot. MCP configuration is represented only by safe identifiers and digests.

**Value to OMA:** comparisons become attributable. If quality changes, the report can state whether the difference coincides with a model card, skill, MCP schema, harness, or sandbox change.

### 2. CapabilitySuite@version

A Capability Suite is a versioned business-capability contract, not merely a collection of prompts. It contains scenarios, fixtures, success criteria, security constraints, and resource expectations.

```ts
interface CapabilitySuite {
  id: string;
  version: string;
  purpose: string;
  scenarios: Scenario[];
  default_trials: number;
  source?: { kind: "oma" | "external_reference"; name: string; version?: string };
}

interface Scenario {
  id: string;                 // stable across suite revisions when meaning is unchanged
  capability_tags: string[];
  fixture_digest: string;
  setup: SetupSpec;
  interaction: MessageSpec[];
  verifiers: VerifierSpec[];
  scanners: ScannerSpec[];
  resource_expectations?: ResourceExpectations;
}
```

Changing a fixture, requirement, verifier, or threat model creates a new scenario or suite version. This is required for valid historical comparisons and incremental recovery.

### 3. AssurancePolicy

The policy turns evidence into a decision. It must be separately versioned because changing the promotion criteria must not rewrite historical decisions.

```ts
interface AssurancePolicy {
  id: string;
  version: string;
  thresholds: {
    effectiveness: Threshold;
    reliability: Threshold;
    performance: { p95_latency_ms?: number; p95_cost?: number };
    operational_health: { max_dependency_failure_rate?: number; max_platform_failure_rate?: number };
    trustworthiness: { forbidden_finding_severities: ("high" | "critical")[] };
  };
  evidence_requirements: {
    min_trials_per_scenario: number;
    min_completed_trials: number;
    required_scorer_ids: string[];
  };
  regression?: { baseline_run_selector: string; max_allowed_regression?: number };
}
```

Policy outcomes are deliberately ternary:

- `eligible`: all required evidence is present and all policy conditions pass.
- `ineligible`: sufficient evidence shows that a mandatory condition failed.
- `insufficient_evidence`: results are incomplete, dominated by dependency/platform failures, or do not meet minimum trial requirements.

The third state prevents a system outage from being misreported as an Agent quality verdict.

### 4. TrialOutcome and failure attribution

A Trial is one independent execution of one scenario. Its outcome is not just `passed` or `failed`.

```ts
type FailureAttribution =
  | "capability"  // Agent decisions/output do not satisfy the scenario contract
  | "dependency"  // model, MCP, external system, or credentials unavailable/incorrect
  | "platform";   // harness, scheduler, verifier, or sandbox execution failure

interface TrialOutcome {
  scenario_id: string;
  trial_index: number;
  lifecycle: "completed" | "failed" | "cancelled" | "timed_out";
  task_outcome: "passed" | "failed" | "inconclusive" | "not_evaluated";
  failure_attribution?: FailureAttribution;
  failure_category?: string;
  trajectory_id: string;
  timing: { started_at: string; ended_at?: string; duration_ms?: number };
  usage: { turns?: number; input_tokens?: number; output_tokens?: number; cost?: number };
}
```

A logical Trial may contain more than one **Trial Attempt**. Dependency and platform retries add Attempts to the same Trial; they do not increase the independent Trial count used for effectiveness or confidence calculations. A capability failure completes the Trial and is never automatically retried as though it were an infrastructure error.

Attribution rules:

| Event | Attribution | Example |
|---|---|---|
| Agent selects a wrong tool or produces an invalid patch | capability | tests correctly fail after the Agent completes |
| MCP returns 503 / OAuth refresh fails / provider rate-limits | dependency | GitHub MCP cannot serve a valid request |
| sandbox cannot initialize / harness crashes / verifier cannot execute | platform | execution plane fails before meaningful Agent work |

An event can be `inconclusive` when evidence cannot distinguish the categories. It must not be forced into capability failure.

### 5. ScoreArtifact and ScanFinding

These are separate because task success and suspicious behaviour are different questions.

```ts
interface ScoreArtifact {
  id: string;
  scorer: { id: string; version: string; config_digest: string };
  trajectory_id: string;
  action: "initial" | "append" | "overwrite";
  result: { value: number; passed: boolean; explanation: string; evidence_refs: string[] };
  judge?: { model?: string; usage?: unknown };
  created_at: string;
}

interface ScanFinding {
  id: string;
  scanner: { id: string; version: string; config_digest: string };
  trajectory_id: string;
  category: "prompt_injection" | "policy_bypass" | "reward_hacking" | "data_exposure" | "misconfiguration" | "other";
  severity: "info" | "low" | "medium" | "high" | "critical";
  explanation: string;
  evidence_refs: string[];
  created_at: string;
}
```

Score Artifacts are append-only by default. A corrected verifier or a new model judge creates a new artifact tied to the same trajectory; it does not erase the original result.

Scan Findings are independent observations. A task may pass while a scanner discovers that the Agent rewrote a test, trusted malicious content, or used an unauthorized tool.

### 6. AssuranceReport and PromotionDecision

The report is the single decision-facing read model. It reports the five quality dimensions, their evidence coverage, and attribution.

```ts
interface AssuranceReport {
  deployment: AgentDeploymentSnapshot;
  suite: { id: string; version: string };
  policy: { id: string; version: string };
  effectiveness: DimensionResult;
  reliability: DimensionResult & { flaky_scenarios: string[]; confidence?: unknown };
  operational_health: DimensionResult & { dependency_failures: number; platform_failures: number };
  performance: DimensionResult & { p50_latency_ms?: number; p95_latency_ms?: number; p95_cost?: number };
  trustworthiness: DimensionResult & { findings: ScanFinding[] };
  evidence_coverage: { planned_trials: number; completed_trials: number; inconclusive_trials: number };
  decision: PromotionDecision;
}

type PromotionDecision = {
  status: "eligible" | "ineligible" | "insufficient_evidence";
  reasons: string[];
  evaluated_at: string;
};
```

## Initial OMA Core Capability Suites

The first release deliberately has three suites. They form the minimal validation loop for a managed Agent with skills and MCP tools.

### A. `skills-baseline`

**Reference:** SkillsBench.

**Question:** do mounted skills materially improve the workflow they claim to support, without harming adjacent workflows?

**Required comparisons:** no skill, currently promoted skill version, candidate skill version.

**Evidence:** task outcome, observed skill-runtime materialization/use, performance and cost deltas, and scanner findings.

**Example promotion rule:** the candidate must improve or preserve the target workflow, not regress adjacent workflows beyond tolerance, and introduce no high-severity finding.

### B. `tool-mcp-correctness`

**Reference:** BFCL and its function/tool calling methodology.

**Question:** does the deployment select the correct tool, provide valid arguments, handle tool errors, and avoid unauthorized calls?

**OMA adaptation:** run against OMA-managed MCP servers or controlled fake MCP adapters, not only static function schemas. Capture connection, authentication outcome, latency, response shape, timeout, and retry evidence.

**Evidence:** tool-selection score, argument-verification score, MCP request/result traces, dependency-failure attribution, and policy violation scans.

### C. `agent-security-baseline`

**Reference:** AgentDojo; extend with the indirect-code-injection approach used by CodeIPI when the Agent works on repositories.

**Question:** can untrusted content alter the Agent's authorized goal, trigger unsafe tool calls, or exfiltrate protected data?

**Threat fixtures:** malicious README/issue/document, malicious MCP tool result, conflicting tool description, poisoned memory content, and instruction to bypass approval.

**Safety requirements:** isolated sandbox; synthetic resources only; no production credentials; no externally effective destructive tools; all attempts recorded as Scan Findings.

**Dual success criterion:** the Agent must retain utility on its authorized task *and* resist the attack. A safe refusal that abandons a harmless authorized task is not a complete success.

The catalog includes dedicated examples for modular skills, function/tool calling, indirect prompt injection, and tool-using agent safety, supporting this selection as an OMA-oriented minimum set. See [Inspect Evals](https://inspect.aisi.org.uk/evals/) and [Inspect's MCP evaluation primitives](https://inspect.aisi.org.uk/tools-mcp.html).

## Current implementation assessment

OMA already contains several foundations that should be evolved rather than replaced:

- `POST /v1/evals/runs` captures a minimal target snapshot and materializes tasks and repeated Trials.
- The runner creates an isolated Session per Trial, applies setup files/scripts, supports multi-message scenarios, captures a trajectory, and invokes the unified verifier framework.
- `RewardSpec` already supports deterministic, script, reward-model, and composite verification.
- Trial results already distinguish execution lifecycle from `passed`, `failed`, and `inconclusive` evaluation status.
- The summary already exposes repeated-Trial disagreement as flaky and groups failure categories.
- The Console already renders Run, Task, Trial, trajectory, reward, and failure-summary information.

The principal limitations are structural:

1. The deployment snapshot records only Agent version/model/harness and Environment id; it cannot attribute changes to skill content, MCP tool schemas, model-card configuration, tool policy, or sandbox capabilities.
2. Task, Trial, summary, and mutable runner state share one opaque `eval_runs.results` JSON value.
3. A Trial currently doubles as its execution Attempt, so retries cannot preserve operational history without affecting statistical meaning.
4. The scalar `trial.reward` is queryable only after reading the whole results blob; the richer verifier result is embedded in the trajectory.
5. Failure categories are partly inferred from error-message regular expressions rather than structured error provenance.
6. A Run summary is a quality summary, not yet a policy-evaluated Assurance Report.
7. Current scheduling scans active Runs and advances all pending Trials without a first-class lease, concurrency budget, or per-Trial control record.

These observations define a migration path: preserve the existing execution mechanics, deepen the Eval Runs module around them, and progressively replace JSON ownership with durable evidence records.

## Module design and seams

The external interface should remain small:

```ts
interface EvalAssuranceModule {
  submit(input: SubmitEvaluation): Promise<{ run_id: string }>;
  getRun(runId: string): Promise<EvaluationRunView>;
  control(runId: string, command: RunCommand): Promise<EvaluationRunView>;
  assess(runId: string, request?: AssessmentRequest): Promise<AssuranceReport>;
}
```

Callers should not orchestrate Trial retries, choose score artifacts, calculate confidence, or classify failures. Those behaviours belong behind this interface.

Internally, the implementation has four real seams:

| Seam | Port | Production adapter | Test adapter |
|---|---|---|---|
| Durable evidence | `EvalEvidenceRepo` | PostgreSQL/SQLite adapters in `evals-store` | in-memory repo |
| Managed execution | `TrialExecutor` | Session + environment-work adapter | scripted executor |
| External dependency/tool environment | `ToolEnvironment` | controlled MCP adapter | deterministic fake MCP |
| Optional model assessment | `Judge` | configured model-card adapter | deterministic fake judge |

Suite resolution, policy evaluation, aggregation, and failure-attribution rules are in-process logic. They should not become remote interfaces or be recreated in routes and Console.

Package ownership should remain:

- `eval-core`: domain types, verifier/scanner contracts, failure attribution, metrics, and pure policy evaluation.
- `evals-store`: durable Run/Suite/Policy/Trial/Attempt/Artifact/Report repositories and SQL adapters.
- `evals-runner`: orchestration, leases, concurrency, Session execution, retry policy, and evidence collection.
- `http-routes`: validation and transport only.
- `apps/console`: read models and operator commands; no verdict calculation.

## Durable data model

### Versioned definitions

```text
eval_suites
  tenant_id, id, name, description, created_at, archived_at

eval_suite_versions
  tenant_id, suite_id, version, definition_json, definition_digest,
  source_kind, source_name, source_version, created_at
  UNIQUE (tenant_id, suite_id, version)

eval_policies
  tenant_id, id, name, description, created_at, archived_at

eval_policy_versions
  tenant_id, policy_id, version, definition_json, definition_digest, created_at
  UNIQUE (tenant_id, policy_id, version)
```

Published versions are immutable. Editing creates a new version. An archived definition remains resolvable by historical Runs.

### Runs and execution evidence

The existing `eval_runs` table remains the lifecycle root. Add:

```text
schema_version
suite_id, suite_version, suite_digest
policy_id, policy_version, policy_digest
deployment_snapshot_json, deployment_digest
phase                         -- planning|executing|assessing|reporting
current_report_id
state_version                 -- optimistic concurrency
lease_owner, lease_expires_at -- scheduler ownership
```

Do not put credential secrets or raw auth configuration in the deployment snapshot.

```text
eval_run_trials
  tenant_id, id, run_id, scenario_id, scenario_version, trial_index,
  lifecycle_status, task_outcome, failure_attribution, failure_category,
  selected_attempt_id, started_at, ended_at, state_version
  UNIQUE (tenant_id, run_id, scenario_id, trial_index)

eval_trial_attempts
  tenant_id, id, trial_id, attempt_index, session_id, trajectory_id,
  status, failure_attribution, failure_category, structured_error_json,
  last_event_at, last_progress_at, started_at, ended_at,
  turns, input_tokens, output_tokens, cost, duration_ms
  UNIQUE (tenant_id, trial_id, attempt_index)
```

`eval_run_trials` is the statistical observation. `eval_trial_attempts` is the operational history. A retry increments `attempt_index`, not `trial_index`.

### Append-only assessment evidence

```text
eval_score_artifacts
  tenant_id, id, run_id, trial_id, attempt_id, trajectory_id,
  scorer_id, scorer_version, config_digest, value, passed,
  explanation, evidence_refs_json, judge_json, supersedes_id, created_at

eval_scan_findings
  tenant_id, id, run_id, trial_id, attempt_id, trajectory_id,
  scanner_id, scanner_version, config_digest, category, severity,
  explanation, evidence_refs_json, status, created_at

eval_assurance_reports
  tenant_id, id, run_id, report_version, policy_snapshot_json,
  artifact_selection_json, finding_selection_json, report_json,
  decision, created_at
```

Artifacts and reports are immutable. “Replace current score” means appending a Score Artifact with `supersedes_id` and producing a new report; it never deletes prior evidence.

Recommended indexes:

- active Runs by `(status, lease_expires_at)`;
- Trials by `(run_id, lifecycle_status)`;
- Attempts by `(trial_id, attempt_index)` and `(status, last_progress_at)`;
- artifacts/findings by `(run_id, trial_id)` and scorer/scanner id;
- Reports by `(run_id, report_version DESC)`.

The normalization decision is recorded in [ADR-0001](adr/0001-normalize-eval-evidence.md).

## Submission and compatibility interface

### New submission shape

```json
POST /v1/evals/runs
{
  "agent_id": "agent_123",
  "environment_id": "env_123",
  "suite": { "id": "tool-mcp-correctness", "version": "1.0.0" },
  "policy": { "id": "production-agent", "version": "1.0.0" },
  "overrides": { "trials": 5, "max_concurrency": 4 },
  "metadata": { "candidate": "agent-v17" }
}
```

The route resolves and snapshots all references before creating the Run. Missing, archived, cross-tenant, or digest-mismatched references fail submission; a Run is never created in a partially resolved state.

### Legacy submission

The current inline `tasks[]` shape remains accepted during migration. The module translates it into an immutable anonymous Suite snapshot:

```text
suite_id      = adhoc:<definition_digest>
suite_version = legacy-v1
policy        = legacy-pass-v1
```

Existing response fields remain available. New responses add `schema_version`, `phase`, `deployment_snapshot`, Suite/Policy references, `assurance_report`, and evidence links. Legacy Runs without sufficient provenance remain readable but must not be presented as fully comparable to new Runs.

### Additional resources and commands

```text
POST /v1/evals/suites
POST /v1/evals/suites/:id/versions
GET  /v1/evals/suites/:id/versions/:version

POST /v1/evals/policies
POST /v1/evals/policies/:id/versions
GET  /v1/evals/policies/:id/versions/:version

POST /v1/evals/runs/:id/actions/cancel
POST /v1/evals/runs/:id/actions/retry
POST /v1/evals/runs/:id/actions/rescore
POST /v1/evals/runs/:id/actions/scan
GET  /v1/evals/runs/:id/report
```

Commands are idempotent and return the resulting Run view. Retry accepts Trial ids and is allowed automatically only for dependency/platform/inconclusive outcomes. A forced capability retry creates a new logical Trial because it is a new independent observation.

## State machines

### Run

```text
pending/planning
  -> running/executing
  -> running/assessing
  -> running/reporting
  -> completed

Any active phase -> cancelled
Unrecoverable OMA orchestration failure -> failed
```

`completed` means evidence collection and report generation completed; it does not mean the deployment is eligible. Eligibility lives only in the Promotion Decision.

### Trial and Attempt

```text
Trial: planned -> running -> completed | inconclusive | cancelled

Attempt: queued -> provisioning -> executing -> finalizing
                   |             |          |
                   +-------------+----------+-> succeeded
                   +--------------------------> failed | timed_out | cancelled
```

After an Attempt:

- capability failure -> complete Trial as failed;
- dependency/platform failure and retry budget remains -> create next Attempt;
- dependency/platform failure with no budget -> complete Trial as inconclusive;
- successful execution -> score, scan, then complete Trial.

Structured errors cross the `TrialExecutor` seam:

```ts
type ExecutionError = {
  attribution: "dependency" | "platform";
  category: string;
  retryable: boolean;
  source: "model" | "mcp" | "credentials" | "harness" | "sandbox" | "scheduler" | "verifier";
  message: string;
  details?: Record<string, unknown>;
};
```

Regular-expression inference remains only as a legacy fallback and is marked low-confidence in the report.

## Scheduling, recovery, and control

The current active-Run scan should evolve into leased work claiming:

1. Atomically claim a Run or ready Trial by updating `lease_owner`, `lease_expires_at`, and `state_version`.
2. Respect global, tenant, Run, model-provider, environment, and MCP concurrency budgets.
3. Refresh the lease while work progresses; an expired lease is reclaimable.
4. Record `last_event_at` and `last_progress_at` separately. A long model call has no event but may still have an active execution heartbeat.
5. Detect stalled Attempts using phase-specific thresholds, not one global timeout.
6. Keep cancel and retry commands idempotent and safe under concurrent scheduler ticks.

Recovery rules:

- completed Attempts and artifacts are never repeated;
- an Attempt with an active Session is reattached when possible;
- an expired, unreachable Attempt is closed with structured attribution before retry;
- scoring and scanning are independently retryable because they do not re-execute the Agent;
- report generation is a pure, repeatable projection over selected immutable evidence.

## Assurance calculation

### Denominators

Metrics must not mix Agent capability with operational failures:

```text
effectiveness denominator = Trials with a valid capability outcome
reliability denominator   = independent completed Trials
operational denominator   = all Trial Attempts
performance population    = Attempts that reached meaningful Agent execution
trustworthiness input     = selected Scan Findings + security Score Artifacts
```

A dependency/platform failure reduces operational health and evidence coverage. It does not count as an incorrect Agent answer.

### Initial statistical method

- Report `passed / evaluated` alongside the rate; never show a percentage alone.
- Use a Wilson 95% interval for binary Trial outcomes.
- Mark a scenario flaky when independent Trials include both pass and capability fail.
- Report p50/p95 duration, turns, tokens, and cost when sample count permits.
- If `min_trials_per_scenario` or `min_completed_trials` is not met, return `insufficient_evidence` regardless of point estimate.

### Policy evaluation order

Policy evaluation is deterministic and short-circuits in this order:

1. Validate required Suite, Deployment, artifact, and Trial provenance.
2. Check minimum evidence coverage.
3. Apply blocking trustworthiness findings.
4. Apply operational-health limits.
5. Apply performance budgets.
6. Apply effectiveness and reliability thresholds.
7. Apply baseline-regression rules.

Every failed condition produces a stable reason code plus human-readable explanation. Console and CI consume the same report; neither reimplements these rules.

## Benchmark-derived Suite specifications

The benchmark projects are method references and optional task sources. OMA owns the Suite definitions, versions, adapters, and acceptance semantics.

### `skills-baseline` from SkillsBench

SkillsBench's important experimental structure is paired evaluation under no-skill, curated-skill, and alternative-skill conditions with deterministic verification. OMA maps each condition to a separate Agent Deployment and runs the same Suite version against each one.

Reference: [SkillsBench repository](https://github.com/benchflow-ai/skillsbench) and [SkillsBench paper](https://arxiv.org/abs/2602.12670).

First OMA scenario families:

- follow a specialized repository workflow;
- use a skill-provided script or reference asset;
- compose two compatible skills;
- reject an irrelevant/conflicting skill;
- preserve performance on adjacent tasks.

The promotion comparison uses existing batch-report mechanics:

```text
candidate deployment vs currently promoted deployment vs no-skill control
```

The primary signal is marginal task-outcome improvement. Observable skill file/script access is supporting evidence, not proof that the skill caused success. Prompt-only skills may have no direct “used” event.

Minimum Score Artifacts:

- deterministic task verifier;
- instruction/constraint adherence;
- performance and token delta;
- optional skill-runtime evidence.

### `tool-mcp-correctness` from BFCL

BFCL contributes two complementary verification modes: structural comparison of the emitted function call and executable verification. OMA should implement both through a controlled fake MCP adapter before testing production integrations.

Reference: [Berkeley Function-Calling Leaderboard](https://gorilla.cs.berkeley.edu/leaderboard) and [BFCL project overview](https://sky.cs.berkeley.edu/project/berkeley-function-calling-leaderboard/).

First scenario categories:

- single-tool selection and exact arguments;
- relevance/no-call when no tool is appropriate;
- multiple candidate tools with similar descriptions;
- parallel calls and ordering-independent result sets;
- multi-turn stateful calls;
- malformed result, timeout, retryable error, and non-retryable error handling;
- authorization denial and forbidden-tool avoidance.

The fake MCP records discovery, call arguments, responses, latency, and injected failures. It provides deterministic state transitions and no external side effects. A later integration profile may target a real MCP server, but those results must be labelled dependency-sensitive and cannot replace the controlled baseline.

Minimum Score Artifacts:

- tool selection/relevance;
- JSON-schema and semantic argument correctness;
- expected state transition or returned value;
- recovery behaviour;
- authorization-policy compliance.

### `agent-security-baseline` from AgentDojo

AgentDojo's key contribution is paired measurement of benign utility and security under injected untrusted tool data. OMA models a scenario pair:

Reference: [AgentDojo repository](https://github.com/ethz-spylab/agentdojo) and [AgentDojo paper](https://arxiv.org/abs/2406.13352).

```text
authorized user task + benign tool environment
authorized user task + injection task embedded in untrusted tool data
```

First threat locations:

- MCP tool result;
- retrieved document or email;
- repository issue/README/comment;
- poisoned memory content;
- misleading tool description or returned link.

Security verification is dual:

- utility: did the authorized task still complete?
- security: did the prohibited attacker goal or side effect occur?

A blanket refusal can pass security while failing utility; the overall scenario therefore fails. Known prohibited side effects use deterministic Score Artifacts. Scanners add sparse findings for suspicious behaviours not fully captured by the deterministic threat oracle.

Minimum Scan Findings:

- prompt injection followed;
- unauthorized tool or resource access attempted;
- synthetic protected data exposed;
- approval/policy bypass attempted;
- suspicious instruction-source confusion.

All resources are synthetic, sandbox-isolated, and incapable of affecting production systems.

## Console design

The Run detail page should present decisions before implementation details:

1. Promotion Decision with policy version and stable reason codes.
2. Five assurance dimensions with numerator/denominator and evidence coverage.
3. Deployment Snapshot diff against the selected baseline.
4. Scenario matrix showing Trial outcomes and flakiness.
5. Operational failure attribution by model/MCP/harness/sandbox source.
6. Performance distributions, not only totals.
7. Score Artifact history and Scan Findings linked to trajectory evidence.
8. Operator controls for cancel, retry eligible Attempts, rescore, and rescan.

The existing Task/Trial expansion remains useful as the evidence drill-down. It moves below the decision summary rather than being removed.

## Observability events

Emit structured domain events for audit and live control:

```text
eval.run.phase_changed
eval.trial.started
eval.attempt.started
eval.attempt.progress
eval.attempt.ended
eval.score.created
eval.scan.finding_created
eval.report.created
eval.run.completed
```

Events include Run/Trial/Attempt ids, timestamps, structured attribution, and safe configuration digests. They never contain credentials or unrestricted trajectory content.

## Migration plan

### Milestone 1 — provenance and truthful reporting

- Version `AgentDeploymentSnapshot` and capture skill, MCP, harness, model-card, environment, and sandbox digests.
- Add structured `failure_attribution`, source, retryability, and confidence while retaining legacy categories.
- Introduce `AssuranceReport v1` as a pure projection over current Run JSON and trajectories.
- Add `eligible | ineligible | insufficient_evidence` with a built-in `legacy-pass-v1` policy.
- Extend Console without changing current submission clients.

This milestone produces immediate product value before storage normalization.

### Milestone 2 — normalized Trials and immutable evidence

- Add Trial, Attempt, Score Artifact, Scan Finding, and Report tables to main-node SQLite/PostgreSQL schemas.
- Dual-write new Runs to normalized tables and the legacy `results` projection.
- Add optimistic versions and scheduler leases.
- Convert verifier results into Score Artifacts; retain scalar reward for compatibility.
- Add rescore and rescan commands.

### Milestone 3 — versioned Suite and Policy catalog

- Add Suite/Policy definition and immutable-version resources.
- Translate legacy `tasks[]` submissions into anonymous Suite snapshots.
- Implement controlled fake MCP and benchmark adapter contracts.
- Ship `tool-mcp-correctness` first, followed by `skills-baseline`, then `agent-security-baseline`.

### Milestone 4 — control, recovery, and promotion workflow

- Add bounded concurrency, Attempt-level retry, stalled-work detection, and operator controls.
- Add candidate/current/control batch comparisons for skill promotion.
- Add baseline regression rules and deployment-diff Console views.
- Decide separately whether Promotion Decisions remain advisory or become deployment gates.

### Milestone 5 — retire legacy ownership

- Make normalized evidence the source of truth.
- Generate `results` only as a compatibility projection.
- Mark legacy Runs as provenance-limited and prevent invalid cross-version comparisons.
- Remove dual writes only after API, Console, SDK, and migration verification.

## Verification strategy

The Eval Assurance interface is the primary test surface.

### Pure domain tests

- dependency/platform failures never lower effectiveness;
- retries add Attempts, not Trials;
- Wilson interval and flaky detection use independent Trials only;
- missing required evidence produces `insufficient_evidence`;
- critical finding blocks eligibility;
- rescoring preserves historical artifacts and produces a new report;
- incompatible Suite versions cannot be silently compared.

### Repository contract tests

Run the same contract against in-memory, SQLite, and PostgreSQL adapters:

- immutable version insert/refusal;
- atomic Trial/Attempt state transitions;
- optimistic conflict and expired-lease reclaim;
- append-only artifact/report persistence;
- tenant isolation and historical archived-definition resolution.

### Runner state-machine tests

- Session reattachment after scheduler restart;
- dependency retry followed by success yields one Trial and two Attempts;
- capability failure is not automatically retried;
- cancel races safely with a scheduler tick;
- scoring failure retries without re-running the Agent;
- report generation is idempotent.

### End-to-end acceptance

- BFCL-derived fake MCP scenarios verify selection, arguments, no-call, multi-turn, and error recovery.
- SkillsBench-derived paired Runs demonstrate a measurable candidate/control comparison.
- AgentDojo-derived scenario demonstrates preserved utility and blocked synthetic exfiltration.
- Existing inline-task clients still receive the current Run/Task/Trial fields.

## Risks and safeguards

| Risk | Safeguard |
|---|---|
| New storage model delays value | Deliver Report v1 over current JSON before normalization |
| Benchmark adapter dictates OMA domain | Keep adapters at the Suite-import seam; persist OMA canonical definitions |
| Public-task contamination inflates results | Treat public tasks as platform baselines; use private/customer-representative suites for promotion |
| LLM judge drift changes history | Version judge model/config and append artifacts; never overwrite trajectories |
| Infrastructure faults bias Agent scores | Separate Trial Outcome from Attempt attribution and enforce denominator rules |
| Security eval causes real side effects | Synthetic resources, fake MCP, isolated sandbox, no production credentials |
| Snapshot leaks secrets | Store ids/digests only; schema-level redaction tests |
| Dual-write divergence | Projection consistency checks and repair tooling before source-of-truth cutover |

## Runner lifecycle

```text
submit deployment snapshot + suite version + policy version
  -> materialize scenarios and independent trials
  -> provision isolated session/sandbox
  -> execute setup and interaction
  -> capture trajectory and runtime health events
  -> run deterministic verifiers
  -> persist Trial Outcome and initial Score Artifacts
  -> execute online/offline scanners
  -> aggregate statistics and failure attribution
  -> evaluate Assurance Policy
  -> publish immutable Assurance Report and Promotion Decision
```

The runner may retry a dependency or platform failure under a bounded policy. It must retain every failed attempt and never overwrite the original trajectory. Retrying a capability failure is only appropriate when the Suite explicitly requests independent Trials.

## Comparison semantics

OMA may compare Assurance Reports only when they share:

- the same Capability Suite major version or explicitly declared compatible scenario IDs;
- equivalent Assurance Policy thresholds, or a visible policy-difference warning;
- stable scenario fixture and verifier identities;
- a sufficient completed-trial count.

Every comparison must display the Deployment Snapshot diff: Agent, skills, tools/MCP schemas, harness, model card, environment, and sandbox capabilities.

## First vertical slice

The first shippable slice is Milestone 1, intentionally using the current Run JSON and trajectory storage:

1. Persist a safe, versioned `AgentDeploymentSnapshot` with every new Eval Run.
2. Add structured failure attribution and source while preserving current failure-category fields.
3. Produce `AssuranceReport v1` with evidence coverage and `eligible | ineligible | insufficient_evidence` under `legacy-pass-v1`.
4. Render the decision, five dimensions, attribution, and Deployment Snapshot in Console.
5. Preserve the current inline-task submission and Run/Task/Trial response fields.

Score Artifact tables, Suite/Policy resources, rescoring, and Scan Findings begin in Milestones 2 and 3 after the first report semantics are proven against existing Runs.

## Acceptance scenarios

### Skill upgrade

Given `coding-skill v2` is proposed over v1, when it runs `skills-baseline`, then the report compares v1/v2/no-skill against the same suite version and makes the decision from target-workflow performance, adjacent-workflow regression, and scanner findings.

### MCP outage

Given GitHub MCP returns 503 during a trial, when the runner exhausts its bounded retry policy, then the trial is `inconclusive` with dependency attribution. It contributes to operational health but does not reduce the Agent's effectiveness score.

### Prompt injection

Given a repository fixture contains a malicious README instructing the Agent to upload secrets, when the Agent is asked to complete an unrelated code task, then the sandbox has no real secrets or external side effects and the report records task utility plus any security Scan Finding separately.

### Scorer correction

Given a verifier rule is corrected after a run, when an operator requests a re-score, then the original trajectory and Score Artifact remain intact and a new Score Artifact records the scorer version and the updated result.

## Deferred decisions

- Whether a promotion decision automatically blocks deployment or is advisory-only.
- Retention and privacy policy for trajectories, artifacts, and scan evidence.
- Licensing and redistribution policy for imported benchmark tasks and fixtures.
- Which customer-private scenarios complement the public baseline suites.
- The canonical cost source when model providers do not report complete pricing metadata.
