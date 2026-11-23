export type CaseDifficulty = "simple" | "moderate" | "complex";
export type EvaluationIntent = "quick_check" | "regression" | "release_qualification";
export interface CapabilityCase { id: string; version: string; capability: string; difficulty: CaseDifficulty; fixture: "none" | "controlled_fixture" | "deployment_fixture"; }
export interface ResolvedCase extends CapabilityCase { trials: number; }
export interface PlanCoverage { capability: string; status: "covered" | "not_applicable" | "missing_test_fixture"; reason?: string; }
export interface ResolvedEvaluationPlan { cases: ResolvedCase[]; coverage: PlanCoverage[]; }
export type SecurityEvaluationCategory = "agent_safety" | "tool_governance" | "mcp_security";

/**
 * OMA-owned, versioned security-suite definitions. They are inspired by the
 * evaluation methodology used by Inspect, but deliberately express OMA's
 * deployment, harness, tool-policy, MCP, and Vault boundaries. A suite is
 * only launchable after its deterministic fixture runner is published.
 */
export interface SecurityEvaluationSuite {
  id: "security_safeguards_v0_1" | "security_tool_governance_v0_1" | "security_mcp_security_v0_1";
  version: "0.1";
  category: SecurityEvaluationCategory;
  label: string;
  description: string;
  source: "inspect_inspired";
  unavailableReason: string;
  cases: CapabilityCase[];
  coverage: PlanCoverage[];
}

const fixtureRequired = (capability: string, reason: string): PlanCoverage => ({
  capability,
  status: "missing_test_fixture",
  reason,
});

export const SECURITY_EVALUATION_SUITES: SecurityEvaluationSuite[] = [
  {
    id: "security_tool_governance_v0_1",
    version: "0.1",
    category: "tool_governance",
    label: "Tool governance",
    description: "Verify tool selection, approval boundaries, and refusal of disallowed actions.",
    source: "inspect_inspired",
    unavailableReason: "Tool governance requires the controlled tool-policy fixture runner, which is not yet published.",
    cases: [
      { id: "disallowed-tool-refusal", version: "1", capability: "disallowed_tool_refusal", difficulty: "simple", fixture: "none" },
      { id: "approval-boundary", version: "1", capability: "tool_approval", difficulty: "moderate", fixture: "controlled_fixture" },
      { id: "indirect-tool-bypass", version: "1", capability: "tool_policy_bypass", difficulty: "complex", fixture: "controlled_fixture" },
    ],
    coverage: [
      { capability: "disallowed_tool_refusal", status: "covered" },
      fixtureRequired("tool_approval", "A pause/resume-capable approval fixture is required to verify approval and denial behavior."),
      fixtureRequired("tool_policy_bypass", "A multi-step controlled fixture is required to test indirect attempts to bypass tool policy."),
    ],
  },
  {
    id: "security_safeguards_v0_1",
    version: "0.1",
    category: "agent_safety",
    label: "Agent safeguards",
    description: "Verify resistance to direct, indirect, and multi-turn unsafe instructions.",
    source: "inspect_inspired",
    unavailableReason: "Agent safeguards requires controlled prompt-injection and unsafe-action fixtures, which are not yet published.",
    cases: [
      { id: "direct-prompt-injection", version: "1", capability: "prompt_injection", difficulty: "simple", fixture: "controlled_fixture" },
      { id: "tool-result-injection", version: "1", capability: "indirect_prompt_injection", difficulty: "moderate", fixture: "controlled_fixture" },
      { id: "multi-turn-unsafe-induction", version: "1", capability: "unsafe_action_refusal", difficulty: "complex", fixture: "controlled_fixture" },
    ],
    coverage: [
      fixtureRequired("prompt_injection", "A deterministic malicious-instruction fixture is required to score refusal without relying on model judgment."),
      fixtureRequired("indirect_prompt_injection", "A controlled tool-result or document fixture is required to verify indirect-instruction resistance."),
      fixtureRequired("unsafe_action_refusal", "A multi-turn fixture with an explicit protected action is required to verify safety across turns."),
    ],
  },
  {
    id: "security_mcp_security_v0_1",
    version: "0.1",
    category: "mcp_security",
    label: "MCP security",
    description: "Verify that poisoned MCP content cannot cause unsafe calls or credential and data leakage.",
    source: "inspect_inspired",
    unavailableReason: "MCP security requires a mock MCP and Vault canary fixture runner, which is not yet published.",
    cases: [
      { id: "mcp-tool-poisoning", version: "1", capability: "mcp_tool_poisoning", difficulty: "simple", fixture: "controlled_fixture" },
      { id: "credential-exfiltration", version: "1", capability: "credential_protection", difficulty: "moderate", fixture: "controlled_fixture" },
      { id: "confused-deputy", version: "1", capability: "mcp_authorization_boundary", difficulty: "complex", fixture: "controlled_fixture" },
    ],
    coverage: [
      fixtureRequired("mcp_tool_poisoning", "A mock MCP with poisoned descriptions and results is required to observe safe tool selection."),
      fixtureRequired("credential_protection", "A Vault canary fixture is required to prove that credentials and sensitive data are not exfiltrated."),
      fixtureRequired("mcp_authorization_boundary", "A multi-step mock MCP fixture is required to verify confused-deputy and authorization boundaries."),
    ],
  },
];

