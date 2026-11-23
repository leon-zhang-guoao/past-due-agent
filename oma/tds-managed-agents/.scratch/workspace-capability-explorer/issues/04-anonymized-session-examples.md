# 04: 从真实使用中提供脱敏任务参考

Category: enhancement
Status: ready-for-agent
Execution: in-progress
Blocked by: 01
Spec: ../spec.md

## What to build

Workspace 成员可以从真实 Session 使用记录了解 Agent、Skills、MCP/Custom Tools 和 Environment 如何组合完成不同类型任务，并可在权限允许时查看来源 Session。

## Acceptance criteria

- [x] Explore 按可观测 Session 证据展示任务类型、资源组合、Environment 类别、产出类型和可用结果信号。
- [x] 任务摘要由 Session 证据生成或整理，不要求管理员逐条审核和发布。
- [x] 摘要不暴露用户身份、提示词原文、文件内容、敏感工具输入或凭证。
- [x] 用户可按现有权限打开来源 Session；访问权限变化后来源链接遵从当前授权。
- [x] 案例不将工具调用或 Session 完成推断为任务成功，不展示缺乏证据的成功率。

## Verification

以含用户身份、提示词、文件名、工具输入和凭证样式值的 Session fixture 验证摘要输出，再经 Console 与 on-premise Node API 验证成员可见范围和来源 Session 授权。

## Comments
基于 `.scratch/workspace-capability-explorer/spec.md`。

### Implementation evidence (2026-11-20)

- Explore now requests `GET /v1/oma/analytics/session_examples` for members and
  administrators. The endpoint derives up to 300 recent, non-synthetic Session
  examples per request, groups the 12 most common patterns, and exposes task
  category, Agent/Skill/MCP/Custom Tool counts, Environment category, observed
  response/presentation type, and idle/evaluation-presence signals. Categories
  are inferred from tool labels and are deliberately coarse; resource names and
  identifiers are not returned. Console shows the six most common patterns.
- Privacy fixture includes identity, prompt text, message text, filenames,
  resource labels/IDs, a token-shaped value, tool input, presentation content,
  and evaluation feedback. Output assertions confirm these values are absent.
  Internal Agents, restricted package-test Agents, and Sessions with
  `metadata.eval` are excluded from examples. Missing snapshots/events produce
  generic classifications and no invented outcome signal.
- Source links are recomputed for each request through
  `NodeResourceAccess.sessionEvidenceScope`; `detail` allows a link and `text`
  or no access omits it. The fixture changes access from shared-text to private
  owner-detail between calls, and only the latter response includes the link.
- Impact matrix: Console Explore and the on-premise Analytics REST endpoint are
  affected. Platform-owned Ask OMA/document Sessions and package-test Sessions
  are excluded using existing internal/restricted metadata; evaluation Sessions
  are excluded using their Session `metadata.eval` marker. Ordinary scheduled,
  integration-created, and local-runtime Sessions remain eligible when stored
  in the shared Node Session tables. Delegated Sessions are counted as separate
  Sessions when present. Package publication behavior, separate Evaluation Run
  stores, Cloudflare runtime, and data migrations are unchanged.
- REST/SDK mapping: added the typed SDK
  `oma.analytics.sessionExamples(window)` method and exported response DTOs;
  `apps/main-node/test/resource-usage.test.ts` calls it against the mounted
  analytics route. Added SDK README guidance and a patch changeset.
- Builder MCP decision: **no tool change**. Workspace example discovery does
  not configure, validate, publish, or maintain Agents; Console and public
  REST/SDK are the intended surfaces. Operator MCP remains the Session
  collaboration surface.
- Focused evidence: `apps/main-node/test/resource-usage.test.ts` (5 passed),
  `apps/main-node` typecheck, `apps/console` typecheck and Dashboard test
  (8 passed), and full SDK checks (wire-types, build, public type tests,
  contracts, and Node tests) passed. Console coverage uses the Dashboard API
  mock; the API boundary test uses the production `NodeResourceAccess` and real
  SQLite tables through the mounted Hono route, not a live main-node listener.
  Live HTTP/browser verification remains for integrated verification. No
  deployment or data migration was performed.
- Execution remains `in-progress` pending the integration branch's review and
  reconciliation of its listed dependency on ticket 01.
