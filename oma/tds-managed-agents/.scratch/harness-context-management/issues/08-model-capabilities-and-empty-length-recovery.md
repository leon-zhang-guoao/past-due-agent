# 08: Shared model capability budgets and Default empty-length recovery

Category: bug
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

Use one model capability registry for Default, Strands and DeepAgents Node
harnesses. Recover once from a GPT-6 empty `finish_reason=length` result by
retrying with the model's maximum output, without replaying tools or exceeding
an explicit Agent deployment limit.

## Acceptance criteria

- [x] GPT-6 published context/input/output ceilings resolve consistently in all three harnesses.
- [x] Default's first output allowance is 32,000 tokens; one empty `length` response can retry at 128,000.
- [x] Explicit Agent `context_output_tokens` and `context_window_tokens` remain hard limits.
- [x] The recovery does not replay completed tools and surfaces a bounded failure if it cannot recover.
- [x] Unknown aliases without explicit budgets keep existing Strands/DeepAgents behavior.
- [x] A capability reference table documents the values and Agent overrides.

## Verification

- `apps/main-node`: Default, DeepAgents and Strands context integration tests.
- `apps/main-node`: TypeScript check.
- `git diff --check`.

## Comments

Impact review:

| Path | Impact |
|---|---|
| Console/API | No request/response or UI contract changes. Existing Agent metadata remains the override surface. |
| Platform-owned Agents | Affected when they run on Node with one of the three harnesses; Agent metadata may constrain gateway-specific limits. |
| Document extraction | Inherits shared Node harness behavior. Document APIs, extraction formats and storage are unchanged. |
| Package publication/testing | No public package or published SDK behavior changes. Main-node package tests cover the affected execution path. |
| Scheduled/background work | Inherits shared Node harness behavior through the same harness factory. |
| Integrations | Inherits the Node model budget; MCP tool contracts and transport are unchanged. |
| Evaluations | Inherits Node harness behavior; outcome schemas and scoring are unchanged. |
| Delegation | Child Node sessions use the same resolver; no call-agent contract or event format changes. |
| Local runtimes | Node uses the same harness factory. Cloudflare and ACP/external runtimes are out of scope. |
| Historical Sessions / resume | No persisted fields or event format changes. Recovery occurs only within an active turn; existing Session snapshots remain readable. |
| REST, SDK, Builder MCP | No contract changes, so no REST/SDK work or Builder MCP tool changes are needed. |

Unknown aliases without durable tool-result projection or explicit Agent budgets
are not newly capped by Strands or DeepAgents. Default's Node request guard and
compaction use the shared registry and its conservative unknown-model fallback.

The Azure GPT-6 official ceilings are context 1,050,000; input 922,000; output
128,000. Agent metadata can lower these for a gateway deployment. The default
32,000 output allowance is an OMA choice; only Default uses the one-time
empty-length recovery path.

Baseline reproduction: the supplied deployed Default trajectories ended with
`finish_reason=length`, no visible answer text or tool calls, and a 4,096 output
token cap; the session was marked non-retryable. The supplied DeepAgents trace
reported an input guard failure at 31,865 > 28,672. Candidate regressions below
exercise the recovered empty-length response and shared GPT-6 limits.
