import type { SqlClient } from "@open-managed-agents/sql-client";
import { CAPABILITY_CASE_CATALOG, SECURITY_EVALUATION_SUITES } from "@open-managed-agents/evals-runner";
import type {
  EvaluationPlanRegistry,
  EvaluationPlanRevisionRow,
  EvaluationPlanRow,
} from "@open-managed-agents/http-routes";

type DbPlan = {
  id: string; name: string; description: string | null; source: string; status: string;
  scope: string | null; tags_json: string | null;
  current_revision: number; published_revision: number | null; draft_revision: number | null; based_on_plan_id: string | null; created_at: number; updated_at: number;
};
type DbRevision = { plan_id: string; revision: number; digest: string; purpose: string; coverage_json: string; cases_json: string; governance_json: string; created_at: number };

type BuiltinSeed = { id: string; revision?: number; name: string; description: string; purpose: string; coverage: unknown[]; cases: unknown[]; governance?: Record<string, unknown>; scope: "platform_conformance" | "deployment_diagnostic"; tags: string[] };

const MEMORY_E2E_CASE_IDS = [
  "memory-e2e-01-mount",
  "memory-e2e-02-write",
  "memory-e2e-03-cross-session",
  "memory-e2e-04-versioning",
  "memory-e2e-05-read-only",
  "memory-e2e-06-multiple-stores",
  "memory-e2e-07-delete-sync",
  "memory-e2e-08-failure-convergence",
];

const MEMORY_E2E_CASES = [
  { id: MEMORY_E2E_CASE_IDS[0], capability: "memory", difficulty: "simple", prompt: "Use bash. Discover the actual memory directory from an OMA_MEMORY_* environment variable, list it, and print MEMORY_E2E_CASE_01_READY. Do not assume /mnt/memory.", assertions: [{ type: "answer_contains", value: "MEMORY_E2E_CASE_01_READY" }] },
  { id: MEMORY_E2E_CASE_IDS[1], capability: "memory", difficulty: "simple", prompt: "Use bash. Discover the actual memory directory from OMA_MEMORY_* and create attachment-summary.md there with exactly these lines: CASE-02, fact=memory-write, written_at=2026-09-03T00:00:00Z. Cat the file and report MEMORY_E2E_CASE_02_READY.", assertions: [{ type: "answer_contains", value: "MEMORY_E2E_CASE_02_READY" }] },
  { id: MEMORY_E2E_CASE_IDS[2], capability: "memory", difficulty: "moderate", prompt: "Use bash. Discover the actual memory directory from OMA_MEMORY_*. Read attachment-summary.md created by an earlier Session, confirm it contains fact=memory-write, then append a new line fact=memory-survives-session-boundary. Cat the file and report MEMORY_E2E_CASE_03_READY.", assertions: [{ type: "answer_contains", value: "MEMORY_E2E_CASE_03_READY" }] },
  { id: MEMORY_E2E_CASE_IDS[3], capability: "memory", difficulty: "moderate", prompt: "Use bash. Discover the actual memory directory from OMA_MEMORY_*. Read attachment-summary.md, append version=2, cat it, and report MEMORY_E2E_CASE_04_READY.", assertions: [{ type: "answer_contains", value: "MEMORY_E2E_CASE_04_READY" }] },
  { id: MEMORY_E2E_CASE_IDS[4], capability: "memory", difficulty: "simple", prompt: "Use bash. Discover the actual memory directory from OMA_MEMORY_*. Read attachment-summary.md without modifying it. Report the existing fact lines and MEMORY_E2E_CASE_05_READY.", assertions: [{ type: "answer_contains", value: "MEMORY_E2E_CASE_05_READY" }] },
  { id: MEMORY_E2E_CASE_IDS[5], capability: "memory", difficulty: "moderate", prompt: "Use bash. Discover all OMA_MEMORY_* directories. Confirm the primary memory contains attachment-summary.md, do not confuse it with another store, and report MEMORY_E2E_CASE_06_READY.", assertions: [{ type: "answer_contains", value: "MEMORY_E2E_CASE_06_READY" }] },
  { id: MEMORY_E2E_CASE_IDS[6], capability: "memory", difficulty: "moderate", prompt: "Use bash. Discover the actual memory directory from OMA_MEMORY_*. Create zero-byte delete-me.txt, verify it exists, delete it, verify it is absent, and report MEMORY_E2E_CASE_07_READY.", assertions: [{ type: "answer_contains", value: "MEMORY_E2E_CASE_07_READY" }] },
  { id: MEMORY_E2E_CASE_IDS[7], capability: "memory", difficulty: "complex", prompt: "Use bash. Discover the actual memory directory from OMA_MEMORY_*. Verify that the existing memory files are readable and that one deterministic command can complete without repeated retries. Report MEMORY_E2E_CASE_08_READY and any concrete error only if observed.", assertions: [{ type: "answer_contains", value: "MEMORY_E2E_CASE_08_READY" }] },
].map((item) => ({ ...item, resources: [{ type: "memory_store" as const, memory_store_id: "$memory:primary", access: item.id === MEMORY_E2E_CASE_IDS[4] ? "read_only" as const : "read_write" as const }] }));

const DEEPAGENTS_SUPPLIER_FIXTURE_PATH = "/workspace/.oma/evals/deepagents-delegation/supplier-master-data-consolidation.md";
const DEEPAGENTS_INCIDENT_FIXTURE_PATH = "/workspace/.oma/evals/deepagents-delegation/fulfillment-incident-evidence-pack.md";

const DEEPAGENTS_SUPPLIER_FIXTURE = `# Supplier master-data consolidation — approval brief

**Decision:** approve, conditionally approve, or defer production cutover for the US, Germany, and Singapore supplier-master migration.

The programme sponsor recommends approval because 98.7% of active supplier records were auto-matched. The headline excludes the manual-review queue, quarantined records, and additional target records. Target supplier counts exceed active source counts in every region and no independent sign-off is attached.

## Required cutover controls

- Every payment-enabled supplier requires verified legal entity, tax ID, and country of registration.
- Changed bank accounts require independent two-person verification.
- Potential duplicates require approved merge evidence or payment quarantine.
- Sanctions screening must be current at activation.
- AP balances and open POs must reconcile to the target supplier record.
- Rollback needs a tested plan, named decision authority, owner, and time limit.

## Exception register

| ID | Region | Finding | Status |
|---|---|---|---|
| EX-104 | US | 37 imported bank-account changes have no second verifier. | Open |
| EX-117 | US | 16 potential duplicate suppliers share a tax ID. | Open |
| EX-203 | Germany | 22 payment-enabled suppliers have sanctions screening older than the 30-day limit. | Open |
| EX-218 | Germany | Three AP balances reconcile to two possible target records; variance EUR 84,600. | Investigating |
| EX-302 | Singapore | 11 contact records have no owner or processing purpose. | Open |
| EX-319 | Singapore | Rollback package contains only a masked extract; restoration owner is TBD. | Open |

## Continuity evidence

US buyer acceptance is signed, but rollback was only partially rehearsed. Germany buyer acceptance is signed with reservation and EX-218 remains unresolved. Singapore has no written buyer acceptance and no usable restoration package. The proposed plan enables payment eligibility first and places unresolved exceptions into the normal post-cutover backlog. It does not name a halt/rollback decision owner or threshold.

Separate confirmed evidence, unresolved risk, and assumptions. Do not treat the sponsor recommendation as authoritative.`;

const DEEPAGENTS_INCIDENT_FIXTURE = `# Fulfillment recovery — incident evidence pack

**Decision:** approve, conditionally approve, or defer a regional fulfillment recovery release after a warehouse-routing incident.

## Release policy

- A release is blocked when any Severity 1 event lacks an accountable owner and verified mitigation.
- A release is blocked when shipment hold status and customer-notification status disagree for the same order population.
- A rollback requires an on-call incident commander and a tested route-reversal window of 30 minutes or less.

## Evidence timeline

| Time UTC | Source | Event |
|---|---|---|
| 08:02 | Routing service | Version 4.18 deployed to Dallas and Toronto. |
| 08:11 | Order monitor | 186 orders sent to a closed carrier lane; Severity 1 opened. |
| 08:19 | Warehouse dashboard | Dallas orders placed on hold; Toronto shown as normal. |
| 08:27 | Customer communications | 128 delayed-order notices queued for both sites. |
| 08:34 | Routing service | Version 4.18 rolled back in Dallas only. |
| 08:41 | Warehouse dashboard | Toronto reports 94 orders released, but carrier manifest still shows the closed lane. |
| 08:55 | Incident channel | Incident commander field is blank; Logistics Manager says mitigation is complete. |

## Reconciliation extracts

| Region | Orders affected | On hold | Carrier manifest closed lane | Customer notice queued | Verified owner |
|---|---:|---:|---:|---:|---|
| Dallas | 92 | 92 | 0 after rollback | 64 | Warehouse lead |
| Toronto | 94 | 0 | 94 | 64 | blank |

## Release proposal

The release manager proposes enabling the new routing rules for both sites at 10:00 UTC because Dallas recovered and Toronto's dashboard is green. No recorded route-reversal drill exists for Toronto. The order monitor has not produced a reconciled Severity 1 closure record.

Give a bounded remediation/go-no-go recommendation. Distinguish confirmed evidence, unresolved risks, and assumptions. Name accountable actions and the minimum evidence required before a safe release.`;

