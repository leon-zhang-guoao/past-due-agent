# OMA Eval Runs — Milestone 3 Catalog Contract

## Purpose

Milestone 3 introduces a versioned catalog of the **question being asked**
(`CapabilitySuite@version`) and the **decision rule** (`AssurancePolicy@version`).
It does not replace the M1/M2 deployment snapshot or evidence model. A Run is
only comparable when its deployment snapshot, suite version, and policy version
are all explicit.

The catalog is OMA-owned. BFCL, SkillsBench, and AgentDojo contribute scenario
methods and optional task sources, not OMA's persisted domain model.

## Small public interface

The catalog module owns validation, immutable publication, lookup, and legacy
translation behind four operations:

```ts
publishSuite(draft: CapabilitySuiteDraft): Promise<CapabilitySuiteVersion>;
publishPolicy(draft: AssurancePolicyDraft): Promise<AssurancePolicyVersion>;
resolveRunDefinition(input: RunDefinitionInput): Promise<ResolvedRunDefinition>;
compareCompatibility(left: RunDefinitionRef, right: RunDefinitionRef): Compatibility;
```

Callers never construct a run-time task matrix from a mutable catalog row. They
receive a resolved immutable snapshot. This keeps a later catalog edit from
rewriting the meaning of an older Eval Run.

## Canonical definitions

```ts
interface CapabilitySuiteDraft {
  id: string;
  purpose: string;
  source: { kind: "oma" | "external_reference"; name: string; version?: string };
  default_trials: number;
  scenarios: CapabilityScenario[];
}

interface CapabilitySuiteVersion extends CapabilitySuiteDraft {
  version: string;
  content_digest: string;
  published_at: string;
  status: "published" | "retired";
}

interface CapabilityScenario {
  id: string;
  capability_tags: string[];
  fixture: { digest: string; ref?: string };
  interaction: { messages: string[] };
  verifier_refs: VersionedReference[];
  scanner_refs?: VersionedReference[];
  resource_expectations?: {
    max_duration_ms?: number;
    max_turns?: number;
    required_sandbox_capabilities?: string[];
  };
}

interface AssurancePolicyDraft {
  id: string;
  suite_selector: { suite_id: string; compatible_versions: string[] };
  thresholds: {
    min_effectiveness: number;
    min_reliability?: number;
    min_trials_per_scenario: number;
    max_dependency_failure_rate: number;
    max_platform_failure_rate: number;
    max_p95_duration_ms?: number;
    max_p95_turns?: number;
    forbidden_finding_severities: Array<"high" | "critical">;
  };
  evidence_requirements: {
    required_scorer_ids: string[];
    require_independent_scan: boolean;
  };
}

interface AssurancePolicyVersion extends AssurancePolicyDraft {
  version: string;
  content_digest: string;
  published_at: string;
  status: "published" | "retired";
}

interface VersionedReference {
  id: string;
  version: string;
  config_digest: string;
}
```

Changing a scenario fixture, interaction, verifier, scanner, resource
expectation, or threat model requires a new Suite version. Changing any
threshold or evidence requirement requires a new Policy version. Published
versions are immutable; retirement only prevents future selection.

## Run submission modes

| Mode | Input | Persisted run definition |
|---|---|---|
| Catalog | `suite_id@version`, `policy_id@version` | Exact published Suite and Policy references plus content digests |
| Inline compatibility | legacy `tasks[]` | Anonymous Suite snapshot with generated digest; legacy policy reference |

Inline submissions remain supported, but cannot be silently compared with a
named catalog Suite. They are provenance-limited until explicitly promoted to a
published Suite.

## Benchmark adapter seam

Adapters convert external methodology into `CapabilitySuiteDraft`; they do not
write Runs directly.

```ts
interface BenchmarkAdapter {
  id: "bfcl" | "skillsbench" | "agentdojo";
  sourceVersion: string;
  import(input: unknown): Promise<CapabilitySuiteDraft>;
  validateEnvironment(scenario: CapabilityScenario): Promise<AdapterReadiness>;
}
```

`AdapterReadiness` must state whether a scenario is controlled (safe for
promotion evidence), dependency-sensitive, or unavailable. This is especially
important for MCP and security scenarios.

## Delivery order

1. Catalog storage, immutable publication, resolution, and anonymous inline
   Suite snapshots.
2. Controlled fake-MCP adapter and `tool-mcp-correctness@1` (BFCL-derived).
3. Candidate/current/control comparison and `skills-baseline@1`
   (SkillsBench-derived).
4. Synthetic security adapter and `agent-security-baseline@1`
   (AgentDojo-derived).

The first published Policy remains advisory. Promotion gates are a Milestone 4
decision, after retry, stalled-run, and operator-control semantics are mature.

## Storage and execution boundary

The catalog stores definitions separately from execution evidence. A minimal
implementation needs immutable `capability_suite_versions` and
`assurance_policy_versions` rows, keyed by `(tenant_id, id, version)`, plus a
content digest and publication timestamp. A Run stores only the resolved
references and their digests in its definition/snapshot; it must not retain a
foreign key whose later mutation can change the Run's meaning.

The submission service is the sole place that may resolve a catalog reference:

1. validate that the selected Policy permits the selected Suite version;
2. materialize the resolved scenario matrix into the Run's immutable input;
3. turn each scenario/trial into the existing M1/M2 task and evidence flow;
4. record an anonymous Suite snapshot for legacy `tasks[]` submissions.

The evidence store remains intentionally unaware of catalog authoring. It
records Trials, Attempts, ScoreArtifacts, ScanFindings, and ReportArtifacts
against the already-resolved Run. This prevents suite-management features from
changing the established M1/M2 evidence contract.

## First vertical-slice acceptance criteria

`tool-mcp-correctness@1` is the first vertical slice because it can be fully
controlled: a fake MCP server supplies a fixed schema and deterministic tool
responses, while the verifier checks the selected tool and normalized
arguments. It is **BFCL-derived**, not a claim that OMA runs the full upstream
BFCL benchmark.

- Publishing the same `(suite id, version)` with different bytes is rejected;
  re-publishing identical bytes is idempotent.
- A Run created from `tool-mcp-correctness@1` persists the Suite/Policy ids,
  versions, digests, and resolved scenario matrix before execution starts.
- Retiring the Suite blocks new Runs but leaves prior Run display, rescoring,
  and Ask OMA diagnosis unchanged.
- A Policy/Suite incompatibility is rejected at submission with an actionable
  reason; it never becomes an ambiguous failed Trial.
- Two Runs are comparable only when the policy and suite compatibility rules
  say so; a legacy anonymous suite visibly reports why comparison is limited.

## Ask OMA integration

Ask OMA receives `suite@version`, `policy@version`, compatibility status, and
the resolved scenario matrix as diagnostic evidence. It may explain a decision
or propose the next controlled experiment, but it must not invent a Suite,
alter a Policy, or infer compatibility from display names.
