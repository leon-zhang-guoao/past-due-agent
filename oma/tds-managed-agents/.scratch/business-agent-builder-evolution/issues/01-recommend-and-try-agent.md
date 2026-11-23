# 01: 从 Builder 推荐并试用已有 Agent

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

用户描述任务并查看符合需求、当前有权使用的 Workspace Agent，从候选进入现有 Session 创建流程。

## Acceptance criteria

- [x] 只推荐当前有权使用的候选，展示匹配理由、任务缺口、已知前置条件及待确认的条件。
- [x] 点击试用进入普通 Session 创建，预选推荐的 Agent，允许核对版本和运行资源。
- [x] 没有匹配时可继续从空白构建。候选归档或权限变更后，重新检查并提示不可用。

## Verification

从 Builder 到真实 Node Session 创建入口验证候选过滤、无匹配及启动时的授权复核。 公共 API 变更按仓库要求核对 REST 与 SDK 一致性，并记录 Builder MCP 影响决定。

## Comments

- 由已评审的首期拆分生成。

- Claimed on `codex/builder-evolution-ticket-01`. The agreed behavior seams are the existing Builder conversation HTTP endpoints, the Console Builder and New Session screens, and ordinary Node Session creation.

### Implementation impact

  | Path | Impact |
  | --- | --- |
  | Console and Node API | Use the active, authorized Workspace Agent catalog for Builder recommendations. Carry the suggested version into the existing Session form. Recheck availability at launch. |
  | Platform-owned Agents and document extraction | Builder's private conversation prompt and output projection change. Synthetic Agent binding, environment selection, document analysis and retention keep their existing contracts. Historical responses default to an empty Agent recommendation list. |
  | Session configuration | The recommendation is advisory. Ordinary creation still uses the chosen version, Environment, Vaults and resource validation. Existing Session snapshots stay valid. |
  | Package publication and testing | The Builder panel shares this surface. Recommendation and trial leave the draft and Package publication contracts independent. |
  | Schedules, background work, integrations, evaluations and delegation | Internal creation and saved bindings use existing services. No shared SessionService or runtime change is needed. |
  | Local runtimes | Normal Session creation continues to resolve runtime bindings. Recommendations identify the configured local runtime as a prerequisite. |
  | REST, SDK and Builder MCP | Add typed SDK support for Builder conversation start, retrieval and turn. Builder MCP has no interactive Console Builder conversation tool. Starting ordinary Sessions remains an Operator task, so no Builder MCP tool change. |

### Verification evidence

Candidate `48e334a` was verified with the integration baseline `de4babc` at combined revision `922c281`.

- The real Node regression first failed because Builder omitted Agent recommendations. The passing test in `apps/main-node/test/ask-oma-builder-runtime.test.ts` uses real signed-in and API-key principals, on-premise HTTP routes, SQLite, and an external model fixture. It covers shared versus private, cross-Workspace, archived and invented candidates, the restricted metadata sent to the model, owned conversation retrieval, a refreshed turn with zero results, permission withdrawal, and archive. A later published version leaves the recommended version usable until the Agent becomes unavailable.
- Browser smoke used the production Console bundle, headless Chromium and the same real Node fixture. Builder showed the recommendation, then flagged it as unavailable after archival and left an editable draft. A second eligible recommendation opened the normal Session dialog after a newer version was published. The form showed the selected v1, current v2, and Quick Start Environment. The ordinary POST returned HTTP 201 for v1 and opened the resulting Session detail.
- The two Console suites `AgentFormDialog.business-mode.test.tsx` and `SessionsList.create-title.test.tsx` passed 55 tests. The current-and-historical version selector case passed separately. The full selector suite has an existing failure in the Session detail version badge test, which expects a link where the unchanged component renders a status badge.
- Six focused Node suites passed 200 tests and skipped one. They covered Builder runtime, private diagnostic Session behavior, connection and document inputs, resource access, and SDK Session contracts. The early full baseline run exposed unrelated failures outside these boundaries. The broader suite was not rerun on this candidate.
- Main Node and Console typechecks passed. The Console build passed. `pnpm --filter @openma/sdk test` passed generated-type freshness, build, type tests, 46 Node contract tests and 11 SDK unit tests, with one contract test skipped. The SDK's `askOmaBuilder` methods map to the existing start, get and turn routes. Its `sessions.create` sends the optional active-Agent flag. The real Node test verifies unknown recommendations are rejected, access returns 403, archive returns 409 for opt-in trials, invalid flag types return 400, successful requests replay, failed archived attempts may retry, and omitted/false behavior remains compatible.
- Workspace metadata supplies the recommendation shortlist. The catalog considers up to 80 authorized active entries per turn, ranked by task wording when necessary. The external model fixture verifies the contract and filtering. Runtime connectivity and model matching quality in production were outside the test.
- Local release evidence only. Production deployment, data migration and separate human acceptance did not occur.

### Integration verification

- `codex/business-agent-builder-evolution` advanced from `23b5702` to `f101421`. `git diff --check 23b5702 f101421` passed. The `apps/`, `packages/`, and `scripts/` tree IDs match browser-tested revision `922c281`. Only ticket Markdown differs between those revisions.
- The integrated Node run passed 200 tests and skipped one across `ask-oma-builder-runtime`, `ask-oma-diagnostic-session-service`, `ask-oma-builder-connections`, `ask-oma-builder-documents`, `resource-access-boundary`, and `sdk-session-contract`. The run used temporary loopback HTTP fixtures. The sandboxed invocation could not bind them. An early invocation with an extra argument separator selected the broader suite and was stopped.
- The integrated Console run passed all 55 tests in `AgentFormDialog.business-mode.test.tsx` and `SessionsList.create-title.test.tsx`. The Main Node and Console typechecks both passed.