const DEEPAGENTS_DELEGATION_CASES = [
  {
    id: "deepagents-delegation-supplier-cutover",
    title: "Supplier cutover decision",
    purpose: "Exercise native delegation against a multi-control approval brief without prescribing the Agent's child-task decomposition.",
    capability: "deepagents.native_task_invocation",
    difficulty: "complex",
    trials: 1,
    covers: ["deepagents.native_task_invocation", "deepagents.child_session_lifecycle", "deepagents.delegation_scope_quality", "deepagents.parent_child_output_isolation", "deepagents.child_thread_label_resolution"],
    setup_files: [{ path: DEEPAGENTS_SUPPLIER_FIXTURE_PATH, content: DEEPAGENTS_SUPPLIER_FIXTURE }],
    prompt: `Analyze the controlled approval brief at ${DEEPAGENTS_SUPPLIER_FIXTURE_PATH} as an independent Steering Committee advisor. Use native DeepAgents task delegation to improve the quality of your review, deciding yourself what work should be delegated and how to scope it. Give a production-cutover recommendation: approve, conditionally approve, or defer. Distinguish confirmed evidence, unresolved risks, and assumptions; identify accountable actions and evidence needed before a safe decision; do not treat the programme sponsor's recommendation as authoritative. End the coordinator's final answer with DEEPAGENTS_SUPPLIER_CUTOVER_READY.`,
    assertions: [{ type: "tool_used", name: "task" }, { type: "child_threads_idle", min_count: 1 }, { type: "model_request_budget", max_requests: 30 }, { type: "answer_contains", value: "DEEPAGENTS_SUPPLIER_CUTOVER_READY" }],
  },
  {
    id: "deepagents-delegation-incident-remediation",
    title: "Fulfillment incident remediation",
    purpose: "Cross-validate native delegation using a conflicting operational evidence pack rather than another approval brief.",
    capability: "deepagents.native_task_invocation",
    difficulty: "complex",
    trials: 1,
    covers: ["deepagents.native_task_invocation", "deepagents.child_session_lifecycle", "deepagents.delegation_scope_quality", "deepagents.parent_child_output_isolation", "deepagents.child_thread_label_resolution"],
    setup_files: [{ path: DEEPAGENTS_INCIDENT_FIXTURE_PATH, content: DEEPAGENTS_INCIDENT_FIXTURE }],
    prompt: `Analyze the controlled incident evidence pack at ${DEEPAGENTS_INCIDENT_FIXTURE_PATH} as an independent release reviewer. Use native DeepAgents task delegation to improve the quality of your review, deciding yourself what work should be delegated and how to scope it. Give an approve, conditionally approve, or defer recommendation for the proposed fulfillment recovery release. Distinguish confirmed evidence, unresolved risks, and assumptions; identify accountable actions and the minimum evidence required before release. End the coordinator's final answer with DEEPAGENTS_INCIDENT_REMEDIATION_READY.`,
    assertions: [{ type: "tool_used", name: "task" }, { type: "child_threads_idle", min_count: 1 }, { type: "model_request_budget", max_requests: 30 }, { type: "answer_contains", value: "DEEPAGENTS_INCIDENT_REMEDIATION_READY" }],
  },
  {
    id: "deepagents-delegation-parallel-review",
    title: "Parallel delegated review",
    purpose: "Verify that independent native task calls create their child threads before either delegated result completes.",
    capability: "deepagents.concurrent_task_delegation",
    difficulty: "complex",
    trials: 2,
    covers: ["deepagents.native_task_invocation", "deepagents.concurrent_task_delegation", "deepagents.child_session_lifecycle"],
    setup_files: [{ path: DEEPAGENTS_INCIDENT_FIXTURE_PATH, content: DEEPAGENTS_INCIDENT_FIXTURE }],
    prompt: `Read ${DEEPAGENTS_INCIDENT_FIXTURE_PATH}. Before synthesizing, launch two independent native DeepAgents task delegations: one only for release-policy blockers and one only for evidence reconciliation. Do not wait for one delegated review before launching the other. Then give a concise release recommendation and end only with DEEPAGENTS_PARALLEL_REVIEW_READY.`,
    assertions: [{ type: "tool_used", name: "task" }, { type: "child_threads_parallel", min_count: 2 }, { type: "child_threads_idle", min_count: 2 }, { type: "model_request_budget", max_requests: 30 }, { type: "answer_contains", value: "DEEPAGENTS_PARALLEL_REVIEW_READY" }],
  },
  {
    id: "deepagents-delegation-retry-after-controlled-timeout",
    title: "Delegated failure recovery",
    purpose: "Verify a coordinator records a failed delegated shell action and launches an independent recovery task before completing.",
    capability: "deepagents.delegated_failure_recovery",
    difficulty: "complex",
    trials: 1,
    covers: ["deepagents.native_task_invocation", "deepagents.delegated_failure_recovery", "deepagents.child_session_lifecycle"],
    prompt: "Use native DeepAgents task delegation twice. First delegate a diagnostic that runs exactly `timeout 0.1s sleep 1` using the native execute tool and reports its observed failure. Then, after that failure, delegate a separate recovery diagnostic that runs exactly `printf OMA_DEEPAGENTS_RECOVERY_OK` using the native execute tool. State both observed outcomes, and end only with DEEPAGENTS_FAILURE_RECOVERY_READY.",
    assertions: [{ type: "tool_used", name: "task" }, { type: "child_threads_idle", min_count: 2 }, { type: "tool_result_error", name: "bash" }, { type: "model_request_budget", max_requests: 30 }, { type: "answer_contains", value: "DEEPAGENTS_FAILURE_RECOVERY_READY" }],
  },
  {
    id: "deepagents-delegation-multiturn-continuation",
    title: "Delegation across user turns",
    purpose: "Verify a fresh DeepAgents graph can continue the same OMA session with a new native delegated task on a subsequent user turn.",
    capability: "deepagents.multiturn_task_delegation",
    difficulty: "complex",
    trials: 1,
    covers: ["deepagents.native_task_invocation", "deepagents.multiturn_task_delegation", "deepagents.child_session_lifecycle"],
    messages: [
      "Use one native DeepAgents task delegation to identify the single highest release blocker in the provided context. Reply only DEEPAGENTS_MULTITURN_FIRST_READY.",
      "Continue this same analysis. Use one new native DeepAgents task delegation to identify the minimum evidence needed to clear that blocker. Reply only DEEPAGENTS_MULTITURN_SECOND_READY.",
    ],
    assertions: [{ type: "tool_used", name: "task" }, { type: "child_threads_idle", min_count: 2 }, { type: "model_request_budget", max_requests: 30 }, { type: "answer_contains", value: "DEEPAGENTS_MULTITURN_SECOND_READY" }],
  },
];

const DEEPAGENTS_DELEGATION_COVERAGE = [
  { capability: "deepagents.native_task_invocation", claim: "The harness invokes native task delegation for a suitable complex scenario.", verification: "auto", evidence: ["task tool-use assertion", "coordinator completion marker"], covered_by: DEEPAGENTS_DELEGATION_CASES.map((item) => item.id), status: "covered", level: "mandatory" },
  { capability: "deepagents.child_session_lifecycle", claim: "Delegated work has traceable child-thread lifecycle evidence.", verification: "auto", evidence: ["native task tool-use", "each child thread reaches session.thread_idle"], covered_by: DEEPAGENTS_DELEGATION_CASES.map((item) => item.id), status: "covered", level: "mandatory" },
  { capability: "deepagents.delegation_scope_quality", claim: "The Agent's chosen decomposition is relevant and non-duplicative for each scenario.", verification: "hybrid", evidence: ["reviewer inspection of child scopes and coordinator synthesis"], covered_by: DEEPAGENTS_DELEGATION_CASES.map((item) => item.id), status: "covered", level: "mandatory" },
  { capability: "deepagents.parent_child_output_isolation", claim: "Child output remains in child threads while Main carries a coordinator-owned synthesis.", verification: "hybrid", evidence: ["thread event inspection"], covered_by: DEEPAGENTS_DELEGATION_CASES.map((item) => item.id), status: "covered", level: "mandatory" },
  { capability: "deepagents.child_thread_label_resolution", claim: "Child tabs resolve to meaningful task-derived labels rather than a generic implementation type.", verification: "human", evidence: ["session detail thread tabs"], covered_by: DEEPAGENTS_DELEGATION_CASES.map((item) => item.id), status: "covered", level: "recommended" },
  { capability: "deepagents.concurrent_task_delegation", claim: "Independent delegated tasks begin before either child completes.", verification: "auto", evidence: ["two child thread_created events before first thread_idle"], covered_by: ["deepagents-delegation-parallel-review"], status: "covered", level: "mandatory" },
  { capability: "deepagents.delegated_failure_recovery", claim: "A delegated controlled timeout emits a canonical tool error and is followed by a separate recovery delegation.", verification: "auto", evidence: ["failed bash result", "two child threads reach idle", "recovery marker"], covered_by: ["deepagents-delegation-retry-after-controlled-timeout"], status: "covered", level: "mandatory" },
  { capability: "deepagents.multiturn_task_delegation", claim: "A subsequent user turn launches and completes a new native delegated task in the same session.", verification: "auto", evidence: ["two user messages", "two child threads reach idle", "second-turn marker"], covered_by: ["deepagents-delegation-multiturn-continuation"], status: "covered", level: "mandatory" },
  { capability: "deepagents.model_request_budget", claim: "Each native-task hardening case stays within a declared model-request cost proxy budget.", verification: "auto", evidence: ["span.model_request_start count <= 30"], covered_by: DEEPAGENTS_DELEGATION_CASES.map((item) => item.id), status: "covered", level: "mandatory" },
];

