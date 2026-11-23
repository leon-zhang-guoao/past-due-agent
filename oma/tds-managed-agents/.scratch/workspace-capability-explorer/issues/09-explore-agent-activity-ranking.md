# 09: Rank Explore Agents by recent activity

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

Help Workspace members find commonly used Agents in Explore. The default
All tasks view ranks Agents by Session count in the last 30 days. A selected
task category ranks by existing keyword match first, then recent activity.
Members can choose activity or name sorting explicitly.

## Acceptance criteria

- [x] The default All tasks ordering uses recent Session activity rather than
  Agent name.
- [x] Task filtered views rank by task match first, then Session activity.
- [x] Members can choose Name A–Z; task filtered views also offer Most active.
- [x] Agent cards show the last 30-day Session count.
- [x] The activity API returns only aggregate counts for Agents the caller may
  use and Sessions they may read, excludes platform-internal Agents, and
  exposes no Session content.
- [x] No star rating or composite activity/quality score is added.
- [x] Task categories remain a curated fixed set, with copy explaining that
  matching uses Agent descriptions and configured resources.

## Verification

Verify the member-scoped Analytics route through Node HTTP and the public SDK,
the Explore sort and card states, existing Analytics behavior, SDK type/build
and generated-wire checks, and Console/Main Node typechecks. Builder MCP
assessment: no tool change; workspace discovery is not a Builder configuration
or publication workflow.

## Comments

- Implementer: Codex on `codex/explore-ticket-04`.
- Impact matrix: Console Explore affects all user roles that can use Agents.
  New on-prem Analytics route reads Session associations and returns aggregate
  Agent IDs/counts only. `NodeResourceAccess.permittedIds(..., "use", "agent")`
  and `permittedIds(..., "read", "session")` scope results to Agents the member
  can use and Sessions they can read; private Agent or Session activity is
  omitted for other members. Internal Agent snapshots remain excluded.
  Scheduled, delegated, evaluation, and local-runtime Sessions count when
  persisted, readable, and tied to an accessible Agent; this is activity, not
  quality.
  Document extraction and Ask OMA internal Sessions remain excluded. Agent
  configuration/version snapshots remain unchanged; old rows fall back to the
  snapshot Agent ID if their `agent_id` is absent. Package publication and
  Cloudflare paths are unaffected.
- REST/SDK: adds `GET /v1/oma/analytics/agent_usage` and typed
  `oma.analytics.agentUsage()`, authenticated for Workspace users; result is
  scoped to Agents the user may use and Sessions they may read. No Builder MCP
  tool change.
- Helpful feedback remains a separate future signal. The first refactor uses
  no stars and does not imply that session volume measures quality.
- Verification passed: Main Node `resource-usage.test.ts` (6 tests, including
  SDK over real Node HTTP and member access scoping), Main Node typecheck,
  Console Dashboard test (11 tests, including task-match priority and the
  filtered activity-sort option), Console typecheck, full SDK test workflow
  (generated-wire check, build, type tests, 49 contract tests and package
  tests), and `git diff --check`. No deployment or data migration occurred.
- Independent review: no documented Standards violations and no concrete
  Spec mismatch. The initial Spec review identified missing coverage for task
  match priority and filtered activity sorting; both are now covered by the
  11-test Dashboard suite. The Standards review's duplicated scope setup is
  intentional in tests to mirror the production authorization contract.
