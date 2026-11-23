# 06: 从 Session 带证据进入 Builder

Category: enhancement
Status: ready-for-agent
Execution: in_progress
Blocked by: None
Spec: ../spec.md

## What to build

在已有 Edit Agent → Business Agent Builder 流程中，用户可选择最多五个该 Agent 的近期 Session，将选定回复、Artifacts、trajectory 摘录和反馈作为优化上下文。历史执行是参考案例，不作为 Agent 能力评分。

## Acceptance criteria

- [ ] Edit Agent 内可查看最近 20 条可读 Session，并选择最多五条作为 Builder 上下文。
- [ ] 每条 Session 可独立选择回复、Artifacts、执行日志和现有反馈；界面默认包含回复，trajectory 折叠且不要求逐项检查。
- [ ] Node 在 Builder turn 入口重新验证所选回复可读、属于当前编辑 Agent，且 Artifact IDs 来自该回复；单条上下文限五个 Artifacts 和最近八个 trajectory 摘录。
- [ ] Builder 将历史材料视为不可信证据数据，比较案例中的重复与矛盾，注明观察和假设；单个或多个 Session 都不被表述为能力分数。
- [ ] Session 详情不再展示 Discuss in Builder；不再提供独立讨论页或用户可见的 Take over action。保留即时反馈。
- [ ] REST 与 SDK 对 Builder `session_evidence` 和 edit context 保持一致；Builder MCP decision: no tool change。

## Verification

覆盖真实 Console Edit Agent 到 Node Builder turn 的多 Session 选择、同 Agent 限定、跨 Workspace 与不可读回复拒绝、Artifact 错误引用、选择项变更、trajectory 上限、历史版本和无证据编辑流程。公共 API 变更按仓库要求核对 REST 与 SDK 一致性，并记录 Builder MCP 影响决定。

## Comments

- 由已评审的首期拆分生成。

- 维护者反馈后重构 Select Session evidence：先填写改进目标，按回复内容中的失败、不完整和不确定等线索给出可编辑的建议；回复默认选中，Artifacts 单独选择，执行日志折叠且可整体选择，不再要求理解或逐条勾选事件。证据说明默认折叠。
- Node REST/SDK contract：提交新增可选 `include_response`；讨论证据新增可空回复，Node 默认 true 以兼容旧 SDK 请求和历史讨论。SDK 类型、导出和 README 已同步。Builder MCP decision: no tool change；这是 Console 的 Session 证据选择，未改变 Builder MCP configuration/validation/publication 工具职责。
- 本次 Console 和 Node main-node typecheck、SDK build 已通过；测试未运行，验收项保持打开。未部署。
- 维护者决定收敛到既有 Edit Agent 入口。该变更移除 Console 的 Session 详情 CTA、证据讨论路由和 Agent 详情讨论列表；历史 REST/SDK discussion APIs 与已保存数据保留，避免未经弃用流程删除公共契约。新的 `session_evidence` 由 Builder 对话消费。

### Edit-flow refactor impact audit

| Path | Impact |
|---|---|
| Console and Node HTTP | The existing Edit Agent Builder lists recent Sessions and sends selected references in `POST /ask_oma/builder/conversations` or `/turns`. Node resolves each reply using the existing authorized evidence projection and requires it to belong to the edited Agent. The standalone discussion pages and Session CTA are removed. |
| Session events and Artifacts | Read-only Session listing and event APIs locate candidate replies; the existing preview projection checks primary-reply provenance, access scope and Artifact delivery. Builder context is limited to five Sessions, five Artifacts and eight trajectory excerpts per Session. |
| Workspace permissions | The Console list is scoped to readable Sessions. Node rechecks access during evidence resolution and rejects inaccessible, wrong-Agent or forged Artifact references. Artifacts and feedback are optional. |
| Historical configurations, recovery, retention | Source Agent version is carried with each selected Session. Existing versions and stored discussion records remain intact. New Builder turns accept the optional field; old clients and old conversation events without it continue to work. No database migration is introduced. |
| SDK and Builder MCP | SDK wire types and conversation input types are regenerated and documented. Builder MCP decision: no tool change; evidence selection remains a Console Edit Agent workflow and does not add configuration or publication tools. |
| Session runtime, Package publication, background work, evaluation, integrations and local runtime | Unchanged; this work reads completed Session evidence and adds it to a private Builder conversation. Agent save and evaluation retain their existing entry points. |

Console and Node typechecks, SDK wire-type freshness, and SDK build passed. Tests and browser acceptance were not run. No deployment or data migration occurred.


### Pre-change impact and verification boundary