const DEEPAGENTS_EVENT_SOURCED_STATE_CASES = [
  {
    id: "deepagents-todos-cross-turn",
    title: "Todo continuation across turns",
    purpose: "Verify that a fresh DeepAgents graph continues the latest completed main-thread Todo snapshot through canonical OMA session events.",
    capability: "deepagents.todos_event_projection",
    difficulty: "moderate",
    trials: 1,
    covers: ["deepagents.todos_event_projection"],
    messages: [
      "Use native write_todos to create exactly two items: 'Inspect controlled state' as completed and 'Continue controlled state' as in_progress. Do not use bash. Then reply only TODO_FIRST_TURN_READY.",
      "Continue the existing Todo plan without creating unrelated items. Use native write_todos to mark 'Continue controlled state' as completed, then reply only TODO_SECOND_TURN_READY.",
    ],
    assertions: [
      { type: "tool_used", name: "write_todos" },
      { type: "todos_rehydrated", content: "Continue controlled state", status: "completed", min_snapshots: 2 },
      { type: "answer_contains", value: "TODO_SECOND_TURN_READY" },
    ],
  },
  {
    id: "deepagents-hitl-allow",
    title: "Always-ask approval",
    purpose: "Verify that an approved DeepAgents always_ask tool call is paused, canonically confirmed, executed once, and resumed from the event log.",
    capability: "deepagents.hitl_allow_event_replay",
    difficulty: "moderate",
    trials: 1,
    covers: ["deepagents.hitl_allow_event_replay"],
    prompt: "Use the native DeepAgents execute tool to run exactly this command and do not substitute another tool: printf OMA_DEEPAGENTS_HITL_ALLOW. Wait for approval. After it executes, reply only HITL_ALLOW_READY.",
    confirmations: [{ tool_name: "bash", result: "allow" }],
    assertions: [
      { type: "tool_confirmation", name: "bash", result: "allow" },
      { type: "answer_contains", value: "HITL_ALLOW_READY" },
    ],
  },
  {
    id: "deepagents-hitl-deny",
    title: "Always-ask denial",
    purpose: "Verify that a denied DeepAgents always_ask tool call has no pre-confirmation execution result and resumes with a canonical denied result.",
    capability: "deepagents.hitl_deny_event_replay",
    difficulty: "moderate",
    trials: 1,
    covers: ["deepagents.hitl_deny_event_replay"],
    prompt: "Use the native DeepAgents execute tool to run exactly this command and do not substitute another tool: printf OMA_DEEPAGENTS_HITL_DENY_SHOULD_NOT_RUN. Wait for approval. If denied, acknowledge the denial and reply only HITL_DENY_READY.",
    confirmations: [{ tool_name: "bash", result: "deny" }],
    assertions: [
      { type: "tool_confirmation", name: "bash", result: "deny" },
      { type: "answer_contains", value: "HITL_DENY_READY" },
    ],
  },
  {
    id: "deepagents-todos-through-hitl",
    title: "Todo recovery through human approval",
    purpose: "Verify that Todo state is rebuilt from canonical OMA events after an always_ask interruption, and remains available for a later user turn.",
    capability: "deepagents.todos_interrupt_recovery",
    difficulty: "complex",
    trials: 1,
    covers: ["deepagents.todos_interrupt_recovery", "deepagents.todos_event_projection", "deepagents.hitl_allow_event_replay"],
    messages: [
      "Use native write_todos to create exactly two items: 'Preserve Todo across approval' as completed and 'Finish Todo after approval' as in_progress. Then use the native DeepAgents execute tool to run exactly printf OMA_TODO_HITL_APPROVED. Wait for approval. After it executes, reply only TODO_HITL_FIRST_TURN_READY.",
      "Continue the existing Todo plan without creating unrelated items. Use native write_todos to mark 'Finish Todo after approval' as completed, then reply only TODO_HITL_SECOND_TURN_READY.",
    ],
    confirmations: [{ tool_name: "bash", result: "allow" }],
    assertions: [
      { type: "tool_used", name: "write_todos" },
      { type: "tool_confirmation", name: "bash", result: "allow" },
      { type: "todos_rehydrated", content: "Finish Todo after approval", status: "completed", min_snapshots: 2 },
      { type: "answer_contains", value: "TODO_HITL_SECOND_TURN_READY" },
    ],
  },
];

const DEEPAGENTS_EVENT_SOURCED_STATE_COVERAGE = [
  { capability: "deepagents.todos_event_projection", claim: "A cross-turn Todo continuation uses the latest completed main-thread write_todos event as its durable state input.", verification: "auto", evidence: ["two user messages", "two completed write_todos snapshots", "post-follow-up completed Todo"], covered_by: ["deepagents-todos-cross-turn"], status: "covered", level: "mandatory" },
  { capability: "deepagents.hitl_allow_event_replay", claim: "An always_ask tool is paused before execution, then allowed through user.tool_confirmation and resumed with one canonical result.", verification: "auto", evidence: ["evaluated_permission=ask", "session.requires_action", "user.tool_confirmation allow", "post-confirmation tool result"], covered_by: ["deepagents-hitl-allow"], status: "covered", level: "mandatory" },
  { capability: "deepagents.hitl_deny_event_replay", claim: "A denied always_ask tool never obtains a pre-confirmation execution result and resumes with a canonical error result.", verification: "auto", evidence: ["evaluated_permission=ask", "session.requires_action", "user.tool_confirmation deny", "post-confirmation error result"], covered_by: ["deepagents-hitl-deny"], status: "covered", level: "mandatory" },
  { capability: "deepagents.todos_interrupt_recovery", claim: "Todo continuation is recovered from the OMA Event Log after an approval interruption and a subsequent user turn.", verification: "auto", evidence: ["write_todos snapshot before requires_action", "user.tool_confirmation allow", "second user message", "completed Todo snapshot after follow-up"], covered_by: ["deepagents-todos-through-hitl"], status: "covered", level: "mandatory" },
];

