# 08: Count custom Skill adoption and extended tool calls

Category: bug
Status: ready-for-agent
Execution: in-progress
Blocked by: None
Spec: ../spec.md

## What to build

Make Explore resource usage reflect Session-level adoption of custom Skills and
observed calls to custom or extended tools, while excluding routine shell/file
tools. Label the Skill metric as a proxy because the event contract cannot
confirm that a model followed Skill instructions.

## Acceptance criteria

- [x] Custom Skills count once per Session in the selected time window; built-in
  Anthropic Skills and `builtin_*` bindings are excluded.
- [x] `agent.tool_use` events contribute to the tool usage report alongside
  `agent.custom_tool_use` events.
- [x] `bash`, `read`, `write`, `edit`, `glob`, and `grep` are excluded from the
  tool usage report; MCP reporting remains separate.
- [x] Explore labels Skill counts as Sessions with a custom Skill bound and
  states that this is a usage proxy rather than confirmed instruction use.

## Verification

Run the focused main-node `resource-usage.test.ts`, main-node typecheck,
Console Dashboard tests, and Console typecheck. Review SDK response typing and
Builder MCP impact. Integrated Node HTTP verification remains subject to the
existing ticket 03 evidence gap.

## Comments

- Impact: Explore Console and on-prem Analytics REST response semantics are
  affected. Agent/tool event producers, session creation, recovery, scheduled
  sessions, delegation, evaluation, package publication, document extraction,
  and local runtimes are unchanged; their already-persisted Session snapshots
  and tool events remain the aggregation source. Historical rows without
  snapshots remain eligible for Agent/Environment totals but cannot contribute
  Skill counts. Internal Agent snapshots remain excluded.
- REST/SDK: wire shape is unchanged; Skill record `measure` changes from
  `agent_bindings` to `session_usage_proxy`. SDK union updated. Builder MCP:
  **no tool change**, since Builder does not own Workspace-wide adoption
  reporting; its configuration/publication tasks are unaffected.
- Verification: `resource-usage.test.ts` (5 passed), Dashboard test (9 passed),
  main-node typecheck, Console typecheck, and full `@openma/sdk` test workflow
  (wire types, build, type tests, 49 contract tests plus package tests) passed.
  `git diff --check` passed. No production deployment or data migration was
  performed. Direct real Node HTTP route verification remains outstanding from
  ticket 03 and is not claimed here.
