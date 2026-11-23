# Temporal 为 OMA Agent Automation 提供的基础

研究日期：2026-10-10。范围：Temporal 官方文档和本仓库当前源码；不重复分析 Claude 原文。以下“已实现”指代码存在，不代表部署环境已启用或通过灾难恢复验收。本次不修改产品代码。

## 结论

OMA 适合让 Temporal 负责跨 Session 的业务流程，让现有 Harness 负责每个 Session 内的 Agent 推理和工具循环。当前已经具备这种分层，而且不只服务 Eval：仓库有交付、请求履行、并行研究、研究子流程、Ask OMA 和 Agent Package Test 的 Workflow。更广泛的 Automation 主要缺少可复用的定义与触发契约、业务去重/游标、外部副作用协议、版本治理和运行运维，而不是 durable engine 本身。

Temporal 能增强可靠执行、长期等待、步骤重试和可观察性；不能单独保证 Agent 判断正确，也不能把任意 Slack/MCP 写操作变成 exactly-once。后一条是产品可靠性承诺的关键边界。

## 官方能力与使用边界

| 能力 | 官方事实 | 对 OMA 的设计含义（推论） |
|---|---|---|
| 定时触发 | Schedule 是独立于 Workflow Execution 的对象；支持暂停、人工 trigger/backfill、overlap policy、catchup window 和 pause-on-failure。[Schedule](https://docs.temporal.io/schedule) | Automation Definition 与每次 Automation Run 分开。定时触发应进入同一个 Workflow Run 契约，不再维护第二套执行状态机。 |
| 并发与补跑 | Overlap 包括 Skip、BufferOne、BufferAll、CancelOther、TerminateOther、AllowAll；catchup 默认一年，可显式缩短。[Schedule](https://docs.temporal.io/schedule) | 日报优先 Skip/BufferOne；事件逐项处理可独立运行；写同一业务实体时需额外业务锁/Entity Workflow，Schedule overlap 不能保护来自别的触发源的写入。显式设置补跑窗口，避免恢复后发送积压通知。 |
| Activity 重试 | 完成并已记录的 Activity 不因 Workflow replay 再执行；但完成后结果未能上报 Server 的 Activity 可以重试。官方要求设计幂等 Activities。[Activity Definition](https://docs.temporal.io/activity-definition) | 同一个外部操作可能执行多次。需要稳定 operation ID、provider 幂等键或查询回执；不确定结果进入 reconcile，不能直接再次发送。 |
| 决策 replay | Workflow 必须确定性；LLM、网络、数据库等外部交互放在 Activities。[Workflow Definition](https://docs.temporal.io/workflow-definition) | LLM 结果一旦作为 Activity 结果进入 history，replay 使用历史结果。业务重规划需显式新决策步骤/版本，不能通过 replay 隐式重问模型。 |
| Human-in-the-loop | Approval pattern 用结构化 Signal 和带超时的 wait condition，记录决定人、理由等，并在超时后拒绝或升级。[Approval Pattern](https://docs.temporal.io/design-patterns/approval) | Slack 可以是审批入口；权限和审计留在 OMA API，Temporal 只接收验证后的决定。审批绑定 artifact digest、操作范围与截止时间。 |
| Signal / Update | Signal 异步：服务端接受并不等于业务处理完成。Update 可等待接受/拒绝与返回结果，并可通过同步 validator 拒绝无效请求；Signal-With-Start 可在执行不存在时启动它。[TypeScript message passing](https://docs.temporal.io/develop/typescript/workflows/message-passing) | 回调“已收到”可用 Signal；UI 要确认审批确实有效时考虑 Update。事件入口适合 Signal-With-Start + 稳定 entity ID，另需业务 event ID 去重。 |
| 长期状态 | Entity Workflow 将每个长期业务实体映射为独立 Workflow，以消息驱动生命周期。[Entity Workflow](https://docs.temporal.io/design-patterns/entity-workflow) | Graph 数据质量事件、工单、客户流程可有自己的 Workflow，不必把所有定时批次串在一个会话里。 |
| History 增长 | Continue-As-New 保留 Workflow ID，获得新 Run ID 和新 history；显式传递当前状态，等待消息 handlers 完成后再切换。[Continue-As-New TS](https://docs.temporal.io/develop/typescript/workflows/continue-as-new) | 长期 watch/协调流程传 cursor、已处理事件摘要和待审批状态；大正文/附件留在 OMA artifact store，只传引用。 |
| 安全部署 | Worker Versioning 区分 Pinned 与 Auto-Upgrade；前者固定 Worker Deployment Version，后者仍需人工保持 replay-safe/patching。[Worker Versioning](https://docs.temporal.io/worker-versioning) | 自动化定义版本、Agent 配置版本、Worker build 版本是三种不同版本。长流程上线前要冻结配置并选择 Worker 升级策略。 |

Temporal 官方已将 Agents、processing pipelines 等列为 Durable AI 使用场景；Cookbook 也提供 agent loop、MCP、human approval 和 multi-agent 示例。这支持技术方向的合理性，但这些示例不是 OMA 已经拥有其全部实现的证据。[Durable AI](https://docs.temporal.io/ai), [AI Cookbook](https://docs.temporal.io/ai/cookbook)

## 仓库证据

路径均相对于仓库根目录；括号中为当前源码行号。

1. `packages/workflow-engine/src/types.ts:1`：列出七个 Workflow 类型；`:22` 明确 catalog 是 code-owned POC allow-list，尚不是低代码 builder 或用户代码执行面。不要把 Agent Builder 的能力等同于任意 Automation Workflow Builder。
2. `apps/workflow-temporal-worker/src/workflows/evaluation-plan-workflow-v1.ts:7`：Eval 接收 Main-node 冻结的 Plan revision/inputs，逐 Case 建 Session；human/hybrid review 用 `evaluation_review` Signal 和 `condition` 等待；Worker 只编排，不自行 materialize 资源。
3. `apps/workflow-temporal-worker/src/workflows/agent-delivery-workflow-v1.ts:15`：计划 → research/risk 并行 → approval Signal → 执行 → review。证明 durable 多 Session Agent automation 已有骨架。
4. `apps/workflow-temporal-worker/src/workflows/request-fulfillment-workflow-v1.ts:16`：结构化验证、并行 readiness/risk、approval-or-expiry、履行、验证。这里已经实际使用有截止时间的 durable condition；`agent-delivery-v1` 则仍无限等待，catalog 的默认审批时间不能视为统一落实的运行政策。
5. `apps/workflow-temporal-worker/src/workflows/agent-research-program-workflow-v1.ts:10`：parent fan-out 三个独立 child workflows，最后汇总，适合扩展为独立长任务。
6. `apps/workflow-temporal-worker/src/activities/oma-session-activities.ts:37`：创建 Session 使用稳定 `workflow:<run>:step:<step>:attempt:<logical-attempt>:session` key，message/confirmation event IDs 也稳定。这里的 `attempt` 是业务 trial，不能在每次基础设施重试时更换，否则会失去去重效果。
7. `apps/workflow-temporal-worker/src/activities/oma-session-activities.ts:58` 与 `apps/workflow-temporal-worker/src/oma/oma-client.ts:21`：从 heartbeat 的 lastObservedSeq 恢复 SSE 观察，使用 OMA Session event log 作为内部执行事实。普通 Activity 10 分钟/Eval 24 小时，heartbeat 30 秒，最多 8 次重试，见 `workflows/oma-workflow-support.ts:5`。面向数日审批，应优先业务 Workflow condition 等待，而不是长期占用 SSE Activity。
8. `packages/workflow-temporal-adapter/src/temporal-workflow-engine.ts:26`：Control Plane start/signal/cancel 使用 SQL idempotency 和 Run projection，Temporal workflow ID 是 `oma/<workflowRunId>`。这是控制面去重，不能推导为 MCP 业务写操作的去重。
9. `apps/workflow-temporal-worker/src/worker.ts:10`：现有 Worker.create 未配置 Deployment Versioning；在 `apps/workflow-temporal-worker`、`packages/workflow-engine`、`packages/workflow-temporal-adapter` 搜索未发现 ScheduleClient、continueAsNew、patched 或 deploymentVersion/buildId 实现。这里的 absence 仅限这些路径，不能据此否认 OMA 另有 scheduler。
10. `packages/agent-schedules/src/service.ts:25`、`:47`、`:76`：现有 manual/cron 入口直接创建 Session；`apps/main-node/src/routes/agent-schedules.ts:1` 使用 croner。AgentSchedule 尚未接到 WorkflowEngine/Temporal。这是两条独立路径，不能把“有 scheduler”和“有 Temporal”当作已经自动组合。
11. `apps/workflow-temporal-worker/src/activities/oma-session-activities.ts:33` 的 resolveAgentBinding 只返回 Agent ID；`oma/oma-client.ts:6` 的 createSession 也只提交 ID，没有显式 Agent version 参数。每个 Session 自身的版本绑定不等于多 Session Workflow 全 Run 固定同一 Agent version；这个契约需要补齐或逐一核查特殊 launch 的实现。

## 建议的 Automation 模式

### 1. Batch / digest：Schedule → bounded Workflow → OMA Session

适合 Graph 数据质量日报、变化摘要、定期资源分析。Workflow 初始化读取 cursor/window，调用带能力限制的 Agent，结构化验证结果，存在变化时才准备通知。read-only 自动流程可直接完成；写入或发送是否审批由 definition 的治理规则决定。

每次 Run 冻结 definition revision、Agent version、工具权限、目标 channel 和数据窗口。成功提交结果/回执后才推进 cursor；重复触发使用同一 occurrence/business key，不能只用新的随机 Run ID 去重。

接入不能只让 Temporal Schedule 直接启动现有 Workflow：当前 `TemporalWorkflowEngine.start` 先创建 OMA SQL Run projection，再把 tenantId/workflowRunId 传给 Worker。Schedule 直启会绕开这一过程。可以先把 OMA scheduler 的目标扩展为 WorkflowEngine.start；长期使用 Temporal Schedule 时增加平台-owned trigger/bootstrap Workflow 或 Activity，幂等创建/注册 OMA Run，再执行受管子 Workflow，并投影 scheduled occurrence。两条触发路径都必须复用身份、授权、审计和去重契约。

### 2. Entity / request：event → business Workflow → wait / act / verify

适合 Graph 异常、资产 onboarding、权限/采购请求。使用 entity ID 定位 Workflow，事件带稳定 event ID。LLM 可以调查和提出计划，但授权范围、截止时间、外部动作和验证步骤由 Workflow/OMA policy 控制。

Slack button → OMA authenticated callback → validate approver + current gate + digest → Signal/Update；审批后执行固定动作，查询外部系统事实验证，失败则 reconcile/补偿/升级。

### 3. Explicit side-effect Activity / action gateway

先沿用现有“一个 Session turn = 一个 Activity”的边界，不重写 Harness。但关键发送、建单、修改 Graph 等副作用应提升为显式受管动作：记录 operation ID、参数 digest、授权、执行状态、provider receipt；重试时先查执行状态。可通过 OMA custom tool 暂停 Session，让 Workflow 负责该动作，再回传 custom_tool_result。

必须承认 UNKNOWN：请求可能已被外部接受，但响应丢失。没有可靠幂等 API/回执查询时，人工 reconcile 比盲目重试更合理。Saga 的补偿属于业务行为，不能承诺把外部世界完全回滚。

## 下一步优先级与验收

建议先做一个 Graph → research/digest → Slack 的只读 automation vertical slice，再加一个 Graph 异常 → 人工审批 → 有幂等键的受管写入 case。先证明运行语义，再开放 builder：Agent Builder 输出 versioned Automation Definition，由有限稳定 Workflow interpreter/模板执行，避免把任意生成代码直接部署成 Workflow。

上线前至少验证：同一 schedule occurrence 双触发；Activity 完成后、记录结果前杀 Worker；SSE 恢复后最终输出/证据完整；发送已成功但响应丢失；审批重复、过期与超时同时发生；Worker 新旧版本并存；暂停 Schedule 后已有 Run 的行为；取消时 OMA Session 实际是否停止；历史超过阈值后的 Continue-As-New。当前源码展示了机制，但这些端到端故障场景仍需实测。

Temporal 能让 OMA 比单纯 cron→Agent 多出 durable 业务过程、明确恢复点、长期审批、并行子任务和可解释的失败处理。产品优势来自 OMA 的 domain contract、工具动作协议和 builder/governance 与 Temporal 组合；仅给 Session 套一个 Temporal Activity 还不足以兑现这一优势。