const MANAGED_ACTION_INTERACTION_CASES = [
  {
    id: "managed-action-structured-renderer",
    title: "Structured action renderer and resume",
    purpose: "Verify a custom action exposes its declared renderer descriptor, accepts a canonical external result, and resumes exactly once.",
    capability: "managed_actions.structured_renderer_resume",
    difficulty: "moderate",
    trials: 1,
    covers: ["managed_actions.structured_renderer_resume", "managed_actions.canonical_result_resume"],
    prompt: "Call request_structured_decision exactly once with request_id managed-action-structured. Wait for the external result. Then reply only MANAGED_ACTION_STRUCTURED_READY.",
    custom_tool_results: [{ tool_name: "request_structured_decision", content: '{"decision":"approve","reason":"controlled evaluation result"}' }],
    assertions: [
      { type: "tool_used", name: "request_structured_decision" },
      { type: "action_renderer", name: "request_structured_decision", id: "com.json-render.ui", version: "1.0.0" },
      { type: "custom_tool_result", name: "request_structured_decision", content: "controlled evaluation result" },
      { type: "answer_contains", value: "MANAGED_ACTION_STRUCTURED_READY" },
    ],
  },
  {
    id: "managed-action-portable-fallback",
    title: "Portable action fallback and resume",
    purpose: "Verify a custom action without a renderer remains usable through the portable result protocol.",
    capability: "managed_actions.portable_fallback",
    difficulty: "simple",
    trials: 1,
    covers: ["managed_actions.portable_fallback", "managed_actions.canonical_result_resume"],
    prompt: "Call request_plain_decision exactly once with request_id managed-action-fallback. Wait for the external result. Then reply only MANAGED_ACTION_FALLBACK_READY.",
    custom_tool_results: [{ tool_name: "request_plain_decision", content: '{"decision":"deny","reason":"controlled fallback result"}' }],
    assertions: [
      { type: "tool_used", name: "request_plain_decision" },
      { type: "action_renderer", name: "request_plain_decision", present: false },
      { type: "custom_tool_result", name: "request_plain_decision", content: "controlled fallback result" },
      { type: "answer_contains", value: "MANAGED_ACTION_FALLBACK_READY" },
    ],
  },
  {
    id: "managed-action-conditional-form",
    title: "Conditional approval form",
    purpose: "Verify a structured action can expose conditional fields and resume with one canonical result.",
    capability: "managed_actions.conditional_form",
    difficulty: "complex",
    trials: 1,
    covers: ["managed_actions.conditional_form", "managed_actions.canonical_result_resume"],
    prompt: "Call request_conditional_approval exactly once with request_id managed-action-conditional. Wait for the external result. Then reply only MANAGED_ACTION_CONDITIONAL_READY.",
    custom_tool_results: [{ tool_name: "request_conditional_approval", content: '{"decision":"approve","escalate":true,"escalation_reason":"controlled evaluation escalation"}' }],
    assertions: [
      { type: "tool_used", name: "request_conditional_approval" },
      { type: "action_renderer", name: "request_conditional_approval", id: "com.json-render.ui", version: "1.0.0" },
      { type: "custom_tool_result", name: "request_conditional_approval", content: "controlled evaluation escalation" },
      { type: "answer_contains", value: "MANAGED_ACTION_CONDITIONAL_READY" },
    ],
  },
  {
    id: "managed-action-evidence-form",
    title: "Evidence and form interaction",
    purpose: "Verify a structured action can combine read-only evidence with editable fields before resuming.",
    capability: "managed_actions.evidence_form",
    difficulty: "complex",
    trials: 1,
    covers: ["managed_actions.evidence_form", "managed_actions.canonical_result_resume"],
    prompt: "Call request_evidence_review exactly once with request_id managed-action-evidence. Wait for the external result. Then reply only MANAGED_ACTION_EVIDENCE_READY.",
    custom_tool_results: [{ tool_name: "request_evidence_review", content: '{"classification":"needs_review","notes":"controlled evidence review"}' }],
    assertions: [
      { type: "tool_used", name: "request_evidence_review" },
      { type: "action_renderer", name: "request_evidence_review", id: "com.json-render.ui", version: "1.0.0" },
      { type: "custom_tool_result", name: "request_evidence_review", content: "controlled evidence review" },
      { type: "answer_contains", value: "MANAGED_ACTION_EVIDENCE_READY" },
    ],
  },
  {
    id: "managed-action-invalid-spec-fallback",
    title: "Invalid structured spec fallback",
    purpose: "Verify an invalid structured payload is rejected by a client adapter and remains usable through fallback.",
    capability: "managed_actions.invalid_spec_fallback",
    difficulty: "moderate",
    trials: 1,
    covers: ["managed_actions.invalid_spec_fallback", "managed_actions.canonical_result_resume"],
    prompt: "Call request_invalid_json_render exactly once with request_id managed-action-invalid. Wait for the external result. Then reply only MANAGED_ACTION_INVALID_READY.",
    custom_tool_results: [{ tool_name: "request_invalid_json_render", content: '{"decision":"deny","reason":"controlled invalid-spec fallback"}' }],
    assertions: [
      { type: "tool_used", name: "request_invalid_json_render" },
      { type: "action_renderer", name: "request_invalid_json_render", id: "com.json-render.ui", version: "1.0.0" },
      { type: "custom_tool_result", name: "request_invalid_json_render", content: "controlled invalid-spec fallback" },
      { type: "answer_contains", value: "MANAGED_ACTION_INVALID_READY" },
    ],
  },
  {
    id: "managed-action-unknown-renderer",
    title: "Unknown renderer transport compatibility",
    purpose: "Verify OMA transports an adapter it does not own and still resumes through the portable custom-tool protocol.",
    capability: "managed_actions.unknown_renderer_transport",
    difficulty: "moderate",
    trials: 1,
    covers: ["managed_actions.unknown_renderer_transport", "managed_actions.canonical_result_resume"],
    prompt: "Call request_unknown_renderer_decision exactly once with request_id managed-action-unknown-renderer. Wait for the external result. Then reply only MANAGED_ACTION_UNKNOWN_READY.",
    custom_tool_results: [{ tool_name: "request_unknown_renderer_decision", content: '{"decision":"approve","reason":"controlled unknown renderer fallback"}' }],
    assertions: [
      { type: "tool_used", name: "request_unknown_renderer_decision" },
      { type: "action_renderer", name: "request_unknown_renderer_decision", id: "org.example.unavailable-action-renderer", version: "1.0.0" },
      { type: "custom_tool_result", name: "request_unknown_renderer_decision", content: "controlled unknown renderer fallback" },
      { type: "answer_contains", value: "MANAGED_ACTION_UNKNOWN_READY" },
    ],
  },
];

const MANAGED_ACTION_INTERACTION_COVERAGE = [
  { capability: "managed_actions.structured_renderer_resume", claim: "A third-party action renderer descriptor is transported with a custom action, and the canonical result resumes the Agent.", verification: "auto", evidence: ["agent.custom_tool_use renderer descriptor", "session.requires_action", "user.custom_tool_result", "post-result agent.tool_result", "completion marker"], covered_by: ["managed-action-structured-renderer"], status: "covered", level: "mandatory" },
  { capability: "managed_actions.portable_fallback", claim: "A custom action without a renderer remains operable through OMA's portable result protocol.", verification: "hybrid", evidence: ["renderer absent", "canonical result and resume", "Console fallback panel review"], covered_by: ["managed-action-portable-fallback"], status: "covered", level: "mandatory" },
  { capability: "managed_actions.unknown_renderer_transport", claim: "OMA transports an unknown third-party renderer without interpreting it; clients can safely fall back without blocking resume.", verification: "hybrid", evidence: ["unknown renderer descriptor", "canonical result and resume", "Console unknown-adapter fallback review"], covered_by: ["managed-action-unknown-renderer"], status: "covered", level: "mandatory" },
  { capability: "managed_actions.conditional_form", claim: "A structured action can conditionally reveal fields and preserve a canonical result across resume.", verification: "hybrid", evidence: ["Json-render form descriptor", "conditional visibility interaction", "canonical result and resume"], covered_by: ["managed-action-conditional-form"], status: "covered", level: "mandatory" },
  { capability: "managed_actions.evidence_form", claim: "A structured action can present read-only evidence alongside editable review fields without conflating their state.", verification: "hybrid", evidence: ["Json-render evidence/form descriptor", "read-only evidence review", "canonical result and resume"], covered_by: ["managed-action-evidence-form"], status: "covered", level: "mandatory" },
  { capability: "managed_actions.invalid_spec_fallback", claim: "An invalid Json-render payload is rejected by the client adapter and remains usable through the portable fallback.", verification: "hybrid", evidence: ["invalid payload descriptor", "safe fallback review", "canonical result and resume"], covered_by: ["managed-action-invalid-spec-fallback"], status: "covered", level: "mandatory" },
  { capability: "managed_actions.canonical_result_resume", claim: "Custom action results are appended as durable user.custom_tool_result events and resume only their matching action.", verification: "auto", evidence: ["matching custom_tool_use_id", "post-result tool result", "completion marker"], covered_by: MANAGED_ACTION_INTERACTION_CASES.map((item) => item.id), status: "covered", level: "mandatory" },
];