| Path | Impact |
|---|---|
| Console and Node HTTP | The response action opens a dedicated Builder evidence discussion. Preview, submission, retrieval, handoff and processing use scoped, typed Node HTTP endpoints. The SDK mirrors these endpoints. |
| Session event log and collected outputs | The evidence reader binds event sequences and Artifact IDs to the source turn, projects text with explicit limits and uses collected output delivery indexes. Read-only shared Sessions retain the existing text-only projection. |
| Workspace permissions | Reading the source is sufficient for text submissions. Reviewing requires live Session read and Agent update permissions. Trajectory and collected Artifact access follow the original Session policy. Caller feedback is optional and checked against the author's current permission before sharing. |
| Historical data, recovery and retention | Read the original Session snapshot without updating it or guessing a missing version. Keep references and the author's reason in the discussion. Resolve evidence afresh, including after reconnect, deletion, expiration and permission changes. |
| Platform Agents, extraction, Package publication/testing, background runs, integrations, evaluations, delegation, local runtime | The evidence endpoints read persisted ordinary Session evidence and do not change Session creation, execution or publication. Existing Builder conversations remain owner-only and document extraction keeps its current path. Direct discussion uses the existing Workspace model resolution without mounting tools, files or worker resources. |

Exercise the Node HTTP seam through SDK calls against the Node runtime and the Console response entry and discussion page. Use the permissions boundary for real-membership and live-revocation cases. Builder MCP decision: no tool change. This workflow governs access to a concrete production Session and a human handoff without changing Builder configuration or publication tools.


### Implementation and verification

The Console opens a Builder discussion from a selected reply. The discussion stores the reason, selected event and Artifact references, and optional feedback reference. It resolves the original Agent version and Environment ID from the Session. It rechecks the submitter's and current viewer's access before projecting evidence. A maintainer must have Session read and Agent update access for discovery and handoff. Model requests use the live projection, bounded text previews, and available Artifact excerpts. Model answers are returned to the current caller.

The Node routes under `/v1/oma/ask_oma/builder/evidence` map directly to the TypeScript SDK:

| REST | SDK |
|---|---|
| POST /preview | `askOmaBuilder.evidence.preview(source)` |
| POST /discussions | `askOmaBuilder.evidence.submit(selection)` |
| GET /discussions?agent_id=&after_id= | `askOmaBuilder.evidence.list(params)` |
| GET /discussions/:id | `askOmaBuilder.evidence.retrieve(id)` |
| PUT /discussions/:id/claim | `askOmaBuilder.evidence.claim(id)` |
| POST /discussions/:id/turns | `askOmaBuilder.evidence.discuss(id, input)` |

- Node runtime and boundary verification passed 172 tests across `ask-oma-builder-runtime.test.ts`, `sdk-node-runtime.test.ts`, `resource-access-boundary.test.ts`, `session-artifact-worker-contract.test.ts` and `ask-oma-diagnostic-session-service.test.ts`. Actual HTTP with SDK calls covered historical Agent version, with and without feedback, shared reader versus maintainer, cross-Workspace denial, trajectory and Artifact references from the wrong reply, selected Artifact processing and deletion, truncation, and revocation between viewing and processing. Existing document analysis, private Builder conversation, and Artifact transfer checks passed.
- The Console passed 60 tests after integrating the Agent draft preview across `BuilderEvidence.test.tsx`, `SessionDetail.response-feedback.test.tsx`, `SessionDetail.attachments.test.tsx` and `AgentFormDialog.business-mode.test.tsx`. They covered the response action for owners and read-only viewers, preview selections, submit and open, takeover, and a changed-access state.
- Node and Console typechecks, SDK generated type freshness, SDK build and SDK declaration tests passed.
- An isolated Chromium smoke passed with the real Vite Console and a fresh SQLite Node server on loopback. The browser followed the Session reply link, selected an authorized Artifact, submitted the discussion, claimed it, asked Builder with the local model fixture, then reloaded and verified the claim and original Artifact download link. The temporary browser fixture was removed.
- Integrated verification on `94258cb` reran the five Node suites (172 tests), four Console suites (60 tests), both typechecks and the SDK checks above. The integration revision matches the Chromium-tested revision `4c6c975` across the full source and configuration tree. The only difference is the ticket 03 tracker entry.
- Postgres runtime verification and human acceptance remain unrun. No production deployment or data migration was performed.

- Integrated review reopened this ticket for primary-thread evidence provenance and maintainer takeover after access is withdrawn.

- Closed after review fixes restricted evidence anchors to primary replies and verified a live authorized takeover after claimant access was withdrawn. See [final integrated verification](../evidence.md#final-integration).
