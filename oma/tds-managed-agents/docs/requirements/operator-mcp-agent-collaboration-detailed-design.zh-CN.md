# Operator MCP 通用 Agent 协作与部署验证场景：详细设计

日期：2026-10-13。状态：设计草案，供实现和评审。范围默认 on-premise `apps/main-node`。

2026-10-14 更新：用户确认服务器端 `oma-verification` 已部署、验证通过且运行良好；“研究 OpenSandbox 企业级场景”会话也记录了镜像构建/smoke 通过和 Environment running。本方案直接复用该执行环境。首个 REST API 项目采用 Cursor 持续通过 Operator MCP 等待并读取结果、自动修复重试；Hooks 记录关联并补充有限续接。OMA outbound webhooks 不作为闭环前置。具体项目验收与证据回收仍需端到端验收，不将环境运行正常等同于该项目验收通过。

2026-10-15 契约修订：先实现通用 Operator MCP，再接首个验证项目。首版 API 验证由 Skill 控制 Agent 输出受限 JSON，OMA 校验、持久化并以通用结果视图返回；sandbox 文件报告回收留待大型日志、截图和 trace 场景。部署回执、run 身份、状态、修复任务与停止条件见 [部署验证 v1 契约](./deployment-verification-contract-v1.zh-CN.md)。

用户后续确认实际环境为 Cursor 为主、少量 OpenCode/Codex、Win11、Bitbucket 10.2.7、Jenkins，以及 Cursor 执行 TEST 部署脚本。桌面接续优先试验 Cursor Hooks，具体 PoC 见 [Cursor Hooks + Bitbucket + OMA](./cursor-hooks-bitbucket-oma-poc.zh-CN.md)；通用 Operator 合约不变。

本文替代此前将 `start_deployment_verification`、`get_repair_task` 等作为 Operator 公共工具的提议。本文中的工具名、字段、事件和模块路径若标为拟议，均未实现；已有代码仅作为复用依据。本次没有启动 workflow、修改 Agent、连接 VM 或发送 Jira/webhook。

## 1. 已确认的产品边界

| 层 | 定位 | 本场景如何使用 |
|---|---|---|
| Builder MCP | Agent builder/setup/maintenance | 创建、修改、校验、发布验证 Agent Package、Skills 和配置；其尚未覆盖的 setup 操作仍使用现有 Console/API |
| Operator MCP | 通用 working with agents | 发现 Agent、创建/继续 Session、提交消息、读取进度和结果、响应待处理操作、中断 |
| OMA Agent 与能力绑定 | 定义任务能力和执行范围 | 验证协调 Agent 获授版本化验证执行能力、证据读取和可选 Jira 操作 |
| 场景服务与 workflow | 维护场景事实并可靠执行 | 固定部署身份/计划，执行测试，存证、判定、生成修复工作项 |
| 执行环境 | 提供实际工具与隔离 | OpenSandbox 工程或浏览器镜像，按步骤选择 |
| Developer 桌面 | 开发与接续 | Cursor/OpenCode/Codex 预配置 Operator MCP；首阶段支持 Cursor 在原对话自动读取结果、修复与 TEST 重部署，超出执行预算或中断后由 Developer 接续 |

Operator 不创建/维护 Agent 配置，不发布 production，不拥有项目测试模型，也不公开这个场景专用 MCP 工具。另一个订单、文件处理或研究 Agent 使用同样的 Operator 工具，返回它自己的任务结果。

通用协议不等于万能 prompt：每个 Agent 仍需清晰的任务说明、可验证的场景输入和被授权的执行能力。平台事实由服务端确认，不由提示词赋予权限。

## 2. 总体架构

```mermaid
flowchart TD
    IDE[Win11 Cursor / Copilot] --> OP[OMA Operator MCP]
    BM[Builder MCP / Console setup] --> CFG[Agent / Skill / capability bindings]
    CFG --> API[OMA Agent Collaboration Service]
    OP --> API
    API --> SS[Session router + event log + result projection]
    SS --> VA[Verification coordinator Agent]
    VA --> CAP[Bound verification capability]
    CAP --> VS[Deployment Verification Service]
    VS --> TP[Temporal workflow + activities]
    TP --> QC[QC runner / verifier Agents]
    QC --> SB[Engineering / Browser OpenSandbox]
    SB --> TARGET[Staging application / services / NiFi]
    TP --> DATA[Validated inline result / optional evidence files]
    TP --> VR[Immutable verification result]
    VR --> SS
    VR --> JIRA[Optional Jira MCP work item]
    VR --> OUT[Optional notification outbox]
    OUT --> WIN[Win11 notifier / Bridge]
    WIN --> HUMAN[Developer reads and resumes IDE chat]
    HUMAN --> IDE
```