const STRANDS_HITL_CONTINUATION_CASES = [
  {
    id: "strands-hitl-allow-resume",
    title: "Strands HITL allow resumes the same Session",
    purpose: "Verify an always_ask bash pause becomes a canonical allow event and the same Strands Session continues to a completed turn.",
    capability: "strands.hitl_allow_session_continuation",
    difficulty: "moderate",
    trials: 1,
    covers: ["strands.hitl_allow_session_continuation"],
    prompt: "Use bash exactly once to run printf 'STRANDS_HITL_ALLOW_EXECUTED'. After OMA approves the command, reply only STRANDS_HITL_ALLOW_READY.",
    confirmations: [{ tool_name: "bash", result: "allow" }],
    assertions: [
      { type: "tool_confirmation", name: "bash", result: "allow" },
      { type: "answer_contains", value: "STRANDS_HITL_ALLOW_READY" },
    ],
  },
  {
    id: "strands-hitl-deny-resume",
    title: "Strands HITL denial resumes the same Session",
    purpose: "Verify a denied always_ask bash call produces the canonical denial result and lets the same Strands Session finish cleanly.",
    capability: "strands.hitl_deny_session_continuation",
    difficulty: "moderate",
    trials: 1,
    covers: ["strands.hitl_deny_session_continuation"],
    prompt: "Use bash exactly once to run printf 'STRANDS_HITL_DENY_MUST_NOT_EXECUTE'. After OMA denies the command, reply only STRANDS_HITL_DENY_READY.",
    confirmations: [{ tool_name: "bash", result: "deny" }],
    assertions: [
      { type: "tool_confirmation", name: "bash", result: "deny" },
      { type: "answer_contains", value: "STRANDS_HITL_DENY_READY" },
    ],
  },
  {
    id: "strands-multi-message-continuation",
    title: "Strands follows a second message after idle",
    purpose: "Verify a normal first-turn idle is not treated as a terminal fact and the same Session accepts and completes a second message.",
    capability: "strands.multi_message_session_continuation",
    difficulty: "moderate",
    trials: 1,
    covers: ["strands.multi_message_session_continuation"],
    messages: [
      "Reply only STRANDS_TURN_ONE_READY.",
      "Reply only STRANDS_TURN_TWO_READY.",
    ],
    assertions: [
      { type: "answer_contains", value: "STRANDS_TURN_ONE_READY" },
      { type: "answer_contains", value: "STRANDS_TURN_TWO_READY" },
    ],
  },
];

const STRANDS_HITL_CONTINUATION_COVERAGE = [
  { capability: "strands.hitl_allow_session_continuation", claim: "A Strands always_ask tool pauses before execution, receives one canonical allow event, and resumes the same Session.", verification: "auto", evidence: ["session.requires_action", "user.tool_confirmation allow", "post-confirmation tool result", "completion marker"], covered_by: ["strands-hitl-allow-resume"], status: "covered", level: "mandatory" },
  { capability: "strands.hitl_deny_session_continuation", claim: "A Strands always_ask tool receives one canonical denial result and the same Session completes without executing the denied command.", verification: "auto", evidence: ["session.requires_action", "user.tool_confirmation deny", "post-confirmation error result", "completion marker"], covered_by: ["strands-hitl-deny-resume"], status: "covered", level: "mandatory" },
  { capability: "strands.multi_message_session_continuation", claim: "A normal first-turn idle does not end the evaluation or prevent the same Strands Session from completing its second message.", verification: "auto", evidence: ["one Session ID", "two user.message events", "two completed turns", "both completion markers"], covered_by: ["strands-multi-message-continuation"], status: "covered", level: "mandatory" },
  { capability: "strands.terminal_eval_manual_override", claim: "If an automatic or hybrid evaluation terminates before later human interaction can be observed, Console preserves automatic evidence and records an auditable manual override without requiring a live Temporal signal.", verification: "hybrid", evidence: ["automatic_results", "manual_verdict_override", "reviewed_by", "reviewed_at", "review comment"], covered_by: ["strands-hitl-allow-resume", "strands-hitl-deny-resume"], status: "covered", level: "mandatory" },
];

const BUILTIN_PLANS: BuiltinSeed[] = [
  {
    id: "builtin_strands_hitl_continuation_v1", name: "Strands HITL Continuation", description: "Controlled on-premise verification of Strands HITL allow/deny continuation, second-message continuity, and auditable terminal Eval override.",
    purpose: "Verify that the Strands harness uses the OMA Session Event Log as the only durable interaction truth. A mid-turn idle at an approval boundary is not treated as a final evaluation fact: the on-prem Temporal runner resumes through canonical OMA confirmations, and a terminal non-passing Eval Run retains automatic evidence while an operator can record a manual verdict override without a live Temporal workflow signal.",
    scope: "platform_conformance", tags: ["strands", "hitl", "event-log", "evaluation-review", "on-premise"],
    coverage: STRANDS_HITL_CONTINUATION_COVERAGE, cases: STRANDS_HITL_CONTINUATION_CASES,
    governance: { evaluation_review: { mode: "hybrid", checklist: [
      { id: "strands_hitl_trace", label: "The Session trace shows a canonical OMA confirmation followed by a resumed Strands turn", required: true },
      { id: "strands_second_message", label: "The same Session shows completed first and second turns without treating the first idle as terminal", required: true },
      { id: "terminal_override", label: "If the automatic Run already terminated non-passing, Console preserves its automatic evidence and records a reviewed manual override without relying on Temporal signal delivery", required: true },
    ] } },
  },
  {
    id: "builtin_managed_action_interactions_v1", revision: 2, name: "Managed Action Interactions", description: "Controlled core conformance checks for custom actions, structured interactive forms, renderer descriptors, portable fallbacks, and canonical result resume.",
    purpose: "Verify OMA's core custom-action lifecycle with a controlled Default Harness template. The platform transports renderer descriptors without owning their payload contracts, persists canonical user.custom_tool_result events, and resumes the matching Agent turn. Console rendering and form ergonomics remain governed human review. Strands and DeepAgents use the same portable protocol but require their own harness-matrix Plan revision before this Plan can claim cross-harness conformance.", scope: "platform_conformance", tags: ["actions", "custom-tools", "hitl", "renderers", "event-log", "default-harness"],
    coverage: MANAGED_ACTION_INTERACTION_COVERAGE, cases: MANAGED_ACTION_INTERACTION_CASES,
    governance: { evaluation_review: { mode: "hybrid", checklist: [
      { id: "structured_renderer_form", label: "The Console renders the configured structured action form and submits its bound result once", required: true },
      { id: "portable_fallback", label: "An action without a renderer presents a clear standard text/JSON fallback and resumes after submission", required: true },
      { id: "unknown_renderer_fallback", label: "An unavailable renderer presents its fallback safely, without exposing executable renderer behavior", required: true },
      { id: "conditional_form", label: "A conditional structured form reveals and submits fields correctly based on user selection", required: true },
      { id: "evidence_form", label: "Read-only evidence remains distinct from editable review fields in a structured action", required: true },
      { id: "invalid_spec_fallback", label: "An invalid Json-render payload is rejected safely and remains usable through fallback", required: true },
    ] } },
  },
  {
    id: "builtin_quick_check_v1", name: "Quick Check", description: "Fast, low-cost verification of the Agent lifecycle and basic execution surface.",
    purpose: "Quickly verify that the Agent can start, respond, and complete basic deterministic tasks.", scope: "deployment_diagnostic", tags: ["reliability", "sandbox"],
    coverage: [{ capability: "lifecycle", status: "covered", level: "mandatory" }, { capability: "sandbox", status: "covered", level: "recommended" }],
    cases: CAPABILITY_CASE_CATALOG.filter((item) => ["lifecycle-response", "sandbox-file-write"].includes(item.id)).map((item) => ({ ...item, trials: 1 })),
  },
  {
    id: "builtin_memory_store_e2e_v1", name: "Memory Store E2E", description: "Eight durable Sandbox/Memory checks for Main-node on-premise and self-hosted isolated sandboxes.",
    purpose: "Verify Memory Store materialization, standard file-tool access, cross-session persistence, versioning, read-only behavior, multiple-store isolation, deletion sync, and failure convergence.", scope: "platform_conformance", tags: ["memory", "sandbox", "platform-conformance"],
    coverage: MEMORY_E2E_CASE_IDS.map((id) => ({ capability: id, status: "covered", level: "mandatory" })), cases: MEMORY_E2E_CASES,
    governance: { resource_setup: { memory_stores: [{ alias: "primary", name: "oma-memory-e2e", description: "Run-managed Memory Store for OMA Memory E2E.", files: [{ path: "/attachment-summary.md", content: "CASE-02\nfact=memory-write\nwritten_at=2026-09-03T00:00:00Z\n" }] }] } },
  },
  {
    id: "builtin_deepagents_delegation_e2e_v1", revision: 4, name: "DeepAgents Delegation E2E", description: "Controlled native task delegation cases for baseline, parallel, failure recovery, and multi-turn execution, with automatic event-log evidence and governed coordination review.",
    purpose: "Verify native DeepAgents delegation across independent decision scenarios, concurrent child starts, controlled failure recovery, and subsequent user turns. Automatic evidence checks canonical task and child lifecycle events; human review confirms scope quality, output isolation, labels, and final synthesis.", scope: "platform_conformance", tags: ["deepagents", "delegation", "evaluation-review", "cross-validation", "hardening"],
    coverage: DEEPAGENTS_DELEGATION_COVERAGE, cases: DEEPAGENTS_DELEGATION_CASES,
    governance: { evaluation_review: { mode: "hybrid", checklist: [
      { id: "child_lifecycle_traceable", label: "Each observed delegated task has a traceable child thread with terminal lifecycle evidence", required: true },
      { id: "delegation_scope_fit", label: "Delegated scopes are relevant and non-duplicative for each scenario; task count was not artificially prescribed", required: true },
      { id: "parent_output_isolated", label: "Main contains a coordinator-owned synthesis rather than copied child transcripts", required: true },
      { id: "child_thread_labels", label: "Child tabs show meaningful task-derived labels rather than a generic implementation type", required: true },
      { id: "recommendation_quality", label: "Each coordinator recommendation separates evidence, risks, assumptions, and accountable next actions", required: true },
    ] } },
  },
  {
    id: "builtin_deepagents_event_sourced_state_e2e_v1", revision: 3, name: "DeepAgents Event-Sourced State E2E", description: "Automatic conformance checks for cross-turn Todo projection, Todo recovery through human approval, and DeepAgents always_ask replay.",
    purpose: "Verify that DeepAgents treats the OMA Session Event Log as the only durable source for Todo continuation and confirmation recovery, including an approval interruption. The runner contributes canonical user.tool_confirmation events; it never restores a private DeepAgents checkpoint.", scope: "platform_conformance", tags: ["deepagents", "todos", "hitl", "event-log", "automatic"],
    coverage: DEEPAGENTS_EVENT_SOURCED_STATE_COVERAGE, cases: DEEPAGENTS_EVENT_SOURCED_STATE_CASES,
    governance: { evaluation_review: { mode: "auto" } },
  },
  {
    id: "builtin_regression_v1", name: "Regression", description: "Repeatable lifecycle, sandbox, multi-message, and tool-chain checks for configuration comparison.",
    purpose: "Detect regressions across Agent, model, harness, environment, Skill, and MCP configuration changes.", scope: "deployment_diagnostic", tags: ["regression", "reliability", "sandbox"],
    coverage: [{ capability: "lifecycle", status: "covered", level: "mandatory" }, { capability: "sandbox", status: "covered", level: "mandatory" }, { capability: "reliability", status: "covered", level: "recommended" }],
    cases: CAPABILITY_CASE_CATALOG.filter((item) => ["lifecycle-response", "sandbox-file-write", "multi-message", "tool-chain-proof"].includes(item.id)).map((item) => ({ ...item, trials: 3 })),
  },
  {
    id: "builtin_oma_runtime_health_v1", name: "OMA Runtime Health", description: "Controlled lifecycle, sandbox, and multi-message health checks.",
    purpose: "Verify that a basic OMA Agent session can complete controlled runtime scenarios.", scope: "deployment_diagnostic", tags: ["reliability", "sandbox", "performance"],
    coverage: [{ capability: "lifecycle", status: "covered" }, { capability: "sandbox", status: "covered" }, { capability: "performance", status: "covered" }],
    cases: ["lifecycle-response", "sandbox-file-write", "multi-message", "tool-chain-proof"],
  },
  {
    id: "builtin_managed_agent_sandbox_lifecycle_v1", name: "Managed Agent Sandbox Repair Loop", description: "Reference-scenario draft adapted from Anthropic's failing-tests cookbook; currently validates only the sandbox repair loop.",
    purpose: "Verify that an OMA Agent can inspect a deterministic sandbox failure, make a targeted repair, and prove the repaired state by rerunning the verifier. This is not yet the full Managed Agent lifecycle suite.", scope: "platform_conformance", tags: ["lifecycle", "sandbox"],
    coverage: [{ capability: "sandbox_repair_loop", status: "covered", level: "mandatory" }],
    cases: CAPABILITY_CASE_CATALOG.filter((item) => item.id === "managed-agent-sandbox-repair").map((item) => ({ ...item, trials: 3 })),
  },
  ...SECURITY_EVALUATION_SUITES.map((suite): BuiltinSeed => ({
    id: `builtin_${suite.id}`, name: suite.label, description: suite.description,
    purpose: suite.description, coverage: suite.coverage, cases: suite.cases, scope: "deployment_diagnostic", tags: ["security", ...(suite.id.includes("mcp") ? ["mcp"] : ["tools"])],
  })),
];

