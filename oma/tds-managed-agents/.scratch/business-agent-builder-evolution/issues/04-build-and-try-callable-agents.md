# 04: 构建并试跑单层多 Agent

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01
Spec: ../spec.md

## What to build

用户确认一个主 Agent 和若干已有 Callable Agents 的编排草稿，发布并用一次受控任务查看委派与交付汇总。

## Acceptance criteria

- [x] 预览各角色、触发条件、传递的输入、预期结果、失败处理及固定版本。
- [x] 支持新建及编辑原有主 Agent。保存、发布与运行均保留所选的具体版本。
- [x] 服务端拒绝缺失、无权、不兼容及导致自调用、循环或超出单层范围的组合，并指出原因。
- [x] 试跑可观察实际子 Session、固定版本和汇总结果，子 Agent 失败时按草稿约定呈现。

## Verification

走真实 Builder 保存、发布和 Node 委派入口验证现有 Agent 版本引用，覆盖新建和编辑。 公共 API 变更按仓库要求核对 REST 与 SDK 一致性，并记录 Builder MCP 影响决定。

## Comments

- 由已评审的首期拆分生成。


### Change impact before implementation

| Path | Contract and verification |
| --- | --- |
| Console, Package REST and SDK | Builder previews explicit handoffs, saves/reviews a Package and publishes a version-checked Agent. Existing Package-local references stay compatible. Exercise draft, revision, validation, publication and pinned trial through existing routes and typed SDK. |
| Builder MCP | Update existing draft and validation schemas for concrete workspace references. Existing service API-key identity governs use. |
| Agent versions and Sessions | Publish concrete bindings in the coordinator snapshot. Reuse historical version lookup and Node child threads. Archived or deleted Agents cannot start new pinned delegation. Older unpinned bindings keep their existing lookup. |
| Restricted Package testing | Restricted workflow strips delegation from the test snapshot. The explicit composition trial uses a normal Session with the published coordinator version and a user-reviewed sample task. |
| Platform Agents, document extraction, schedules, background work, integrations and evaluations | Neither Agent nor Session inputs gain a required field. Existing flows that execute formal configured delegation through the Node runtime resolve a concrete version when supplied. |
| Local runtimes and Cloudflare | Composition excludes local or unsupported harness bindings. The on-premise formal delegation runtime is in scope. |

### Implementation and verification

The Business Agent Builder previews all five handoff fields and saves a concrete
version for each callable Agent. New and edited coordinators use immutable Agent
Package revisions. Publication checks the edit baseline and validates the
selected dependencies again. The sample-task trial starts a normal Session
locked to the published coordinator version. The Console shows the actual
delegated child thread and executed version, and the coordinator's response
reports the outcome. The trial prompt instructs the Agents to avoid external
changes. Workspace permissions and tool policies apply to execution.

| REST | TypeScript SDK |
| --- | --- |
| POST /v1/ask_oma/builder/conversations and POST /v1/ask_oma/builder/conversations/:id/turns | Existing Builder conversation methods return an optional recommendation `handoff`. |
| POST /v1/agent-packages and PUT /v1/agent-packages/:id | `agentPackages.create` and `agentPackages.update` accept `agents[].callable_agent_versions`; Package reads return the same pinned handoffs. |
| POST /v1/agent-packages/:id/validate and POST /v1/agent-packages/:id/publish | `agentPackages.validate` returns actionable issues. `agentPackages.publish` revalidates, returns 422 for invalid bindings or 409 for a stale edit, and returns the concrete published Agent version on success. |
| GET /v1/agents/:id/mcp-requirements and Session create, events and threads | Existing SDK methods preflight the concrete dependent versions and use the published coordinator version to create and inspect the trial. Existing REST Agent configuration already represents versioned callable references. |

Builder MCP decision is **update existing tools**. The draft and revision schemas
accept concrete Workspace handoffs. The validation and publication tools keep the
same operations and use the configured service API key. Package-local references
and legacy unversioned delegation keep their existing behavior. Restricted
Package tests still omit delegation.

- At candidate revision `64ac273`, 39 Node tests passed across
  `sdk-node-runtime.test.ts`, `sdk-package-evals-contract.test.ts`,
  `ask-oma-builder-runtime.test.ts`, `node-thread-executor.test.ts`,
  `sdk-discovery-contract.test.ts`, and `agent-packages-route.test.ts`. Real Node HTTP and the public SDK covered
  a created coordinator and a separately published update, incompatible or
  unavailable historical versions, cross-Workspace denial, self-reference,
  cycles, nested delegation, and repeated publication. A deterministic model
  backed two real Node delegations, asserting the child's historical snapshot
  and thread, transcript and coordinator outcome on success and failure.
  Historical MCP dependency preflight and legacy runtime delegation passed.
- The three Console suites covering the Business Agent dialog, Session creation
  and response feedback passed 60 tests. The 8 Builder MCP tests passed,
  including Streamable HTTP schema discovery and draft validation. The
  authenticated Node runtime test also exercised the Builder MCP API adapter
  using the configured service API-key principal. Node and Console typechecks,
  SDK generated-type freshness, SDK build and SDK declaration checks passed.
- An isolated Chromium smoke passed against the real Vite Console and a fresh
  SQLite Node server with Workspace login. From the Builder, it selected the
  reviewer's historical v1 after v2 existed, finalized and published a new
  coordinator, ran a user-entered sample, and opened the reviewer v1 thread.
  It reopened the coordinator in Builder, verified all five handoff fields and
  the pinned version, published v2, and confirmed that a reviewer failure yielded
  the configured unreviewed outcome. Both trials locked the coordinator version;
  the child thread's v1 label remained visible after reload.
- Postgres, live external model behavior, and human acceptance remain unrun.
  No production deployment or data migration was performed.

### Integration verification

- Integration fast-forwarded to `6af8a3a`, the exact candidate tree containing
  the Chromium evidence above. The focused checks on that tree passed 39 Node,
  60 Console, and 8 Builder MCP tests. The Node and Builder MCP HTTP tests used
  local listeners. All three application typechecks and the SDK build,
  declaration checks, and generated-type freshness check passed.
- The full Console suite passed 255 tests and failed six. All six failures also
  reproduced on the pre-merge revision `6570b97` using the same dependencies.
  They cover Model Card notifications, static credential headers, Session
  branch navigation, the version notice, and two Paperless document searches.

- Integrated review reopened this ticket for legacy callable version compatibility, effective Harness validation, version-aware MCP preflight and safe editing of existing rosters.

- Closed after review fixes preserved legacy resolution and existing rosters, checked the effective coordinator Harness, and enumerated MCP requirements for distinct versions. See [final integrated verification](../evidence.md#final-integration).
