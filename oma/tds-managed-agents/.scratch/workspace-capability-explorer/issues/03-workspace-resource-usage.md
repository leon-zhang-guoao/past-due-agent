# 03: 展示 Workspace 资源实际使用情况

Category: enhancement
Status: ready-for-agent
Execution: in-progress
Blocked by: 01
Spec: ../spec.md

## What to build

管理员在 Explore 了解 Agents、Skills、MCP systems、Custom Tools 和 Environments 在 Session 中的实际采用情况，并能区分使用事件与静态绑定。

## Acceptance criteria

- [x] 管理员可切换最近 7 天、30 天、90 天及全部时间的汇总视图。
- [x] Agent 使用量按关联 Session 统计，显示时间窗和样本量。
- [x] MCP 和 Custom Tool 仅在有运行事件时报告实际使用。
- [x] Skills 若只有 Agent 绑定证据则标为绑定数；只有运行时事件支持时才标为实际使用。
- [x] 连接器目录可发现、Agent 绑定、授权/可达状态和 Session 调用状态可区分。
- [x] 使用量不显示为质量或成功率评分。
- [x] 权限遵循当前 Workspace 角色和资源访问边界。

## Verification

覆盖时间窗边界、无数据、绑定与运行事件差异和 Workspace 隔离。使用真实 on-premise 服务与 Node HTTP 边界验证聚合结果。REST 变化需纳入 TypeScript SDK 一致性和 Builder MCP 影响评估。

## Comments
基于 `.scratch/workspace-capability-explorer/spec.md`。

### Implementation and impact findings (2026-11-20)

- `session_events` records `agent.mcp_tool_use` with `mcp_server_name` and tool
  name, and `agent.custom_tool_use` with tool name. These events are usable as
  observed invocation evidence, including calls that later return errors.
- The on-premise event contract has no distinct Skill runtime-use event.
  Skills are therefore reported only as bindings from each active Agent's
  current `config.skills`, explicitly labeled “current Agent bindings”.
- Session adoption uses retained `sessions` rows by tenant and `created_at`;
  archived-but-retained Sessions remain evidence. Sessions whose immutable
  Agent snapshot explicitly has `metadata.internal: true` are excluded, as are
  internal Agents in the static Skill binding count. This avoids counting
  platform-owned Ask OMA work as Workspace adoption. Sessions with no snapshot
  remain eligible because no internal marker can be established.
- Impact matrix: Console Explore and the on-premise Analytics REST route are
  affected. Platform-owned Ask OMA and document-builder Sessions are filtered
  by their internal Agent snapshots. Scheduled Sessions, integration-created
  Sessions, and ordinary Agent Sessions remain included as actual resource
  activity; evaluation and delegation events do not create a separate metric.
  The separate evaluation-run stores, package publication metadata, and
  Cloudflare runtime are unchanged. Local runtimes are included when their
  Agent/Environment associations and events are persisted in the shared Node
  session tables.
- Connector directory discovery and Agent binding are presented separately.
  The Console states authorization and reachability are “not checked” because
  no Workspace-wide aggregate source for those states was found; observed
  Session calls are shown only from actual MCP invocation events.
- REST/SDK contract: added `GET /v1/oma/analytics/resource_usage?window=...`
  and typed `oma.analytics.resourceUsage(window)`. The response includes the
  selected window, time bounds, Session sample size, and named per-resource
  counts. The endpoint requires a user or API-key principal with Workspace
  admin/owner role, as resolved by `NodeResourceAccess.context`; tenant SQL
  predicates scope the result. Invalid windows return 400; missing membership
  or insufficient role returns 403.
- Builder MCP decision: **no tool change**. Workspace-wide adoption reporting
  does not support Builder's Agent configuration, validation, publication, or
  maintenance responsibilities; the feature is available through the Console
  and public REST/SDK surface.
- Verification evidence: `apps/main-node/test/resource-usage.test.ts` exercises
  the authenticated Hono route over real SQLite tables, the production
  `NodeResourceAccess.context` role lookup, tenant isolation, inclusive lower
  and exclusive upper bounds, empty periods, internal-session exclusion, and
  a public SDK call through the mounted `/v1/oma/analytics` Hono route. A
  network-level Node HTTP SDK test was attempted but hung before completion;
  the required real Node HTTP boundary check remains outstanding.
- Focused checks passed: main-node `typecheck` and resource-usage test;
  Console `typecheck` and Dashboard test (5 tests); full SDK `test` including
  build, type tests, contract tests, wire-type freshness and Node SDK tests.
  Broader Console `test` reported 8 failures among 271 tests, in unrelated
  credential payload, Agent Builder tab, Agent version-selection, and
  Paperless document-picker tests (263 passed). The full main-node suite was
  stopped after unrelated model-card route timeouts and a slow artifact-worker
  contract failure; the focused usage route test and typecheck passed. No
  deployment or data migration was performed. Keep execution open until the
  Node HTTP route verification succeeds.