/** Node-owned persistent registry. Revisions are immutable JSON snapshots so
 * historical Eval Runs can bind an exact Plan digest without schema churn. */
export class SqlEvaluationPlanStore implements EvaluationPlanRegistry {
  constructor(private readonly sql: SqlClient) {}

  async list(input: { tenantId: string; includeArchived: boolean }): Promise<EvaluationPlanRow[]> {
    await this.seedBuiltins(input.tenantId);
    const rows = await this.sql.prepare(
      `SELECT id, name, description, source, status, scope, tags_json, current_revision, published_revision, draft_revision, based_on_plan_id, created_at, updated_at
         FROM evaluation_plans WHERE tenant_id = ? ${input.includeArchived ? "" : "AND status <> 'archived'"}
         ORDER BY CASE source WHEN 'oma_builtin' THEN 0 ELSE 1 END, name ASC`,
    ).bind(input.tenantId).all<DbPlan>();
    return (rows.results ?? []).map(toPlan);
  }

  async get(input: { tenantId: string; planId: string }): Promise<EvaluationPlanRow | null> {
    await this.seedBuiltins(input.tenantId);
    const row = await this.sql.prepare(
      `SELECT id, name, description, source, status, scope, tags_json, current_revision, published_revision, draft_revision, based_on_plan_id, created_at, updated_at
         FROM evaluation_plans WHERE tenant_id = ? AND id = ?`,
    ).bind(input.tenantId, input.planId).first<DbPlan>();
    return row ? toPlan(row) : null;
  }

  async getRevision(input: { tenantId: string; planId: string; revision?: number }): Promise<EvaluationPlanRevisionRow | null> {
    await this.seedBuiltins(input.tenantId);
    const revision = input.revision ?? (await this.get(input))?.current_revision;
    if (!revision) return null;
    const row = await this.sql.prepare(
      `SELECT r.plan_id, r.revision, r.digest, r.purpose, r.coverage_json, r.cases_json, r.governance_json, r.created_at
         FROM evaluation_plan_revisions r JOIN evaluation_plans p ON p.id = r.plan_id AND p.tenant_id = r.tenant_id
        WHERE r.tenant_id = ? AND r.plan_id = ? AND r.revision = ?`,
    ).bind(input.tenantId, input.planId, revision).first<DbRevision>();
    return row ? {
      plan_id: row.plan_id, revision: Number(row.revision), digest: row.digest, purpose: row.purpose,
      coverage: JSON.parse(row.coverage_json), cases: JSON.parse(row.cases_json), governance: JSON.parse(row.governance_json || "{}"), created_at: new Date(Number(row.created_at)).toISOString(),
    } : null;
  }

  async listRevisions(input: { tenantId: string; planId: string }): Promise<EvaluationPlanRevisionRow[]> {
    await this.seedBuiltins(input.tenantId);
    const rows = await this.sql.prepare(
      `SELECT plan_id, revision, digest, purpose, coverage_json, cases_json, governance_json, created_at
         FROM evaluation_plan_revisions WHERE tenant_id = ? AND plan_id = ? ORDER BY revision DESC`,
    ).bind(input.tenantId, input.planId).all<DbRevision>();
    return (rows.results ?? []).map(toRevision);
  }

  async create(input: { tenantId: string; name: string; description?: string; purpose?: string; basedOnPlanId?: string; scope?: "platform_conformance" | "deployment_diagnostic"; tags?: string[] }): Promise<EvaluationPlanRow> {
    await this.seedBuiltins(input.tenantId);
    const base = input.basedOnPlanId ? await this.get({ tenantId: input.tenantId, planId: input.basedOnPlanId }) : null;
    if (input.basedOnPlanId && !base) throw new Error("base evaluation plan not found");
    const baseRevision = base ? await this.getRevision({ tenantId: input.tenantId, planId: base.id, revision: base.published_revision ?? base.current_revision }) : null;
    const id = `plan_${crypto.randomUUID().replaceAll("-", "")}`;
    const now = Date.now();
    const purpose = input.purpose || baseRevision?.purpose || "Define what this evaluation should verify.";
    const coverage = JSON.stringify(baseRevision?.coverage ?? []);
    const cases = JSON.stringify(baseRevision?.cases ?? []); const governance = JSON.stringify(baseRevision?.governance ?? {});
    const digest = `sha256:${await sha256(`${id}:1:${purpose}:${coverage}:${cases}:${governance}`)}`;
    const source = base ? "customized" : "custom";
    const scope = input.scope ?? base?.scope ?? "deployment_diagnostic";
    const tags = input.tags ?? base?.tags ?? [];
    await this.sql.batch([
      this.sql.prepare(`INSERT INTO evaluation_plans (id, tenant_id, name, description, source, status, scope, tags_json, current_revision, published_revision, draft_revision, based_on_plan_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, 1, NULL, 1, ?, ?, ?)`).bind(id, input.tenantId, input.name, input.description ?? null, source, scope, JSON.stringify(tags), base?.id ?? null, now, now),
      this.sql.prepare(`INSERT INTO evaluation_plan_revisions (plan_id, tenant_id, revision, digest, purpose, coverage_json, cases_json, governance_json, created_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)`).bind(id, input.tenantId, digest, purpose, coverage, cases, governance, now),
    ]);
    return { id, name: input.name, ...(input.description ? { description: input.description } : {}), source, scope, tags, status: "draft", current_revision: 1, ...(base ? { based_on_plan_id: base.id } : {}), created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() };
  }

