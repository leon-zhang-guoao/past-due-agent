# 07: 从执行证据提出改进并复测候选版本

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 06
Spec: ../spec.md

## What to build

维护者在 Builder 核对原始证据并预览 Improvement Proposal，复测固定的 Candidate Agent Deployment 后决定是否发布。

## Acceptance criteria

- [x] 提案引用原回复与证据，说明问题归因、证据缺口、配置变更和复测标准。原 Agent 版本与编辑基线不同时展示差异并选择目标。
- [x] 授权维护者可针对固定候选复测并核对结果。普通生产 Session 仍使用正式版本，候选的执行权限限于试跑或 Evaluation。
- [x] 维护者可拒绝提案或明确发布新版本。发布前后的活动版本、原 Session 快照和候选结果可核对。
- [x] 依赖或平台故障在结果中单独说明，缺失证据或不完整复测可见。

## Verification

从引用的 Session 证据追踪到候选测试、结果与现有发布边界。覆盖历史版本、权限变化及候选与正式运行的隔离。 公共 API 变更按仓库要求核对 REST 与 SDK 一致性，并记录 Builder MCP 影响决定。

## Comments

- 由已评审的首期拆分生成。

### Scope and impact

| Path | Implementation and compatibility |
| --- | --- |
| Console, Node REST and SDK | The maintainer who claimed a discussion reviews its original reply and selected evidence. Builder shows the original and current instructions, lists other changed configuration fields, and asks the maintainer to select the instruction starting point. A suggestion is editable before the Candidate is saved. |
| Agent versions and Session snapshots | The Candidate binds the current Agent version and changes only the system instructions. Ordinary Sessions resolve published versions. The original Session snapshot provides the historical comparison, with a visible gap for legacy Sessions that lack it. Publication uses the normal Agent service with its expected-version check and writes an audit reference to the proposal. |
| Retest and Evaluation | The authorized trial uses the configured Node model resolver for one text turn with the saved Candidate instructions and prompt. Dependencies, platform failures, unfinished turns, and runtime-dependent criteria have separate outcomes. The maintainer reviews the reply against saved criteria before a second, explicit publication action. Criteria requiring production runtime capabilities cannot qualify through this trial. Evaluation flows retain their existing contracts. |
| Evidence access and retention | The Candidate references and hashes the authorized evidence rather than copying the production transcript, trace, or Artifacts. Reads and actions resolve live Agent edit permission, discussion ownership, and source access. A selection that changes invalidates access to its derived proposal and retest outputs. |
| Package publication/testing, platform Agents, document extraction, scheduled/background work, integrations, delegation and local runtimes | These paths keep their existing contracts and do not consume Candidates. The proposal does not create an Agent Directory entry, attach Credentials, schedule a turn, or start an ordinary Session. Local/custom Harnesses, explicit model card binding, and appended instructions are outside the text trial boundary. |

### REST and SDK

Paths below are relative to `/v1/oma/ask_oma/builder/evidence/discussions/:id/improvement`.

| REST | `oma.askOmaBuilder.evidence` |
| --- | --- |
| GET base | `retrieveImprovement(id)` compares original and active versions and returns the authorized proposal and recent retests. |
| POST `/suggest` | `suggestImprovement(id, target)` produces a draft from selected evidence and a concrete instruction starting point. |
| POST base | `createImprovement(id, draft)` saves the proposed instructions and criteria to an immutable Candidate. |
| POST `/:proposalId/retests` | `retestImprovement(id, proposalId)` records a bounded trial and returns its observed outcome. |
| POST `/:proposalId/decision` | `decideImprovement(id, proposalId, decision)` rejects or explicitly publishes against a completed retest and the original active-version check. |

Builder MCP decision is **no tool change**. Evidence access and promotion are
the work of the acting maintainer who has claimed that production evidence
discussion. The configured Builder MCP service API key remains the principal for
existing Package operations. Its authorizations do not substitute for the
evidence or review decision of the human maintainer.

### Verification

- Candidate worktree `codex/builder-evolution-ticket-07` on integration
  base `ec7b68f`. Node HTTP tests `ask-oma-builder-runtime.test.ts` and
  `sdk-node-runtime.test.ts` passed using the public SDK and SQLite, with a
  loopback model fixture. The focused regression covered cited reply evidence
  and a historical/current version difference, an unauthorized member,
  Candidate immutability and isolation, dependency failure, incomplete
  tool-dependent retest, rejection, explicit publication, a stale base
  after another edit, historical/new Session version selection, and source
  permission and Artifact changes.
- The three Console `BuilderEvidence.test.tsx` tests, Console and main-node
  typechecks, SDK build and declaration tests, and generated SDK wire freshness
  passed.
- Chromium smoke passed with the built Console served by the real isolated
  Node API and an authenticated Workspace actor. The maintainer claimed the
  discussion, inspected the old reply and version comparison, selected the
  original instructions, reviewed the Builder suggestion, saved and retested
  the Candidate, explicitly confirmed publication, and reloaded to verify the
  persisted reply and published revision.
- Verification uses a one-turn fixture model. Postgres, external models, and
  human acceptance remain unrun. Production deployment and data migration
  were outside the local ticket.

### Integrated verification

- The integration branch fast-forwarded to `0887003`, the same revision as the
  isolated Chromium smoke above. The application, SDK, and configuration trees
  are identical to the Chromium-tested revision.
- The integrated Node HTTP run passed all 172 tests in
  `ask-oma-builder-runtime.test.ts`, `sdk-node-runtime.test.ts`,
  `resource-access-boundary.test.ts`, `session-artifact-worker-contract.test.ts`,
  and `ask-oma-diagnostic-session-service.test.ts`. The loopback Node server used
  SQLite and the local model fixture, with production route validation exercised
  through SDK calls.
- The integrated Console passed 62 tests in `BuilderEvidence.test.tsx`,
  `SessionDetail.response-feedback.test.tsx`, `SessionDetail.attachments.test.tsx`,
  and `AgentFormDialog.business-mode.test.tsx`. Node and Console typechecks and
  SDK wire freshness, build, declarations, contract tests (47 passed, one
  existing skip), and public surface tests (11 passed) also passed.
- The full Console run had five failures across Model Cards, static credential
  headers, the new Agent version indicator, and Paperless selection. The same
  failing cases reproduced in a source snapshot of pre-ticket `ec7b68f`.

- Integrated review reopened this ticket to include authorized Artifact excerpts in suggestions and stabilize the real Node verification fixture.

- Closed after review fixes supplied authorized Artifact excerpts or explicit gap notices and the final full Node run passed the stabilized Builder fixture. See [final integrated verification](../evidence.md#final-integration).