Operator → OMA 的业务调用可以通过受认证 REST service adapter 完成，也可同进程调用共享服务；不直接访问 SQL、sandbox socket 或 Temporal。验证 workflow 的结束更新 OMA 结果 projection，MCP 不必维持连接。

## 3. 通用领域模型

定义已记录到 [CONTEXT.md](../../CONTEXT.md)。

| 对象 | 生命周期/归属 | 关键关系 |
|---|---|---|
| Agent + version | 配置，由 Builder/配置维护面管理 | Session 创建时解析并固定具体版本及 Skills |
| Session | 对话及 append-only event log | 可以持续多轮；不等同于一次后台任务 |
| Message receipt | 一条外部输入的持久受理记录（拟议） | 关联 session、client_message_id 和后续执行引用 |
| Session execution reference | 后台执行关联的通用投影（拟议） | 关联 originating message、既有 Workflow Run 或场景 Run；不新增通用执行引擎 |
| Session result | 一次任务结果的通用读取视图（拟议） | 指向消息/执行、结果文档和 outputs；不会用最后一句话猜后台成功 |
| Deployment Verification Run | 本场景的一次验证 | 关联部署 candidate、计划、intent、workflow 和各步骤 Session |
| Repair Work Item | 开发侧工作项 | 关联失败 evidence、developer 和后续修复 candidate；可由 Jira 管理状态 |

一个 Session 可以产生多个 verification runs。每个结果必须关联 originating message/execution；不能只读“Session 最新回复”，否则开发者查看旧部署时会拿到新部署的结论。

`Session.status = idle` 仅表示对话/模型当前不在处理。后台 work 仍可 running。`execution.status = completed` 表示执行正常结束，不代表业务 verdict 为 passed。

本场景的 `verification_run_id` 与现有 Agent 评测 `eval_run_id` 分开；前者标识对已部署应用的一次验收，后者标识对 Agent 的评测。现有 `oma.trajectory.v1` 提供 Session 原始事件证据，场景结果是独立的已校验投影。详细依据和稳定证据引用见 [部署验证 v1 契约](./deployment-verification-contract-v1.zh-CN.md)。

## 4. Operator MCP 公共能力

### 4.1 第一阶段工具集（拟议）

| 工具 | 输入重点 | 输出重点 | 语义 |
|---|---|---|---|
| `list_agents` | query、分页 cursor | 可访问 agent summaries | 发现可使用对象，不暴露凭据/完整系统提示 |
| `get_agent` | agent_id、可选 version | 能力说明、输入指南、版本 | 操作视图；配置编辑走 Builder |
| `create_session` | agent ref、可选 environment_id、title、idempotency_key | session_id、resolved agent version/environment | 不自动修改 Agent；环境选择必须满足已有授权与管理员允许范围 |
| `send_message` | session_id、content、client_message_id | message receipt、accepted 状态 | 接受任务/跟进；返回不表示任务完成 |
| `get_session` | session_id | 对话状态、执行摘要、action 摘要 | 分开展示 conversation 与后台 work |
| `list_session_events` | session_id、after_seq、limit | 有界事件、next cursor | 只用持久 seq 作为补拉位置 |
| `wait_session_update` | session_id、message_id/execution_id、after_seq、wait_ms | 新状态/结果或超时后的状态与 cursor | 通用有界等待；内部事件唤醒，超时不判业务结果 |
| `get_session_result` | session_id、message_id 或 execution_id | 状态、结果、outputs、未覆盖项 | 多执行时不能模糊地返回任意最新结果 |
| `list_session_outputs` | session_id、可选 execution_id、分页 | file_id、mime、size、受控读取引用 | 后续大文件证据能力；首版 API 结果可直接内联读取 |
| `respond_to_action` | session_id、action_id、expected_revision、typed response、idempotency_key | resolution receipt | 按 action 类型映射现有 user events；不能修改 action 的权限要求 |
| `interrupt_session` | session_id、reason、idempotency_key | interrupt requested、执行状态 | 对话中断与后台取消分开回报，不能承诺已回滚 |

第一阶段不暴露 session 删除、任意 sandbox exec、任意 secret/env resource 注入、创建 Agent/修改配置和 production promotion。后续增加 file attachment/read-only memory binding 时复用已有 Resource Access，不因调用 Operator 就获得资源。

当前 Session create 在非本机 runtime 路径需要 environment_id 或可解析的 workspace default。Operator 必须返回实际解析环境；没有可用默认时明确要求选择授权环境，不能凭 Agent 名称推断。vault/resources 不默认从 Agent 自动继承：协调 Agent 所需绑定由管理员预配置的 session setup 或已有受授权创建链建立，公开工具不接受任意 credential/secret override。

