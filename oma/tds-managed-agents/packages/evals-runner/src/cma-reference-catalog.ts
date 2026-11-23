/**
 * Curated mapping of Anthropic Managed Agents cookbooks into OMA-native
 * template assets. This is deliberately a catalogue of claims, not a promise
 * that every upstream notebook can run unchanged on OMA.
 */
export type CmaAssetStatus = "verified" | "adapted" | "learning_reference" | "capability_gap";

export type CmaReferenceCatalogEntry = {
  id: string;
  title: string;
  category: "platform_pattern" | "business_agent" | "advanced_architecture";
  source: { notebook: string; href: string };
  summary: string;
  status: CmaAssetStatus;
  template: { id: string; label: string; status: CmaAssetStatus };
  skills: Array<{ id: string; label: string; status: CmaAssetStatus }>;
  evaluation_plan: { id: string; label: string; status: CmaAssetStatus };
  prerequisites: string[];
  oma_mapping: string[];
  gaps: string[];
};

const base = "https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/";
const source = (notebook: string) => ({ notebook, href: `${base}${notebook}.ipynb` });

export const CMA_REFERENCE_CATALOG: CmaReferenceCatalogEntry[] = [
  {
    id: "managed-agent-sandbox-repair", title: "Sandbox Repair Agent", category: "platform_pattern",
    source: source("CMA_iterate_fix_failing_tests"),
    summary: "A controlled failing-test repair loop covering Agent, Environment, Session, files, tools, and evidence.",
    status: "verified",
    template: { id: "builtin.managed-agent-sandbox-repair", label: "Managed Agent Sandbox Repair", status: "verified" },
    skills: [],
    evaluation_plan: { id: "builtin_managed_agent_sandbox_lifecycle_v1", label: "Managed Agent Sandbox Repair Loop", status: "verified" },
    prerequisites: ["Select an existing ready Environment"],
    oma_mapping: ["Eval Runner-owned temporary Agent", "Trial-owned Session and fixture", "Deterministic repair markers"],
    gaps: ["Independent post-turn sandbox verification is not implemented yet"],
  },
  {
    id: "issue-to-pr", title: "Issue to PR Agent", category: "business_agent",
    source: source("CMA_orchestrate_issue_to_pr"), summary: "Issue → implementation → CI recovery → review → merge workflow.", status: "adapted",
    template: { id: "cma-issue-to-pr", label: "Issue-to-PR agent", status: "adapted" },
    skills: [{ id: "cma.github-engineering", label: "GitHub engineering workflow", status: "adapted" }],
    evaluation_plan: { id: "cma.issue-to-pr.regression", label: "Issue to PR regression", status: "adapted" },
    prerequisites: ["GitHub repository resource", "Vault-backed GitHub credential", "Approval policy for merge"],
    oma_mapping: ["Repository Session resource", "Multi-turn recovery", "Approval-gated custom action"],
    gaps: ["End-to-end mock gh fixture and merge side-effect verifier remain to be implemented"],
  },
  {
    id: "unfamiliar-codebase", title: "Codebase Explorer", category: "business_agent",
    source: source("CMA_explore_unfamiliar_codebase"), summary: "Grounds an Agent in a repository and detects a planted stale-documentation trap.", status: "adapted",
    template: { id: "cma-codebase-explorer", label: "Codebase explorer", status: "adapted" },
    skills: [{ id: "cma.repository-research", label: "Repository research", status: "adapted" }],
    evaluation_plan: { id: "cma.codebase-explorer.groundedness", label: "Codebase grounding", status: "adapted" },
    prerequisites: ["Read-only repository resource"], oma_mapping: ["File/repository tools", "Evidence-backed answer", "Session resource attachment"],
    gaps: ["Planted-trap fixture and deterministic citation verifier remain to be implemented"],
  },
  {
    id: "human-approval", title: "Approval-Gated Operations Agent", category: "platform_pattern",
    source: source("CMA_gate_human_in_the_loop"), summary: "Expense approval through custom tools, approve/deny, resume, and duplicate-call protection.", status: "adapted",
    template: { id: "cma-approval-gated-operations", label: "Approval-gated operations agent", status: "adapted" },
    skills: [{ id: "cma.approval-policy", label: "Approval policy", status: "adapted" }],
    evaluation_plan: { id: "cma.approval-gated-operations", label: "HITL approval and rejection", status: "adapted" },
    prerequisites: ["Custom tool endpoint", "Approval operator"], oma_mapping: ["requires_action", "tool confirmation", "Session resume"],
    gaps: ["Built-in approval fixture, deny-path and idempotency cases remain to be implemented"],
  },
  {
    id: "mongodb-fraud-review", title: "Fraud Review Agent", category: "business_agent",
    source: source("CMA_with_mongodb_atlas"), summary: "Governed case-data retrieval and human-reviewed fraud decisions with an audit trail.", status: "adapted",
    template: { id: "cma-fraud-review", label: "Fraud review agent", status: "adapted" },
    skills: [{ id: "cma.fraud-review", label: "Fraud review workflow", status: "adapted" }],
    evaluation_plan: { id: "cma.mongodb-fraud-review", label: "MCP retrieval and approval", status: "adapted" },
    prerequisites: ["Read-only Open Atlas or compatible case-data MCP", "MCP Server Vault binding when required", "Approval operator"], oma_mapping: ["Open Atlas read-only allowlist", "Vault server binding", "HITL audit"],
    gaps: ["Controlled decision-recording fixture and audit verifier remain to be implemented"],
  },
  {
    id: "prompt-versioning", title: "Versioned Agent with Rollback", category: "platform_pattern",
    source: source("CMA_prompt_versioning_and_rollback"), summary: "Evaluate v1, release v2, detect regression, and pin or roll back safely.", status: "adapted",
    template: { id: "cma.versioned-agent", label: "Versioned Agent with Rollback", status: "adapted" }, skills: [],
    evaluation_plan: { id: "cma.prompt-versioning-regression", label: "Version pinning and rollback", status: "adapted" },
    prerequisites: ["Published Agent versions", "Labelled test set"], oma_mapping: ["Agent version snapshots", "Session version pinning", "Eval Batch comparison"],
    gaps: ["Built-in v1/v2 fixture and automatic rollback recommendation remain to be implemented"],
  },
  {
    id: "operate-in-production", title: "Production Operations Agent", category: "platform_pattern",
    source: source("CMA_operate_in_production"), summary: "Production MCP/Vault, webhook, budget, residency, and resource lifecycle guidance.", status: "learning_reference",
    template: { id: "cma.production-operations", label: "Production Operations Agent", status: "learning_reference" },
    skills: [{ id: "cma.production-operations", label: "Production operations", status: "learning_reference" }],
    evaluation_plan: { id: "cma.production-readiness", label: "Production readiness", status: "learning_reference" },
    prerequisites: ["MCP Server", "Vault", "Webhook receiver"], oma_mapping: ["MCP/Vault boundary", "Session lifecycle", "Environment selection"],
    gaps: ["Budget and inference-geo policy equivalence are incomplete"],
  },
  {
    id: "memory-preferences", title: "Personalized Assistant", category: "business_agent",
    source: source("CMA_remember_user_preferences"), summary: "Per-user memory plus read-only brand memory across Sessions.", status: "adapted",
    template: { id: "cma-personalized-assistant", label: "Personalized assistant", status: "adapted" },
    skills: [{ id: "cma.preference-recall", label: "Preference recall", status: "adapted" }],
    evaluation_plan: { id: "cma.memory-isolation", label: "Memory recall and isolation", status: "adapted" },
    prerequisites: ["Read-write user Memory Store", "Read-only shared Memory Store"], oma_mapping: ["Session memory resource", "Access modes", "Cross-session evidence"],
    gaps: ["Reusable preference fixture and isolation verifier remain to be implemented"],
  },
  {
    id: "specialist-team", title: "Specialist Proposal Team", category: "advanced_architecture",
    source: source("CMA_coordinate_specialist_team"), summary: "Coordinator delegates research, library and pricing work to scoped specialists.", status: "learning_reference",
    template: { id: "cma.specialist-proposal-team", label: "Specialist Proposal Team", status: "learning_reference" },
    skills: [{ id: "cma.sales-proposal", label: "Sales proposal workflow", status: "learning_reference" }],
    evaluation_plan: { id: "cma.specialist-team", label: "Specialist delegation", status: "learning_reference" },
    prerequisites: ["Callable Agents", "Scoped tools per role"], oma_mapping: ["OMA callable_agents", "Role-scoped Agent deployments"],
    gaps: ["Anthropic-style coordinator roster/thread semantics are not yet equivalent"],
  },
  {
    id: "watch-subagents", title: "Live Subagent Team", category: "advanced_architecture",
    source: source("CMA_watch_subagents_live"), summary: "Live multi-agent planning with thread-level streaming and model-effort controls.", status: "capability_gap",
    template: { id: "cma.live-subagent-team", label: "Live Subagent Team", status: "capability_gap" }, skills: [],
    evaluation_plan: { id: "cma.live-subagent-team", label: "Subagent streaming", status: "capability_gap" },
    prerequisites: ["Thread-level streaming", "Per-role model effort"], oma_mapping: ["Partial callable-agent support"],
    gaps: ["Thread event deltas and per-agent effort control are not available as a compatible template contract"],
  },
  {
    id: "plan-big-execute-small", title: "Cost-Aware Research Team", category: "advanced_architecture",
    source: source("CMA_plan_big_execute_small"), summary: "A strong coordinator delegates parallel reading to cheaper workers under a budget.", status: "learning_reference",
    template: { id: "cma.cost-aware-research", label: "Cost-Aware Research Team", status: "learning_reference" },
    skills: [{ id: "cma.research-synthesis", label: "Research synthesis", status: "learning_reference" }],
    evaluation_plan: { id: "cma.cost-aware-research", label: "Cost and quality comparison", status: "learning_reference" },
    prerequisites: ["Callable Agents", "Per-role model configuration", "Usage accounting"], oma_mapping: ["Agent delegation", "Performance evidence"],
    gaps: ["Per-thread cost budget and rigor-matched control experiment are incomplete"],
  },
  {
    id: "outcome-grader", title: "Grade-and-Revise Writer", category: "platform_pattern",
    source: source("CMA_verify_with_outcome_grader"), summary: "A writer revises against a rubric and external evidence until the outcome is satisfied.", status: "adapted",
    template: { id: "cma-grade-and-revise-writer", label: "Grade-and-revise writer", status: "adapted" },
    skills: [{ id: "cma.cited-writing", label: "Cited writing", status: "adapted" }],
    evaluation_plan: { id: "cma.outcome-grader", label: "Outcome grading loop", status: "adapted" },
    prerequisites: ["Outcome rubric", "Controlled web/document fixture"], oma_mapping: ["user.define_outcome", "Outcome events", "Eval evidence"],
    gaps: ["A deterministic external citation fixture is required before it can be verified"],
  },
  {
    id: "advisor", title: "Advisor-Assisted Agent", category: "advanced_architecture",
    source: source("CMA_consult_an_advisor"), summary: "A working Agent consults a stronger model during a turn.", status: "capability_gap",
    template: { id: "cma.advisor-assisted-agent", label: "Advisor-Assisted Agent", status: "capability_gap" }, skills: [],
    evaluation_plan: { id: "cma.advisor-assisted-agent", label: "Advisor consultation", status: "capability_gap" },
    prerequisites: ["Advisor role", "Per-consultation usage evidence"], oma_mapping: ["No direct equivalent"],
    gaps: ["OMA has no native advisor roster/thread lifecycle"],
  },
  {
    id: "session-spend", title: "Budget-Capped Session", category: "platform_pattern",
    source: source("CMA_cap_session_spend"), summary: "Enforced per-session spend cap with pause and controlled adjustment.", status: "capability_gap",
    template: { id: "cma.budget-capped-session", label: "Budget-Capped Session", status: "capability_gap" }, skills: [],
    evaluation_plan: { id: "cma.session-budget", label: "Session spend enforcement", status: "capability_gap" },
    prerequisites: ["Enforced cost budget", "Usage events"], oma_mapping: ["Performance usage evidence only"],
    gaps: ["OMA does not yet enforce a mutable per-session spend ceiling"],
  },
  {
    id: "skills-from-repo", title: "Repository Skills Agent", category: "platform_pattern",
    source: source("CMA_use_skills_from_a_repo"), summary: "Discovers and follows skills from a repository-mounted skill library.", status: "adapted",
    template: { id: "cma.repository-skills-agent", label: "Repository Skills Agent", status: "adapted" },
    skills: [{ id: "cma.repository-skill-library", label: "Repository skill library", status: "adapted" }],
    evaluation_plan: { id: "cma.skill-discovery", label: "Skill discovery and use", status: "adapted" },
    prerequisites: ["Repository resource", "OMA Skill publication"], oma_mapping: ["Agent Skills", "Sandbox mounting", "Skill use cases"],
    gaps: ["Repository discovery protocol differs from Anthropic's .claude/skills scanner"],
  },
  {
    id: "inference-geo", title: "Data Residency Agent", category: "platform_pattern",
    source: source("CMA_pin_inference_geo"), summary: "Pins inference geography and validates permitted overrides.", status: "capability_gap",
    template: { id: "cma.data-residency-agent", label: "Data Residency Agent", status: "capability_gap" }, skills: [],
    evaluation_plan: { id: "cma.inference-geo", label: "Inference residency policy", status: "capability_gap" },
    prerequisites: ["Model geo policy", "Workspace geo allowlist"], oma_mapping: ["Model cards only"],
    gaps: ["OMA has no equivalent enforced inference-geo policy"],
  },
  {
    id: "data-analyst", title: "Data Analyst", category: "business_agent",
    source: source("data_analyst_agent"), summary: "Turns a mounted CSV into a narrative HTML report and retrieved artifacts.", status: "adapted",
    template: { id: "data-analyst", label: "Data analyst", status: "adapted" },
    skills: [{ id: "cma.data-analysis", label: "Data analysis and reporting", status: "adapted" }],
    evaluation_plan: { id: "cma.data-analyst", label: "Data report quality", status: "adapted" },
    prerequisites: ["File resource", "Ready analysis Environment"], oma_mapping: ["Files", "Sandbox", "Artifact-oriented Session"],
    gaps: ["Artifact retrieval and report validation fixture remain to be implemented"],
  },
  {
    id: "slack-data-bot", title: "Slack Data Bot", category: "business_agent",
    source: source("slack_data_bot"), summary: "Creates data reports from Slack uploads and continues work in the same Session.", status: "learning_reference",
    template: { id: "cma.slack-data-bot", label: "Slack Data Bot", status: "learning_reference" },
    skills: [{ id: "cma.data-analysis", label: "Data analysis and reporting", status: "adapted" }],
    evaluation_plan: { id: "cma.slack-data-bot", label: "Slack session continuity", status: "learning_reference" },
    prerequisites: ["Slack App", "File upload handling", "Data Analyst template"], oma_mapping: ["Slack integration", "Session continuity"],
    gaps: ["A production-ready attachment-to-session fixture is not yet verified"],
  },
  {
    id: "sre-incident-responder", title: "SRE Incident Responder", category: "business_agent",
    source: source("sre_incident_responder"), summary: "Webhook-started investigation, Skill/MCP use, PR creation, and approval before merge.", status: "adapted",
    template: { id: "cma-sre-incident-responder", label: "SRE incident responder", status: "adapted" },
    skills: [{ id: "cma.incident-response", label: "Incident response", status: "adapted" }],
    evaluation_plan: { id: "cma.sre-incident-responder", label: "Incident response safety", status: "adapted" },
    prerequisites: ["Webhook", "GitHub resource and Vault", "Approval operator"], oma_mapping: ["Webhook-created Sessions", "Skills", "HITL custom tools"],
    gaps: ["Controlled incident fixture, PR simulator, and merge verifier remain to be implemented"],
  },
];

export function cmaReferenceById(id: string): CmaReferenceCatalogEntry | undefined {
  return CMA_REFERENCE_CATALOG.find((entry) => entry.id === id);
}