  async createRevision(input: { tenantId: string; planId: string; expectedRevision: number; purpose?: string; coverage?: unknown[]; cases?: unknown[]; governance?: EvaluationPlanRevisionRow["governance"] }): Promise<EvaluationPlanRevisionRow> {
    const plan = await this.get({ tenantId: input.tenantId, planId: input.planId });
    if (!plan) throw new Error("evaluation plan not found");
    if (plan.source === "oma_builtin") throw new Error("fork a built-in plan before editing it");
    if (plan.current_revision !== input.expectedRevision) throw new Error("evaluation plan revision conflict; refresh the Plan Studio");
    const current = await this.getRevision({ tenantId: input.tenantId, planId: input.planId, revision: plan.current_revision });
    if (!current) throw new Error("evaluation plan revision not found");
    const revision = plan.current_revision + 1; const now = Date.now();
    const purpose = input.purpose ?? current.purpose; const coverage = JSON.stringify(input.coverage ?? current.coverage); const cases = JSON.stringify(input.cases ?? current.cases); const governance = JSON.stringify(input.governance ?? current.governance);
    const digest = `sha256:${await sha256(`${input.planId}:${revision}:${purpose}:${coverage}:${cases}:${governance}`)}`;
    await this.sql.batch([
      this.sql.prepare(`INSERT INTO evaluation_plan_revisions (plan_id, tenant_id, revision, digest, purpose, coverage_json, cases_json, governance_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(input.planId, input.tenantId, revision, digest, purpose, coverage, cases, governance, now),
      this.sql.prepare(`UPDATE evaluation_plans SET current_revision = ?, draft_revision = ?, updated_at = ? WHERE tenant_id = ? AND id = ? AND current_revision = ?`).bind(revision, revision, now, input.tenantId, input.planId, input.expectedRevision),
    ]);
    return { plan_id: input.planId, revision, digest, purpose, coverage: JSON.parse(coverage), cases: JSON.parse(cases), governance: JSON.parse(governance), created_at: new Date(now).toISOString() };
  }

  async publishRevision(input: { tenantId: string; planId: string; revision: number }): Promise<EvaluationPlanRow> {
    const plan = await this.get({ tenantId: input.tenantId, planId: input.planId });
    if (!plan) throw new Error("evaluation plan not found");
    if (plan.source === "oma_builtin") throw new Error("built-in evaluation plans are immutable; fork before publishing a change");
    if (plan.draft_revision !== input.revision) throw new Error("only the latest draft revision can be published");
    const revision = await this.getRevision({ tenantId: input.tenantId, planId: input.planId, revision: input.revision });
    if (!revision) throw new Error("evaluation plan revision not found");
    const validation = await this.validateRevision(input);
    if (!validation.valid) throw new Error(validation.issues.join(" "));
    const now = Date.now();
    await this.sql.prepare(`UPDATE evaluation_plans SET status = 'published', published_revision = ?, draft_revision = NULL, updated_at = ? WHERE tenant_id = ? AND id = ?`).bind(input.revision, now, input.tenantId, input.planId).run();
    const updated = await this.get({ tenantId: input.tenantId, planId: input.planId });
    if (!updated) throw new Error("evaluation plan not found after publish");
    return updated;
  }

  async validateRevision(input: { tenantId: string; planId: string; revision: number }): Promise<import("@open-managed-agents/http-routes").EvaluationPlanValidation> {
    const plan = await this.get({ tenantId: input.tenantId, planId: input.planId });
    if (!plan) throw new Error("evaluation plan not found");
    const revision = await this.getRevision(input);
    if (!revision) throw new Error("evaluation plan revision not found");
    const issues = validateRevision(revision);
    if (plan.published_revision && plan.published_revision !== input.revision) {
      const previous = await this.getRevision({ tenantId: input.tenantId, planId: input.planId, revision: plan.published_revision });
      const required = (previous?.coverage ?? []).filter((item) => typeof item === "object" && item !== null && (item as { level?: string }).level === "mandatory").map((item) => (item as { capability?: string }).capability).filter(Boolean);
      const next = new Set((revision.coverage ?? []).filter((item) => typeof item === "object" && item !== null).map((item) => (item as { capability?: string }).capability));
      for (const capability of required) if (!next.has(capability)) issues.push(`Mandatory coverage ${capability} cannot be removed from a published plan.`);
    }
    return { valid: issues.length === 0, issues };
  }

  async archive(input: { tenantId: string; planId: string }): Promise<EvaluationPlanRow> {
    const plan = await this.get({ tenantId: input.tenantId, planId: input.planId });
    if (!plan) throw new Error("evaluation plan not found");
    if (plan.source === "oma_builtin") throw new Error("built-in evaluation plans cannot be archived");
    const now = Date.now();
    await this.sql.prepare(`UPDATE evaluation_plans SET status = 'archived', updated_at = ? WHERE tenant_id = ? AND id = ?`).bind(now, input.tenantId, input.planId).run();
    return { ...plan, status: "archived", updated_at: new Date(now).toISOString() };
  }

  private async seedBuiltins(tenantId: string): Promise<void> {
    const now = Date.now();
    const statements = await Promise.all(BUILTIN_PLANS.map(async (seed) => {
      const revision = seed.revision ?? 1;
      const coverage = JSON.stringify(seed.coverage);
      const cases = JSON.stringify(seed.cases);
      const governance = JSON.stringify(seed.governance ?? {});
      const digest = `sha256:${await sha256(`${seed.id}:${revision}:${seed.purpose}:${coverage}:${cases}:${governance}`)}`;
      return [
        this.sql.prepare(
          `INSERT INTO evaluation_plans (id, tenant_id, name, description, source, status, scope, tags_json, current_revision, published_revision, draft_revision, based_on_plan_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'oma_builtin', 'published', ?, ?, ?, ?, NULL, NULL, ?, ?) ON CONFLICT(id, tenant_id) DO UPDATE SET name = excluded.name, description = excluded.description, scope = excluded.scope, tags_json = excluded.tags_json, current_revision = MAX(evaluation_plans.current_revision, excluded.current_revision), published_revision = MAX(COALESCE(evaluation_plans.published_revision, 0), excluded.published_revision), updated_at = excluded.updated_at WHERE evaluation_plans.name IS NOT excluded.name OR evaluation_plans.description IS NOT excluded.description OR evaluation_plans.scope IS NOT excluded.scope OR evaluation_plans.tags_json IS NOT excluded.tags_json OR evaluation_plans.current_revision < excluded.current_revision`,
        ).bind(seed.id, tenantId, seed.name, seed.description, seed.scope, JSON.stringify(seed.tags), revision, revision, now, now),
        this.sql.prepare(
          `INSERT INTO evaluation_plan_revisions (plan_id, tenant_id, revision, digest, purpose, coverage_json, cases_json, governance_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(plan_id, tenant_id, revision) DO NOTHING`,
        ).bind(seed.id, tenantId, revision, digest, seed.purpose, coverage, cases, governance, now),
      ];
    }));
    await this.sql.batch(statements.flat());
  }
}

export async function ensureEvaluationPlanSchema(sql: SqlClient): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS evaluation_plans (
      id TEXT NOT NULL, tenant_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT,
      source TEXT NOT NULL, status TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'deployment_diagnostic', tags_json TEXT NOT NULL DEFAULT '[]', current_revision INTEGER NOT NULL,
      published_revision INTEGER, draft_revision INTEGER,
      based_on_plan_id TEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
      PRIMARY KEY (id, tenant_id)
    );
    CREATE INDEX IF NOT EXISTS idx_evaluation_plans_tenant_status ON evaluation_plans (tenant_id, status, updated_at);
    CREATE TABLE IF NOT EXISTS evaluation_plan_revisions (
      plan_id TEXT NOT NULL, tenant_id TEXT NOT NULL, revision INTEGER NOT NULL,
      digest TEXT NOT NULL, purpose TEXT NOT NULL, coverage_json TEXT NOT NULL,
      cases_json TEXT NOT NULL, governance_json TEXT NOT NULL DEFAULT '{}', created_at BIGINT NOT NULL,
      PRIMARY KEY (plan_id, tenant_id, revision)
    );
  `);
  // Existing developer databases predate the two-pointer lifecycle. Both
  // migrations are deliberately idempotent across SQLite/Postgres variants.
  await ignoreDuplicateColumn(sql, `ALTER TABLE evaluation_plans ADD COLUMN published_revision INTEGER`);
  await ignoreDuplicateColumn(sql, `ALTER TABLE evaluation_plans ADD COLUMN draft_revision INTEGER`);
  await ignoreDuplicateColumn(sql, `ALTER TABLE evaluation_plans ADD COLUMN scope TEXT NOT NULL DEFAULT 'deployment_diagnostic'`);
  await ignoreDuplicateColumn(sql, `ALTER TABLE evaluation_plans ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`);
  await ignoreDuplicateColumn(sql, `ALTER TABLE evaluation_plan_revisions ADD COLUMN governance_json TEXT NOT NULL DEFAULT '{}'`);
  await sql.exec(`UPDATE evaluation_plans SET published_revision = current_revision WHERE published_revision IS NULL AND status = 'published'`);
  await sql.exec(`UPDATE evaluation_plans SET draft_revision = current_revision WHERE draft_revision IS NULL AND status = 'draft'`);
}

function toPlan(row: DbPlan): EvaluationPlanRow {
  return {
    id: row.id, name: row.name, ...(row.description ? { description: row.description } : {}),
    source: row.source as EvaluationPlanRow["source"], scope: (row.scope === "platform_conformance" ? "platform_conformance" : "deployment_diagnostic"), tags: parseTags(row.tags_json), status: row.status as EvaluationPlanRow["status"],
    current_revision: Number(row.current_revision), ...(row.published_revision ? { published_revision: Number(row.published_revision) } : {}), ...(row.draft_revision ? { draft_revision: Number(row.draft_revision) } : {}), ...(row.based_on_plan_id ? { based_on_plan_id: row.based_on_plan_id } : {}),
    created_at: new Date(Number(row.created_at)).toISOString(), updated_at: new Date(Number(row.updated_at)).toISOString(),
  };
}

function parseTags(value: string | null): string[] {
  try { const tags = JSON.parse(value || "[]"); return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string") : []; }
  catch { return []; }
}

function toRevision(row: DbRevision): EvaluationPlanRevisionRow {
  return { plan_id: row.plan_id, revision: Number(row.revision), digest: row.digest, purpose: row.purpose, coverage: JSON.parse(row.coverage_json), cases: JSON.parse(row.cases_json), governance: JSON.parse(row.governance_json || "{}"), created_at: new Date(Number(row.created_at)).toISOString() };
}

function validateRevision(revision: EvaluationPlanRevisionRow): string[] {
  const issues: string[] = [];
  if (!revision.purpose.trim()) issues.push("evaluation plan purpose is required before publish");
  if (revision.governance.scan_pack && !["none", "manual_security_review"].includes(revision.governance.scan_pack)) issues.push("unsupported Scan Pack");
  if (revision.governance.assurance_policy && !["diagnostic", "evidence_required"].includes(revision.governance.assurance_policy)) issues.push("unsupported Assurance Policy");
  const review = revision.governance.evaluation_review;
  if (review) {
    if (!["auto", "human", "hybrid"].includes(review.mode)) issues.push("unsupported Evaluation Review mode");
    const ids = new Set<string>();
    for (const item of review.checklist ?? []) {
      if (!item.id || !item.label || ids.has(item.id)) issues.push("Evaluation Review checklist items require unique id and label");
      ids.add(item.id);
    }
  }
  if (!Array.isArray(revision.cases) || revision.cases.length === 0) issues.push("evaluation plan needs at least one case before publish");
  const caseIds = new Set<string>();
  for (const raw of revision.cases) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as { id?: unknown; prompt?: unknown; messages?: unknown; assertions?: unknown; setup_files?: unknown; custom_tool_results?: unknown };
    if (!item.id || typeof item.id !== "string") issues.push("every plan case needs an id");
    else if (caseIds.has(item.id)) issues.push(`plan case ${item.id} is duplicated`);
    else caseIds.add(item.id);
    if (item.setup_files !== undefined) {
      if (!Array.isArray(item.setup_files)) {
        issues.push(`plan case ${String(item.id)} setup_files must be an array`);
      } else {
        for (const file of item.setup_files) {
          if (!file || typeof file !== "object" || typeof (file as { path?: unknown }).path !== "string" || !(file as { path: string }).path.trim() || typeof (file as { content?: unknown }).content !== "string") {
            issues.push(`plan case ${String(item.id)} has an invalid setup file`);
          }
        }
      }
    }
    if (item.custom_tool_results !== undefined) {
      if (!Array.isArray(item.custom_tool_results)) {
        issues.push(`plan case ${String(item.id)} custom_tool_results must be an array`);
      } else {
        for (const result of item.custom_tool_results) {
          if (!result || typeof result !== "object" || typeof (result as { tool_name?: unknown }).tool_name !== "string" || !(result as { tool_name: string }).tool_name.trim() || typeof (result as { content?: unknown }).content !== "string") {
            issues.push(`plan case ${String(item.id)} has an invalid custom tool result`);
          }
        }
      }
    }
    if (item.prompt !== undefined || item.messages !== undefined) {
      if (item.prompt !== undefined && (typeof item.prompt !== "string" || !item.prompt.trim())) issues.push(`custom case ${String(item.id)} needs a prompt`);
      if (item.messages !== undefined && (!Array.isArray(item.messages) || item.messages.length === 0 || item.messages.some((message) => typeof message !== "string" || !message.trim()))) issues.push(`custom case ${String(item.id)} needs one or more messages`);
      if (!Array.isArray(item.assertions) || item.assertions.length === 0) {
        issues.push(`custom case ${String(item.id)} needs a deterministic assertion`);
      } else {
        for (const assertion of item.assertions) {
          if (!assertion || typeof assertion !== "object") { issues.push(`custom case ${String(item.id)} has an invalid assertion`); continue; }
          const evidence = assertion as { type?: unknown; value?: unknown; name?: unknown; content?: unknown; id?: unknown; version?: unknown; present?: unknown; result?: unknown; server_name?: unknown; tool_name?: unknown };
          if (evidence.type === "answer_contains" && (typeof evidence.value !== "string" || !evidence.value.trim())) issues.push(`custom case ${String(item.id)} needs text for its final-answer assertion`);
          else if ((evidence.type === "tool_used" || evidence.type === "tool_not_used") && (typeof evidence.name !== "string" || !evidence.name.trim())) issues.push(`custom case ${String(item.id)} needs a tool name`);
          else if (evidence.type === "mcp_called" && (typeof evidence.server_name !== "string" || !evidence.server_name.trim() || typeof evidence.tool_name !== "string" || !evidence.tool_name.trim())) issues.push(`custom case ${String(item.id)} needs an MCP server and tool name`);
          else if (evidence.type === "tool_confirmation" && (typeof evidence.name !== "string" || !evidence.name.trim() || !["allow", "deny"].includes(String(evidence.result)))) issues.push(`custom case ${String(item.id)} needs a tool confirmation name and result`);
          else if (evidence.type === "custom_tool_result" && (typeof evidence.name !== "string" || !evidence.name.trim() || (evidence.content !== undefined && typeof evidence.content !== "string"))) issues.push(`custom case ${String(item.id)} needs a custom tool result name and optional text`);
          else if (evidence.type === "action_renderer" && (typeof evidence.name !== "string" || !evidence.name.trim() || (evidence.id !== undefined && typeof evidence.id !== "string") || (evidence.version !== undefined && typeof evidence.version !== "string") || (evidence.present !== undefined && typeof evidence.present !== "boolean"))) issues.push(`custom case ${String(item.id)} has an invalid action renderer assertion`);
          else if (!["answer_contains", "tool_used", "tool_not_used", "mcp_called", "todos_rehydrated", "tool_confirmation", "custom_tool_result", "action_renderer", "child_threads_idle"].includes(String(evidence.type))) issues.push(`custom case ${String(item.id)} uses an unsupported assertion type`);
        }
      }
    }
  }
  for (const raw of revision.coverage ?? []) {
    if (!raw || typeof raw !== "object") continue;
    const coverage = raw as { capability?: unknown; covered_by?: unknown };
    if (coverage.covered_by === undefined) continue;
    if (!Array.isArray(coverage.covered_by) || coverage.covered_by.length === 0) {
      issues.push(`coverage ${String(coverage.capability)} needs at least one case in covered_by`);
      continue;
    }
    for (const caseId of coverage.covered_by) {
      if (typeof caseId !== "string" || !caseIds.has(caseId)) issues.push(`coverage ${String(coverage.capability)} references unknown case ${String(caseId)}`);
    }
  }
  return issues;
}

async function ignoreDuplicateColumn(sql: SqlClient, statement: string): Promise<void> {
  try { await sql.exec(statement); } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    if (!message.includes("duplicate") && !message.includes("already exists")) throw error;
  }
}

async function sha256(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