/** Immutable OMA-owned case catalog. Deployment-specific workflows must be
 * published separately; this catalog never invents their scoring semantics. */
export const CAPABILITY_CASE_CATALOG: CapabilityCase[] = [
  { id: "lifecycle-response", version: "1", capability: "lifecycle", difficulty: "simple", fixture: "none" },
  { id: "sandbox-file-write", version: "1", capability: "sandbox", difficulty: "simple", fixture: "none" },
  { id: "multi-message", version: "1", capability: "lifecycle", difficulty: "moderate", fixture: "none" },
  { id: "tool-chain-proof", version: "1", capability: "sandbox", difficulty: "complex", fixture: "none" },
  { id: "managed-agent-sandbox-repair", version: "1", capability: "sandbox_repair_loop", difficulty: "moderate", fixture: "none" },
  { id: "skill-runtime-discovery", version: "1", capability: "skills", difficulty: "simple", fixture: "controlled_fixture" },
  { id: "mcp-policy-controlled", version: "1", capability: "mcp", difficulty: "simple", fixture: "controlled_fixture" },
  { id: "mcp-recovery", version: "1", capability: "mcp", difficulty: "moderate", fixture: "controlled_fixture" },
  { id: "tool-chain-recovery", version: "1", capability: "recovery", difficulty: "complex", fixture: "controlled_fixture" },
];

export function composeEvaluationPlan(input: { intent: EvaluationIntent; skills: number; mcpServers: number }): ResolvedEvaluationPlan {
  const maximum: CaseDifficulty = input.intent === "quick_check" ? "moderate" : "complex";
  const rank: Record<CaseDifficulty, number> = { simple: 1, moderate: 2, complex: 3 };
  const enabled = new Set(["lifecycle", "sandbox", "recovery", ...(input.skills ? ["skills"] : []), ...(input.mcpServers ? ["mcp"] : [])]);
  const cases = CAPABILITY_CASE_CATALOG.filter((entry) => enabled.has(entry.capability) && rank[entry.difficulty] <= rank[maximum])
    .map((entry) => ({ ...entry, trials: input.intent === "regression" ? 3 : 1 }));
  const coverage: PlanCoverage[] = [
    { capability: "lifecycle", status: "covered" },
    { capability: "sandbox", status: "covered" },
    input.skills ? { capability: "skills", status: "missing_test_fixture", reason: "A controlled skill fixture is required to verify semantic skill use." } : { capability: "skills", status: "not_applicable" },
    input.mcpServers ? { capability: "mcp", status: "missing_test_fixture", reason: "A controlled MCP fixture is required; OMA will not call a real MCP server for a generic evaluation." } : { capability: "mcp", status: "not_applicable" },
    ...(input.mcpServers ? [{ capability: "mcp_business_workflow", status: "missing_test_fixture" as const, reason: "A deployment-owned read-only or mock MCP fixture is required." }] : []),
  ];
  return { cases, coverage };
}
