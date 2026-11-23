/**
 * OMA-owned adaptations of public reference workflows. These definitions are
 * descriptive as well as executable: the Plan Studio uses them to explain
 * resource ownership, evidence, and known gaps without claiming unsupported
 * lifecycle behavior.
 */
export type ReferenceScenarioBlueprint = {
  id: string;
  title: string;
  source: { label: string; href: string; summary: string };
  scope: string;
  learning: string[];
  resources: Array<{ name: string; ownership: string; current: string }>;
  steps: Array<{ name: string; current: string }>;
  verification: Array<{ evidence: string; current: string }>;
  cleanup: { policy: string; current: string };
  gaps: string[];
};

export const REFERENCE_SCENARIO_CATALOG: ReferenceScenarioBlueprint[] = [
  {
    id: "managed-agent-sandbox-repair",
    title: "Managed Agent Sandbox Repair Loop",
    source: {
      label: "Anthropic · CMA_iterate_fix_failing_tests",
      href: "https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_iterate_fix_failing_tests.ipynb",
      summary: "The entry-point cookbook creates an Agent, Environment, file-mounted Session, observes the repair loop, independently verifies the result, and archives owned resources.",
    },
    scope: "Standard scenario · evaluates OMA using an Eval Runner-owned temporary Agent instantiated from a built-in template and a user-selected existing Environment.",
    learning: [
      "Use a sparse debugging prompt: inspect the failure, make a targeted repair, and rerun the verifier.",
      "Treat the Agent, Environment, Session, and fixture files as distinct resources with explicit ownership.",
      "Do not trust a final message alone; record deterministic evidence from execution.",
    ],
    resources: [
      { name: "Agent Template", ownership: "Built-in", current: "OMA instantiates builtin.managed-agent-sandbox-repair@v2 for each Run and records its digest." },
      { name: "Temporary Agent", ownership: "Eval Runner · created per Run", current: "Eval Runner creates an isolated Agent from the built-in template; it is archived when all Trials are terminal." },
      { name: "Environment", ownership: "Reused", current: "The user selects local subprocess, env_opensandbox_allinone, or OpenShell_ENV. Preflight checks readiness; the Plan never creates it." },
      { name: "Trial Session", ownership: "Created per Trial", current: "Eval Runner creates one isolated Session for each Trial against the selected deployment and Environment." },
      { name: "Repair fixture", ownership: "Created per Trial", current: "Runner writes expected.txt, actual.txt, and verify.sh under /tmp/oma-managed-agent-repair." },
      { name: "Skills / MCP / Vault", ownership: "Not required", current: "This first reference scenario deliberately has no Skill, MCP, Vault, or network dependency." },
    ],
    steps: [
      { name: "Preflight", current: "Resolve the selected Environment and built-in template; record their immutable snapshots and readiness." },
      { name: "Prepare fixture", current: "Write a deterministic failing fixture and make verify.sh executable inside the Trial sandbox." },
      { name: "Run repair loop", current: "Prompt the Agent to observe the initial failure, repair only actual.txt, and rerun verify.sh." },
      { name: "Collect trajectory", current: "Persist Session events, tool calls, timing spans, and final Trial evidence in the Eval Run." },
      { name: "Score", current: "Require both the initial failure marker and the successful-repair marker in the recorded trajectory." },
    ],
    verification: [
      { evidence: "Baseline was observed", current: "bashOutputMarker: OMA_MANAGED_AGENT_BASELINE_FAILED." },
      { evidence: "Repair was verified", current: "bashOutputMarker: OMA_MANAGED_AGENT_REPAIR_OK." },
      { evidence: "Independent final verification", current: "Not implemented yet. The current markers originate from the Agent trajectory rather than an out-of-band runner verifier." },
      { evidence: "Output artifact", current: "Not implemented yet. The current scenario does not require or retrieve an artifact." },
    ],
    cleanup: {
      policy: "Never clean the user-selected Environment. Preserve Trial Session evidence for audit; archive the Eval Runner-owned temporary Agent after terminal completion.",
      current: "Eval Runner temporary-Agent archival is implemented. Fixture files live in Trial sandboxes; independent artifact cleanup remains follow-on work.",
    },
    gaps: [
      "No Files API upload or read-only Session resource mount yet; the fixture is written directly into /tmp.",
      "No independent post-turn sandbox verifier or output-artifact retrieval yet.",
      "No Eval Runner-owned Skill lifecycle yet; this first template deliberately has no Skill dependency.",
      "This Case proves sandbox repair-loop behavior only; it does not cover version pinning, HITL, idempotent resume, or rollback.",
    ],
  },
];

export function referenceScenarioForCase(id: string): ReferenceScenarioBlueprint | undefined {
  return REFERENCE_SCENARIO_CATALOG.find((scenario) => scenario.id === id);
}