`respond_to_action` 仅支持明确 schema：tool confirmation、custom tool result，以及以后注册的通用 action 类型。人工发布审批是场景 release control 的动作；普通 coding-agent API Key 无权代表人完成它。

### 4.2 MCP 返回格式与 transport

使用 Streamable HTTP，部署独立 `apps/operator-mcp`，与 Builder 分开认证和权限。stateless MCP transport 可复用 Builder 的 fresh transport per request 模式；业务状态保存在 OMA，不在 MCP server 内存。

工具有 inputSchema/outputSchema；返回 `structuredContent` 并附兼容 TextContent 摘要/序列化 JSON。拒绝的操作返回 `isError: true`、稳定 error code、可操作的恢复信息，避免泄露 server stack/凭据。

文件返回受授权的平台引用或短寿命下载引用，不内联大型 trace。MCP 的 resource links 可作为增强，但 MVP 不依赖客户端支持自定义资源协议。

长任务返回 receipt，后续 query。首个 Cursor 自动闭环需要通用短有界 `wait_session_update`：以来源 message/execution 和持久游标定位，内部由结果事件唤醒；超时返回当前状态与游标，断线后按 ID 补拉。不把完整测试生命周期绑定在一次 MCP tools/call 上；MCP 原生 Tasks 等新能力不作为第一阶段客户端兼容前提。

