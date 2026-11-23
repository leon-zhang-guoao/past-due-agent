# 05: 对单次 Session 回复提交反馈

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

用户可以对具体一次可评价的 Agent 回复标记有帮助或没帮助，随时补充或更正原因。

## Acceptance criteria

- [x] 反馈可跳过，关联反馈人、Session、具体回复及原 Agent 版本。
- [x] 多人或多轮反馈相互独立，重复提交更新同一条，刷新后可见。
- [x] 等待审批、空闲状态或重连本身不产生可评价回复。无权访问对应回复的用户无法提交。

## Verification

从真实 Session 详情和 Node 接口验证身份隔离、多轮、重复提交和权限检查。 公共 API 变更按仓库要求核对 REST 与 SDK 一致性，并记录 Builder MCP 影响决定。

## Comments

- 由已评审的首期拆分生成。
- Impact analysis before implementation: Console Session detail and the Node REST/SDK Session resources gain caller-owned feedback. The API reads retained, completed conversation output and the existing pinned Session snapshot without changing Session creation, execution events, resume, scheduling, delegation or Agent publication. Background, evaluation, document extraction, integration and local-runtime producers keep their existing execution contracts; ordinary readable Sessions qualify through the same durable completion marker. Internal Sessions are excluded. Branch prefix copies represent inherited conversation and do not create new feedback targets. Existing Sessions without a concrete pinned Agent version cannot supply provenance and remain readable. Feedback follows Session deletion; workspace visibility changes are rechecked per request.
- Agreed test boundaries from the spec: mounted Node HTTP using SDK methods with SQL Session/event persistence and enforced Workspace permissions, plus the Console Session detail. The Builder MCP has no tool change. Feedback belongs to the running Session collaboration surface; ticket 06 consumes the read-authorized evidence through the Builder flow.
- Claimed by `codex/builder-evolution-ticket05`. A feedback target is the final, nonempty text reply in a completed primary-thread turn. Presentation-only output, approval pauses, errored or interrupted turns, and inherited branch events do not create targets. Legacy successful idle markers without a stop reason remain eligible when they close a reply with a pinned Agent version.
- REST and SDK mapping. `GET /v1/sessions/:id/response-feedback` maps to `sessions.listResponseFeedback(id)`. `PUT /v1/sessions/:id/response-feedback/:responseSeq` maps to `sessions.setResponseFeedback(id, seq, input)`. Shared wire types, SDK usage notes, the generated type update and a minor SDK changeset accompany the routes. Access follows current source Session read permissions; records are scoped to the authenticated user or API key. Rating updates preserve the previous reason when omitted. Empty strings and null clear it.
- Verification. The test-first full Node runtime check returned 404 before mounting the API. `sdk-node-runtime.test.ts` now exercises real completed replies across turns, a later Agent edit, repeat SDK updates, and reloading. `resource-access-boundary.test.ts` covers SQL-backed identity isolation, shared versus private/policy-denied access, cross-Workspace requests, ineligible sequences, validation, and Session deletion. `sdk-session-contract.test.ts` covers the neighboring Session contracts. The three Node files passed with 177 tests and one existing skipped test. The Console Session detail feedback, attachment and provisioning files passed 19 tests. Main Node and Console typechecks and the SDK generated-wire check, build and type tests passed. A deployed browser-to-server flow and PostgreSQL runtime were not exercised. No deployment or data migration was performed.

### Integrated verification

Integrated candidate `de4babc` includes implementation `2070c6e` and the ticket 02 integration.

- `pnpm --filter @open-managed-agents/main-node test test/sdk-node-runtime.test.ts test/resource-access-boundary.test.ts test/sdk-session-contract.test.ts` passed 177 tests with one existing skip. These cover SDK calls across the real Node HTTP route, persisted reads after an Agent version update, repeated and separate ratings, and access checks with real Workspace authorization and SQLite events.
- `pnpm --filter managed-agents-console test SessionDetail.response-feedback SessionDetail.attachments SessionDetail.provisioning` passed 19 tests. The Session Detail component covers regular and read-only Session views, optional reasons, and reload with a new query cache. The Node route covers ineligible approval, idle replay, and incomplete events.
- Main Node and Console typechecks passed. `pnpm --filter @openma/sdk test` passed wire type freshness, build, type tests, 46 HTTP contract tests with one existing skip, and 11 SDK tests. `git diff --check` passed.
- The wider Console suite reported six failures. A wider Node run reported failures and was stopped after the focused run completed. Those wider results were not compared against the pre-merge baseline. PostgreSQL and a combined browser-to-live-Node run were not exercised. No deployment or data migration was performed.
- Ticket 06 can retrieve the initiating principal's feedback using `NodeSessionResponseFeedbackStore.getForResponse({ tenantId, sessionId, responseSeq, actor })` after rechecking access to the source Session. The lookup returns feedback only while the corresponding reply remains in the event log.