规范依据：[MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)、[Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。

### 4.3 发现 Agent 的操作描述

拟议 `get_agent` operational view：

```json
{
  "id": "agent-verification",
  "version": 4,
  "name": "Project Verification Coordinator",
  "description": "Verify an authorized staging candidate and return evidence-backed findings.",
  "task_guide": {
    "supported_requests": ["verify_deployment", "explain_result"],
    "input_schema_ref": "verification-request:1",
    "input_example": {
      "request_type": "verify_deployment",
      "project_ref": "shop",
      "target_ref": "shop-test",
      "deployment_id": "test-842"
    }
  },
  "execution_mode": "asynchronous",
  "result_types": ["deployment-verification:1"]
}
```

这是 Agent 自己的能力文档，Operator 不枚举或实现 `verify_deployment`。服务端据可见 scope 返回；`task_guide` 是说明，不授予环境或 workflow 权限。该 view 需要从已有 description/新版本化说明构建，不能宣称当前 API 已包含这些字段。

## 5. 通用调用合约与可靠性

### 5.1 幂等与输入受理

- `create_session` 的幂等 scope：effective principal + operation + key；同 key 不同 body 为冲突。
- `send_message` 的 scope：effective principal + session + client_message_id。receipt 在 input durably accepted 后才返回；MCP 网络超时后用同 ID 重试。
- `client_message_id` 是受理关联，不是随意复用的业务成功标识。表中记录 request hash、accepted event seq 和 resulting execution refs。
- 场景去重另外按 project/target/deployment identity/plan revision/intent revision 建立；不同入口/Session 提交同一候选不重复执行，授权读取原 run。显式 retest 创建新 attempt，不覆盖旧证据。

现有 Session create route 有可注入 idempotency adapter、events 也有 duplicate contract，但 Node/ACP 路径的端到端行为必须核实与补齐，不能只看到接口就宣称 exactly once。

### 5.2 通用 Session result 投影

```json
{
  "session_id": "sess-101",
  "message_id": "msg-842",
  "conversation_status": "idle",
  "execution": {
    "id": "verification-842",
    "kind": "deployment-verification",
    "status": "completed",
    "updated_at": "2026-10-13T18:30:00Z"
  },
  "result": {
    "schema_ref": "deployment-verification:1",
    "summary": "Refund API regression failed; developer revision required.",
    "data": {
      "verdict": "needs_revision",
      "deployment_id": "test-842",
      "failed_checks": ["refund-status"],
      "repair_work_item_ref": "SHOP-104"
    }
  },
  "outputs": [],
  "next_cursor": 82
}
```

通用 envelope 只理解 execution 生命周期和可选 outputs；`result.data` 属于场景 schema。首版 API 结果的 JSON 与人类摘要内联保存，`outputs` 可为空。pending/running 时 result 可以为空；不存在启动记录时返回 `not_started`/明确状态，而不是凭 agent 说“开始了”造 execution。

拟议 `SessionExecutionProjectionReader` 对已注册的执行来源读取投影；验证 workflow 注册 originating session/message 与 run 的关联。现有 WorkflowRun session links 可复用，但 coordinator/source-message 反向关联及聚合 reader 需要新增。

结果由场景 service 的确定性 completion path 写入，拥有 result revision/digest。首版可由 Agent Skill 约束固定脚本输出和最终 JSON；场景模块必须验证 Agent 回复与已记录测试工具结果、冻结计划和部署身份一致，再写可信投影。Agent 总结不能直接改写机器 verdict。后台完成不必伪造 user.message 来再唤醒 coordinator；Operator query 直接读投影。需要业务解释时可另发 explain_result 消息，让 Agent 读取冻结证据。

### 5.3 事件与待处理操作

持久事件 seq 支持断线补拉。MCP Client 不必接收 token chunks，默认只读有界进度/消息/工具/结果事件；长时间 transcript 通过分页/文件读取。普通终端输出和日志都是数据，不可变成授权指令。

action resolution 检查 action 仍 pending、id/revision 与对应 tool 一致、caller permission 足够。重复相同决定返回原结果；冲突决定拒绝。父 Agent 的 bound resource 使用不自动授予外部 client 直接读取 Vault/Environment 配置的权限。

### 5.4 中断与取消

`interrupt_session` 先接受中断；有 related executions 时向其已注册 cancellation adapter 发请求，回报每个执行 requested/completed/failed/unsupported。中断消息 receipt 与实际取消完成不能混用。

旧 completion 通过 attempt/generation fence 拒绝覆盖新运行状态。取消不自动 rollback 数据准备或部署，cleanup/compensation 由场景负责，结果注明已经发生的副作用。

## 6. 身份与授权

按照现有 glossary：API Key 是独立 Workspace Principal，不继承 creator 的权限，也不等于 Developer User Account。Phase 1 可给开发工具 Application 使用项目范围 API Key；若需要私人 Session 与准确 developer attribution，使用正式用户委托认证或独立、可归属的 Application principal，不能仅传 `developer_name` 冒充用户。

共享 Operator service key 只认证外层 transport 不足以解决私有 Session 授权。部署选择：验证每调用者的 OMA credential，并以该 effective principal 调用 OMA；或使用正式 delegated token exchange。禁止所有请求都转成一个 admin OMA_API_KEY。

原则：

- 复用 Workspace Entitlement、Workspace Role、Resource Access 与 binding 规则；Operator 不另造一套与 Console 矛盾的授权。
- Agent/Session use、读取事件/outputs、输入消息、中断和 action resolution 均在平台服务端检查；工具列表过滤不能替代授权。
- Session 关联 Workflow/verification run 不自动共享给其他 Developer；Jira 中的链接仍需受控访问。
- admin 配置场景资源/网络/凭证，Developer 通过使用 Agent 消费已授权的能力；允许 override 的参数需显式白名单。
- tool annotation 的 readOnly/idempotent 提示不是权限决策。production review/approval 只由获授权的人完成。

审计记录 actor type/id、MCP application/client instance、operation、session/message/execution、idempotency outcome；不记录 bearer secret。现有 routes 中某处仅验证 tenant membership，不足以证明所有 ownership/scope/actions 已完整覆盖，上线前逐项补齐共享服务授权。

## 7. 部署验证作为一个场景 Package

### 7.1 Agent 与职责

第一版配置一个 Verification Coordinator Agent，对外接任务/解释结果；workflow 内按需要使用 QA/API/UI verifier Agents。确定性 test runner 可以是 activity，不要求每个步骤都是 LLM Session。

Package/配置包括：输入/结果 schema、指导 Skill、已绑定验证执行能力、证据读取能力和可选 Jira 连接。项目的验证 profile、target 和测试计划仍为 OMA 管理资源，由 setup 面配置。Builder 当前 Package schema 不自动实现这些新资源的 CRUD；已有 Console/API 可先配置，后续逐步扩展 Builder。

Agent 的内部工具 `run_project_verification`（拟议）调用场景 service，它不是 Operator MCP public tool。服务端从 session/runtime invocation context 解析 actor、bound scope 和版本，不能让 Agent 自填 tenant 或 bypass 权限。

### 7.2 输入示例与完整调用

```json
{
  "request_type": "verify_deployment",
  "request_id": "shop-test-842",
  "project_ref": "shop",
  "target_ref": "shop-test",
  "deployment_id": "test-842",
  "candidate": {
    "kind": "container",
    "commit_sha": "full-commit-sha",
    "artifact_ref": "shop@sha256:artifact-digest"
  },
  "plan_ref": "shop-acceptance:4",
  "intent_ref": "refund:3",
  "change_ref": "pr-123",
  "repair_work_item_refs": ["SHOP-104"]
}
```

调用流程：

1. Cursor/Copilot 通过 `list_agents` / `get_agent` 找到获授权的协调 Agent 并读取输入指南。
2. `create_session(agent={id,version}, environment_id=<授权协调环境>, idempotency_key=...)` 获得 Session；后续可继续现有 Session。workflow 内 API/UI steps 的环境另由 frozen profile 指定。
3. `send_message` 发送普通 ContentBlock：一段说明文本加序列化上述 request 的 TextContent，使用稳定 client_message_id。不改变 OMA user.message schema。
4. Agent 解析任务并调用内部 bound capability。service 再以严格 schema 验证、解析 profile/target、固定版本、创建 run、持久化 source-message relation、可靠 enqueue/launch。
5. Agent 回答“已受理，execution id ...”。Operator 的 result reader 返回当前真实状态。
6. workflow 执行并由 service 完成 verdict/evidence 投影。Cursor/Copilot 用 `get_session_result(session_id,message_id)` 读取。
7. needs_revision 时，结果内联修复任务；Cursor 在授权预算内自动修复、部署并开启新 run。超预算或中断后 Developer 在原对话接续；Jira/文件 output 是后续扩展。

如果 Agent 没调用 capability、输入不合法或缺必要验收，返回需要补充信息/未启动，不能把 user.message receipt 当 verification run。初版保留这个 Agent-mediated 步骤；未来可用同一受授权 capability 的确定性 dispatch 提高可靠性，但不为验证场景添加 Operator 专用 tool。

### 7.3 场景配置与状态

Verification Profile（拟议 versioned resource）固定：project、target bindings、test source ref/commit、intent/plan refs、steps、必需检查、报告解析器、image/environment refs、资源/时间预算、fixture/cleanup 策略、notification binding。输入只能选择 caller 可使用的已发布 profile 和部署候选，不接受任意 shell/URL/credential。

Run 状态：queued → preparing → testing → intent_verification → collecting → completed；另有 cancelling/cancelled、execution_failed 和 superseded。

独立 verdict：passed、needs_revision、infra_failed、inconclusive。completed + needs_revision 是合法组合。retest 是同 deployment 下的新 attempt；repair 是新 candidate 的新 run，两者都保留历史。

## 8. Temporal 内部编排

复用现有 WorkflowEngine/Temporal adapter，新增代码定义 `deployment-verification-v1`（拟议）；input 为不可变 verification_run_id/request snapshot，不直接让客户端提交 Temporal workflow type/code。

```text
resolve frozen profile + candidate
  → observe target identity/readiness
  → materialize pinned tests + prepare fixtures
  → run required QC checks（按环境/数据冲突选择串行或并行）
  → run intent verification
  → collect/validate evidence
  → compute verdict
  → persist result + optional Jira work item + notification outbox
  → cleanup
```

外部/API/LLM/sandbox 都放 Activity，workflow 只做确定性编排。steps 分别绑定 frozen agent version/environment，而不是沿用现有所有角色共用一个 agentId 的 POC mapping。

首轮最多组织 API QC、UI QC、intent verifier 三类步骤，按 profile 裁剪。failed QC 不必自动执行完整 UI，但相关证据与 skipped checks 明确保存，不能跳过后仍 passed。

目标共享 staging：验证期间锁定目标 generation，或使用每 deployment 独立地址。开始/完成时确认 identity；每次观察保留时间与方法。readiness 成功不等于业务正确，测试成功也不等于生产审批。

Activity retry 的幂等范围为 run/step/attempt/operation。准备数据带 correlation ID；重新连接后核对实际副作用，不盲目重新注入订单。结果投影写入必须幂等；以后接入的 report upload、Jira create/update、outbox append 也须幂等。cleanup 在正常/失败/取消路径运行，先持久化已校验的内联结果，涉及文件证据时先回收再销毁 sandbox。

不需要让 workflow 等 Developer 几天：一个部署完成一次 run；下一候选启动新 run 并关联 Repair Work Item。人工 double review 记录在 release 流程，验证结果不能替人审批。

## 9. 执行 Sandbox 与项目适配

依据“研究 OpenSandbox 企业级场景”的最新选择及 [镜像 README](../../deploy/opensandbox-images/README.md)：镜像表达执行能力，Environment/Profile 表达用途、访问控制和数据。

| 检查 | Sandbox 选择 | 项目提供的内容 |
|---|---|---|
| Web UI | 已部署验证通过的 `oma-verification` | 固定 Playwright suite、登录/fixture、业务断言、trace/screenshots |
| API/services | 首个项目复用 `oma-verification` 的 Node/Python/HTTP 或 Playwright API 测试能力；专用依赖需要时再选工程环境 | contract、鉴权、DB/MQ 后置条件、health/version observation |
| NiFi flow | Node/Python/Clojure 脚本环境 | flow/config identity、样例输入、output checks、correlation ID、异常/时限及清理 |
| 文件/对账 | Python business dependencies 或项目自己的运行时 | schema、金额/数量/完整性、容差和异常样例 |
| Rust CLI/lib | Rust 工程镜像 | source/toolchain/lockfile、cargo tests、IO contract |
| 跨语言 | 分开的单语言 steps，确实需要时选 multilang | dependencies、fixture、跨步骤证据关联 |

服务/NiFi 通常长驻测试 VM，sandbox 作为 client；不是每个验证任务都重建整个被测服务。库/CLI 测试则需要将被测代码 materialize 到 sandbox。UI 与 API 可以分别选择镜像，或同一浏览器 suite 内做 API 前后置条件。

`oma-verification` 已由用户确认在服务器端部署并验证运行良好，当前保留该名称，不为本场景要求改名或重建。Verification Agent Session 显式绑定现有 Environment ID；Agent 版本固定验证 skill/script 版本，执行记录保存实际环境、镜像身份及 capability 信息。使用现成 Node/Python/Shell、固定版本 Playwright Test/Chromium，按项目需要补充依赖；不在任务运行时重复安装浏览器或执行 APT。项目自带锁文件/框架版本优先，镜像缓存不是项目依赖声明。

REST API 首条链路：核对部署回执与目标版本 → 准备带 correlation ID 的测试数据 → 执行固定 API 验收脚本及业务后置断言 → 收集退出码、请求/响应摘要和测试计数 → Agent 按 Skill 输出受限 JSON → OMA 校验并持久化结果投影与人类摘要 → 发布该 execution 的结果供 Operator 读取 → 清理测试数据。被测服务仍运行在 TEST VM；sandbox 运行测试客户端。环境创建失败、网络/认证失败、测试断言失败分别归类，不全部转为 coding 修复任务。

计划配置一个标准 step contract：runtime/environment ref、versioned command/script ref、input data refs、timeout、required checks、expected reports、cleanup。平台提供 junit/json/file check 等可复用解析器；NiFi 和业务的数据投递/断言一般是项目脚本，不每个项目开发 OMA endpoint。

DNS Profile 只解决解析，不等于内网可连通或获得服务权限。执行前确认 effective capability、target 网络和 credential binding。OpenSandbox guest Vault/outputs 当前路径的具体缺口见已有 sandbox 设计，不能因容器安装 HTTP/SSH 工具就宣称已接通。

## 10. 证据、判定与修复工作项

每个 check 保存 check id、required、status、目标 identity、测试定义 revision、exit code、total/passed/failed/skipped/flaky counts、observed_at、内联证据摘要及可选 report/trace/file refs。零测试、必需检查缺失、JSON 解析或大小校验失败、未知 exit、错误目标或证据不足均不得 passed。

机器 verdict 规则先计算 mandatory tests/identity/evidence；intent verifier 使用冻结 rubric 和证据给出业务符合性结论。AI 无法覆盖 failed required check，confidence 不替代证据。历史验收标准不可由当前 coding Agent 悄悄削弱。

Repair Work Item 包含 source run、candidate、问题类别、failed criterion/check、expected/actual、可执行的冻结检查引用及红灯信号、稳定事件证据引用、允许修改范围、fix acceptance 和 owner ref。根因假设可以附置信度，但不得当作已证实事实。首版结构化 JSON 与人类摘要从同一份已校验数据渲染；文件版 Markdown 按需后加。

Verification Agent/Skill 为桌面 coding agent 推荐适用的工程 Skill：真实 bug 优先推荐 `diagnosing-bugs`，让 Cursor/OpenCode/Codex 先建立变红的反馈回路再定位和修改；其他任务按类型与本机能力选择 `tdd`、`codebase-design`、`resolving-merge-conflicts`、`code-review` 等。推荐只提供名称与理由，桌面客户端检查实际安装和适用条件。详细字段见 [修复任务契约](./deployment-verification-contract-v1.zh-CN.md#面向桌面-coding-agent-的修复任务)。

首版：作为 Session 的已校验内联结果返回 JSON 和人类摘要，Cursor 经 Operator 读取并在授权预算内继续修复。第二步用已配置 Jira MCP 创建/更新 Issue；外部 issue key 与 OMA repair correlation 存储映射。Jira issue 状态不是机器验证事实，手工关闭不导致 run passed。

发布行为需环境/配置预先授权；流程配置 notification/Jira binding 才执行，不让 prompt 临时扩展消息接收方。对于创建后网络超时，先按 OMA run/check marker 查重，避免 retry 重复创建 Issue。

## 11. Win11 Developer 接续与通知

### 11.1 MVP：无本机常驻组件

Cursor 正常执行中通过 Operator 有界等待并读取指定 message/execution 的结果，按 Skill/项目规则在授权预算内自动修复、部署并重新验证。Developer 仅在用户中断、预算耗尽、授权/基础设施故障或对话已关闭时，要求原 IDE agent 按持久 ID 恢复；相同对话可保留开发上下文。新 commit/deployment 用新的 send_message 请求验证，并携带旧 work item refs。

不要求 Operator 暴露 repair-specific tools；读取已校验的内联结果或发送“解释这个结果/关联修复候选”的普通任务，由协调 Agent 的 bound capability 完成场景关联。

### 11.2 主动通知：webhook 与主动连接可并存

第一版有需要可做 Win11 Node/PowerShell listener（拟议），并在 OMA 注册 Notification Destination。它收到签名 event 后持久保存、ACK，然后通知 Developer；任务/证据用自己的 credential 拉取。

Webhook payload：

```json
{
  "schema_version": 1,
  "event_id": "notification-104",
  "type": "session.result_available",
  "session_id": "sess-101",
  "message_id": "msg-842",
  "execution_id": "verification-842",
  "result_revision": 1
}
```

发送使用 outbox，按 destination/event 重试；接收方去重。ACK 不等于任务完成。休眠/离线后补拉，不依赖 webhook 留在内存。

Win11 listener 绑定可达接口，Firewall 仅放行指定 VM/端口，使用认证/签名与 replay window；URL 是预先配置的 destination，不由任意 send_message 指定。收到通知不执行远端传来的 shell；打开结果页/复制 Prompt，由本机配置映射项目目录。使用登录用户的进程，避免 SYSTEM service 操作 IDE。

长期优先复用现有 Bridge 的 Win11→OMA 主动连接与 Windows Task Scheduler。扩展为通用 session result/action notification、cursor 和补拉；不是 verification 专用 bridge。其现有 ACP execution 可以保持关闭，只用 notification 模式。这里的新通知模式/队列还需实现。

MCP notifications/sampling 不自动唤醒或接续 IDE chat。后续通过 ACP 启动 Cursor/Copilot CLI 是单独执行路径，需要 permission 与 session ownership 设计，不能把 webhook listener 直接视为当前 GUI chat 控制器。

## 12. 持久数据与内部服务（拟议）

优先复用 Session、event log、WorkflowRun、Files、Agent versions。最小增量：

| 数据 | 关键字段/约束 |
|---|---|
| external message receipts | principal/session/client_message_id 唯一，payload hash、event seq、accepted_at |
| source execution links | session/message → execution kind/id，schema/ref、revision；授权读取 |
| verification runs | tenant/project/target/candidate、profile/intent snapshots、attempt、workflow ref、status/verdict/result refs |
| verification check results | run/step/attempt/check 唯一，原生退出信息、报告与目标 observation |
| repair correlations | work item ref、source checks、new candidates、verified-by run；MVP 可嵌入 result，Jira 接入后独立映射 |
| notification outbox/delivery | event/destination 唯一、attempt、next retry、ack/dead-letter、cursor |

candidate refs 和 snapshot 必须按 scope 授权，server-resolved endpoint/credential ref 不透传到普通 MCP 结果。request hash/snapshot schema 明确版本。

内部接口：AgentCollaborationService（通用鉴权/受理/read projection）、SessionExecutionProjectionReader（已注册后台来源读投影）、DeploymentVerificationService（场景事实与启动）、EvidenceCollector（原生报告提升）、NotificationDelivery（通用通知）。这些是职责边界，不意味着必须立即创建五个 package 或进程。

`Deployment Verification Run` 与现有 `Agent Evaluation Run` 分开：前者评价软件/flow 候选，后者评价 Agent 配置表现。可以共享 runner/parser/证据机制，不能复用同名对象造成 UI、权限、发布语义混淆。

## 13. 现有代码复用与实际缺口

| 已有 | 复用 | 需要新增/核实 |
|---|---|---|
| [Builder MCP](../../apps/builder-mcp/src/index.ts) | MCP server/transport/service adapter 模式 | 独立 Operator tools、per-caller credential、schemas |
| [Sessions routes](../../packages/http-routes/src/sessions/index.ts) | create/events/interrupt/resources/outputs | 全操作 Resource Access、receipt、source execution/result projection |
| [Session SDK](../../packages/sdk/src/resources/sessions.ts) | 客户端基本调用和 SSE cursor | MCP 有界返回；必要时扩 SDK 并提供 changeset |
| [WorkflowEngine](../../packages/workflow-engine/src/contracts.ts) | 隔离 Temporal、run projection | 新 typed 场景 input、root session/message relation |
| [Temporal activities](../../apps/workflow-temporal-worker/src/activities/oma-session-activities.ts) | session create/关联/等待与 retry | 每 step pin agent version/environment、结构化 test/evidence activities |
| [Evaluation Plan](../../apps/workflow-temporal-worker/src/workflows/evaluation-plan-workflow-v1.ts) | 测试编排/断言模式 | 软件/配置 candidate 的独立 domain 与 mandatory gate |
| [Sandbox worker](../../apps/sandbox-worker/src/capabilities.ts) | 工程/浏览器执行、声明 capability | 首版从工具事件和 Agent 回复收集受限 JSON；external session outputs 当前 unsupported，大文件报告后续实现 |
| [Bridge](../../packages/cli/src/bridge/commands/daemon.ts) | 主动连接/reconnect | 通用 notification mode、outbox cursor、离线补拉 |
| [Win Task Scheduler](../../packages/cli/src/bridge/lib/windows-task.ts) | 登录用户常驻生命周期 | notification UX 和实际 Win11 验收 |

首个 API 验收项以受限 JSON 响应和持久结果投影为前置。外部 outputs 回收是浏览器 trace、截图、大日志等后续场景的前置；现有 sessions/files route 的文件提升能力可参考，但不等于所有 worker、binary trace、output store 端到端已经成功。

当前 [ACP session](../../packages/acp-runtime/src/session.ts) 默认拒绝 permission request，提供 tool result 仍有未实现分支。自动本机修复阶段不可直接宣称 turnkey；Developer 接续 MVP 不依赖这些路径。

## 14. 实施顺序与完成标准

### P0：通用 Operator

先冻结 [部署验证 v1 契约](./deployment-verification-contract-v1.zh-CN.md)，再实现 MCP/鉴权、list/get agents、create/send/read sessions、bounded events、指定 message/execution 结果、通用有界等待、typed actions、中断。幂等受理和 session/source-work 状态分离必须成立。用研究/文件处理等非验证 Agent 验证接口通用性。`list_session_outputs` 可随后扩展，首个 API 验证不依赖它。

### P1：一个 API-only 验证场景

实现协调 Agent 的输入指南和 bound capability、typed run、Temporal 单轮 workflow、固定 API 验收脚本、受限内联 JSON、OMA 结果校验/投影及内部完成事件。验证 profile 绑定现有 `oma-verification` Environment；Cursor 使用已交付的 Operator 等待并读取结果，按授权修复/重部署/重新验证，Hooks 仅做关联与有限续接。中断、超预算、基础设施故障进入可恢复暂停或人工处理；不依赖 outbound webhook、桌面 listener 或 sandbox 文件报告回收。

### P2：浏览器与 Jira

在现有环境上加入 UI step、Playwright report/trace、profile 组合；Jira mapping/update。同一套 Operator 公共 schema 不增加场景工具。补项目真实 UI 验收和报告长期下载验收，无需将已部署环境重新作为待建设前置。

### P3：通知与 NiFi

通知属于可选扩展：有离线提醒需求时再复用 OMA outbound webhooks；不以 listener 或 Bridge 作为当前自动闭环前置。NiFi 通过脚本/profile接入，只有发现多个项目共享需求再提炼 adapter。Webhook 通知不等于恢复已停止的 Cursor 原对话。

### 最小行为验收

1. 两个独立 principal 无法读取/驱动彼此 private Session 或间接读取 outputs。
2. 相同 create/send 幂等 key retry 不重复创建 Session/消息/work；同 key 不同内容拒绝。
3. MCP 断线/超时不丢后台任务，query 可恢复；idle conversation + running work 明确显示。
4. get_session_result 的 message/execution 关联准确；旧请求结果不被最新回复替换。
5. required test 故意失败→needs_revision；没有测试、内联结果无效或目标错误→不通过。
6. 版本覆盖→superseded/inconclusive；worker 重启/Activity retry 不重复业务 fixture/Jira issue。
7. 已校验 JSON 在 sandbox 清理后仍能经 Operator 授权读取；大文件证据接入后再验收下载与损坏/回收失败。
8. Repair candidate 关联后只进入 fix_submitted；新验证实际通过才 verified。
9. 过期 action/越权人工审批拒绝；中断区分 request accepted 与 cancel completed。
10. Cursor/Operator 等待超时或断线后，按持久 message/execution ID 补拉；可选通知上线时再验收 Win11 离线和重复 webhook。
11. UI、API 和另一个非验证 Agent 均使用相同 Operator tools。
12. passed 仅进入人工 review；任何代码/配置/验收计划变化使旧审批不再覆盖新候选。

## 15. 第一版交付物

通用 Operator MCP server；共享 Agent collaboration/read-result/wait 模块；部署验证场景 Agent Package/输入输出 schema；一个真实 API profile；受限内联 JSON 与可信结果投影；Cursor 自动修复接续；可选 Jira。UI profile、大文件证据回收、Win11 自动通知按后续阶段交付。

最核心的成功标准：Cursor 能通过同一套通用 Session 协作操作完成“提交已部署候选→获得有证据的判定→自动修复与新部署→再次验证→通过后交人工复核”，中断时能按持久身份恢复；Operator 无须知道这是 Webapp、services、NiFi 还是其他 Agent 任务。
