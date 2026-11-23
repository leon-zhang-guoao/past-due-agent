# OMA 与 Temporal：定位、自动化边界与演进路线

研究日期：2026-10-15。依据：当前仓库 main-node 路径、相关 Codex 讨论、Temporal 官方文档。本文是研究与架构建议，不是已实现功能清单，也不代表部署验收。未修改产品代码。

前序材料：[自动化案例分析](../zh-CN/agent-automation-temporal-analysis.zh-CN.md)、[Temporal 基础研究](temporal-agent-automation-foundations-2026-10-10.md)、[Package Blueprint 与发布前评估设计](../requirements/package-blueprint-prepublication-evaluation.zh-CN.md)。配套：[Temporal 生态核验](temporal-ecosystem-for-oma-2026-10-15.md)。

## 1. 核心判断

**OMA 值得把 Temporal 作为复杂 Agent 自动化的主要持久化编排引擎。OMA 的产品定位则是把 Agent 能力变成可配置、可授权、可评估、可运行的业务能力。**

Temporal 负责流程在故障、长时间等待和跨服务调用中如何继续推进；OMA 负责谁可以用什么 Agent、访问什么资源、提出和执行什么动作、结果有什么证据。两者形成互补。仅把 cron 替换为 Temporal Schedule，获得的收益小于把多步业务过程交给 Temporal。

适合的投入原则是：**执行层充分使用 Temporal，产品层保持 OMA 自己的业务契约。** 这不要求立即实现另一套通用引擎，也不意味着现有 start/signal/cancel/describe 接口已经支持所有高级语义。

## 2. 先分清三种执行问题

| 层次 | 核心问题 | 当前/建议责任方 |
|---|---|---|
| 触发 | 什么时候开始？定时、事件还是手工？ | OMA 统一触发契约；cron 或 Temporal Schedule 是实现 |
| 业务过程 | 多步怎样衔接、等待、恢复、超时、补偿并结束？ | Temporal Workflow；OMA 提供业务定义、身份和状态投影 |
| Agent 工作 | 这一步如何推理、调用工具、处理上下文和产出？ | OMA Session + Harness + 执行环境 |

Temporal Workflow 是可持久恢复的流程控制代码，Activity 承担外部调用。Workflow 代码需满足确定性；已进入历史的 Activity 结果在 replay 时被复用。replay 不是再次运行所有模型调用，也不是重新评估当时判断是否正确。[Workflow Definition](https://docs.temporal.io/workflow-definition)

因此“Temporal 比 scheduler 更强”成立，但二者不是同一级替代品。scheduler 主要解决触发；Temporal 在触发之外提供完整过程的执行语义。Temporal 本身也不会替 OMA 创建 sandbox、维护 Agent 权限或判断业务结果合格。

### 2.1 内置 scheduler 实际上有两个含义

1. 平台后台任务：`packages/scheduler` 的 Node adapter 用 croner，为 retention、webhook delivery、eval tick 等注册周期任务；节点内 `protect` 避免重叠，多副本安全由每个 job 自己承担。
2. 用户 Agent 定时任务：`AgentScheduleService` 管理 schedule、SQL claim/lease、固定 Agent version 及资源绑定，并创建普通 Session。它具有持久化配置和并发认领机制，不能简单说成一个没有状态的 cron。

但 AgentScheduleService 的推进边界是 **Session 创建完成**，不等于 Agent 工作或后续业务交付成功。后续通知有单独 job；这几者尚未形成统一的 durable 业务过程。[Node scheduler](../../packages/scheduler/src/adapters/node.ts)、[后台 jobs](../../apps/main-node/src/lib/node-scheduler-jobs.ts)、[AgentScheduleService](../../packages/agent-schedules/src/service.ts)

| 要求 | 当前 Agent schedule 路径 | Temporal 能提供的基础 |
|---|---|---|
| 每天执行一个 Agent | 已有，且支持版本/资源选择 | 可支持，但单凭这一点迁移价值有限 |
| 查询 → 分析 → 审批 → 发送 → 核实 | 需要另写过程状态和恢复逻辑 | 显式 Workflow + Activities + 消息与 timers |
| 等待数小时/数日后继续 | Session 暂停与应用逻辑需协作 | durable wait；等待期间不必维持一个 SSE Activity |
| 前次未完成时怎么办 | schedule lease 只保护认领阶段 | Schedule overlap policy；跨触发源仍要业务并发控制 |
| 服务恢复后的补跑 | 现有 tick 从当前时间算下一次；业务补跑需另定义 | Catchup/backfill 可配置，仍要明确业务窗口 |
| 并行 Agent 子任务 | Harness 可有内部委派；跨 Session 另需协调 | Activities/Child Workflows 及持久汇总 |
| 成功标准 | Session idle 只是执行事实 | Workflow 也需 OMA 明确结果断言、回执和终态 |

Temporal Schedule 支持 overlap、catchup、backfill 和 pause-on-failure。暂停 Schedule 只影响未来触发，不停止已有 Workflow；应在 OMA UI 中清楚区分。[Schedule](https://docs.temporal.io/schedule)

## 3. 当前 OMA 已经走到了哪里

### 3.1 已有的基础比“Eval 的后台引擎”更广

代码 catalog 有七种允许启动的 workflow type：交付、请求履行、研究简报、研究计划、Evaluation Plan、Ask OMA Read、Restricted Agent Package Test。它明确是 **code-owned POC allow-list**，不能等同于用户可任意定义的自动化平台。[Catalog/types](../../packages/workflow-engine/src/types.ts)

- Evaluation Plan：逐 case/trial 创建 Session，运行断言，支持 human/hybrid review signal，汇总结果并清理 Run 管理的资源。[实现](../../apps/workflow-temporal-worker/src/workflows/evaluation-plan-workflow-v1.ts)
- Request Fulfillment：验证、计划及并行检查、带截止时间审批、履行、核验。[实现](../../apps/workflow-temporal-worker/src/workflows/request-fulfillment-workflow-v1.ts)
- Research Program：parent fan-out 到 child workflows 后汇总，已具备跨 Session 并行研究的形态。[实现](../../apps/workflow-temporal-worker/src/workflows/agent-research-program-workflow-v1.ts)
- Ask OMA：main-node 根据请求性质选择直接执行或 temporal_workflow；附件分析提供了分级执行的现有入口。[main-node](../../apps/main-node/src/index.ts)

主控制面使用独立 `workflow-engine` 契约与 `workflow-temporal-adapter`；独立 Worker 注册 Workflow/Activity，通过 OMA API 创建/观察 Session、写投影，不直接读写平台数据库。Console 通过 OMA API 工作。这个责任划分已经记录于 [CONTEXT.md](../../CONTEXT.md)，值得沿用。

**Eval 也不是全量只剩 Temporal。** 当前路由在具备 temporal input 且配置 WorkflowEngine 时选择 Temporal；legacy eval tick 对 `execution_engine=temporal` 的 Run 明确跳过，其余仍走旧 runner。应描述为“已存在 Temporal-backed Eval 路径，保留 legacy 路径”。[Eval launch](../../packages/http-routes/src/evals/index.ts)、[tick](../../packages/evals-runner/src/tick.ts)

### 3.2 已有可靠性机制不能被忽略

`runAgentStep` 使用稳定的 Run/step/logical attempt 创建键与消息事件 ID；Activity heartbeat 保存已观察的 Session event sequence。这允许重试复用执行事实。generic Workflow 首次解析出的 Agent ID 会写入 Temporal history，后续 Worker 配置修改不重新绑定该 Run。[Activities](../../apps/workflow-temporal-worker/src/activities/oma-session-activities.ts)

但需要区分：**固定 Agent ID ≠ 固定 Agent version ≠ 固定整个 Agent Deployment。** 通用 OmaClient 当前创建 Session 只提交 Agent ID，没有显式 version。每个 Session 自身固定配置，不能据此推导多个 Session 使用同一冻结部署。[OmaClient](../../apps/workflow-temporal-worker/src/oma/oma-client.ts)

## 4. 推荐的架构与绑定深度

```mermaid
flowchart TD
  U[用户：描述目标 / 看试跑 / 反馈 / 启用] --> O[OMA 控制面\n身份、Package、Agent Deployment、Policy、Evidence]
  T[定时 / 事件 / 手工触发] --> G[OMA 授权及去重入口]
  O --> G
  G --> W[Temporal 业务 Workflow\n顺序、并行、等待、重试、超时]
  W --> S[OMA Session / Harness\n调查、推理、产出动作建议]
  W --> A[OMA 受管业务动作\n授权、幂等、执行、核对回执]
  S --> D[Sandbox / MCP / Files / Memory]
  A --> E[Slack / Atlas / 企业系统]
  W --> P[OMA Run 状态投影与证据引用]
  P --> U
```

图中受管业务动作、统一触发契约是建议建设的边界，不表示当前已全部存在。Temporal Worker 与 OMA sandbox worker 是不同进程和责任：前者执行编排及 Activities，后者运行 Agent 的执行环境。

### 4.1 哪些应深度集成

| OMA 领域 | 建议绑定深度 | 原因与边界 |
|---|---|---|
| Eval / 发布前候选评估 | 高，优先做成熟 | 长执行、多 Trial、等待人工评审、清理；合格判定仍归 Assurance Policy |
| 复杂 Agent automation | 高 | 跨 Session、系统和时间的业务生命周期是 Temporal 的核心价值 |
| 审批与回调 | 高 | durable wait；OMA 校验身份、scope、artifact digest 后再发消息 |
| 关键外部动作 | 高，但以 OMA 动作契约封装 | 需要独立重试/核对/补偿；不能让整段 Agent 隐式重复写操作 |
| Builder 的长构建闭环 | 按需高 | 多候选、多轮评估、预算及审批；短小草稿编辑不必工作流化 |
| Agent 可调用的确定性业务能力 | 契约级集成 | 用 Workflow Capability/Capability Binding 暴露，Agent 调用业务操作，provider 可是 Temporal 或其他实现 |
| 环境构建/长迁移/记忆整理流水线 | 个案选择 | 确有多阶段恢复和人工门槛时收益较大；不因“后台任务”三个字全部迁移 |

Signal 适合异步通知，Update 可在需要处理确认和返回值时使用，Query 用于读取工作流状态。消息接口不是授权系统；前端按钮不能直连 Temporal 作为权限捷径。[TypeScript message passing](https://docs.temporal.io/develop/typescript/workflows/message-passing)

### 4.2 哪些保持 OMA 自有边界

- **Agent、Skill、Model、MCP、Vault、Environment、Memory**：OMA 管定义、授权、版本及生命周期；Temporal 调用能力 API。
- **Session/Harness**：先保持现有推理与工具循环。跨 Session 业务步骤先获得 durable 语义，再按实际故障需要决定是否把模型/工具调用进一步拆为 Activities。
- **评估规则与证据**：Temporal 能证明步骤发生过，不能替代业务正确性评估、独立裁判或外部核验。
- **轻量 retention/CRUD/短对话**：保持直接执行或内置 scheduler，避免新增 Worker/History/部署复杂度。
- **企业系统连接**：MCP/connector 提供访问能力，Workflow 提供过程控制；Temporal 不替代 Slack App、Atlas MCP 或企业事件总线。

当前 CONTEXT 已定义 provider-independent 的 Workflow Capability 与 NiFi Orchestration Provider 术语。Temporal 可成为默认的长流程编排实现；专业数据流仍可由合适的 provider 执行。不要为了统一引擎而强迫所有能力改写。[既有领域契约](../../CONTEXT.md)

这是一种有明确偏好的架构：现在优先做好 Temporal，而不是同时建设许多可互换引擎。产品 API 和数据模型不用暴露 task queue、Temporal Run ID、Signal 名称等基础设施细节；运维详情可提供关联信息。

## 5. 两个方向的自动化，比单纯定时启动更重要

### 5.1 Temporal 编排 Agent

例：Atlas 客户风险监测 → Agent 调查异常 → 提议措施 → 按现有授权自动处理或等待审批 → 写入系统 → 核实结果 → 跟踪关闭。

Agent 负责证据和判断，流程负责允许哪些状态迁移、何时等待和停止。探索性工作可由 Agent 提议下一步，但执行前要经过 schema、权限、预算和终止条件校验。Durable Workflow 不要求所有业务分支都预先展开为僵硬 DAG；可以执行有边界的动态计划。

### 5.2 Agent 调用 durable 业务能力

例：用户让 Agent 发起一个资产 onboarding。Agent 不必在单次对话里维持数天；它调用 OMA 的 `start_onboarding` 能力，获得 Run 引用。流程后台继续、向用户请求必要信息，用户以后仍能查询进度。

这里必须防止循环等待：父 Workflow 调用的 Agent 又等待同一个父 Run 完成。工具契约应区分“受理并返回引用”和“等待某一步结果”，对子流程的等待关系、取消归属和预算做限制。

### 5.3 构建闭环与生产闭环互相连接，但独立运行

```text
描述需求 → 草稿 → 探索试跑与反馈 → 明确可验收要求
         → 冻结候选 → 正式 Eval → 发布/启用
生产运行 → 结果与失败证据 → Improvement Proposal → 新候选
```

构建流程不长期充当所有生产运行的父容器；每次业务运行有独立终态。生产反馈可启动受治理的改进流程，不能直接修改在用 Agent。

“分析 OMA 实现 Agent 自动化案例”的近期讨论强调：用户可能不知道什么算合格，应该先看一次尝试再反馈。因此第一版不强制完整 Blueprint 或通用工作流设计器；用户主要看到“描述目标、测试草稿、查看结果、启用”。探索反馈形成标准，正式 Eval 才验证冻结候选。既有授权覆盖的行为自动推进，审批只在相应政策要求时出现。

## 6. 真正决定可靠性的产品契约

### 6.1 业务成功、引擎完成、对话结束是不同事实

至少分开记录：

| 事实 | 例子 |
|---|---|
| 执行结果 | Workflow 正常返回，还是基础设施失败 |
| 业务结果 | 风险报告合格、来源缺失、审批拒绝、无变化、交付未知 |
| 验证情况 | 已查到 provider receipt，还是仅 Agent 自述完成 |

Temporal Schedule 的 pause-on-failure 看的是 Workflow failure/timeout。若 Workflow 正常返回 `{ verdict: 'failed' }`，它不自动成为引擎失败；OMA 要明确业务失败触发的暂停/升级政策。Eval 的“评估执行完成但候选不合格”也应允许独立表达。[Schedule policy](https://docs.temporal.io/schedule)、[Evaluation workflow](../../apps/workflow-temporal-worker/src/workflows/evaluation-plan-workflow-v1.ts)

### 6.2 外部动作必须允许 UNKNOWN

Temporal 会避免因 replay 重新执行已记录完成的 Activity；但“外部已成功、Activity 结果未上报”仍可能触发重试。因此不能承诺任意 Slack/MCP 操作 exactly-once。[Activity idempotency](https://docs.temporal.io/activity-definition)

建议对关键动作保存稳定 operation ID、参数 digest、授权范围、业务状态、provider 幂等键和回执。状态可有 prepared/executing/confirmed/unknown/reconciled；UNKNOWN 先核对，不盲重发。若目的系统既无幂等能力也无可查询回执，就要接受自动恢复能力的边界。补偿是另一项受授权业务操作，不是数据库式回滚。

### 6.3 三类事实各有所有者

| 事实 | 所有者 |
|---|---|
| Workflow history、timer、Activity retry、Signal 处理 | Temporal |
| 身份/授权、定义版本、Session log、artifact、业务动作账本、评估与审计 | OMA |
| 真实写入/发送是否发生、业务状态是否改变 | 外部系统回执与核验 |

OMA 的 Run projection 用于产品查询，不能另造一套 workflow 引擎，也不能永久依赖 Worker 恰好成功推送最后一次状态。应有可重试投影、修复/对账机制，分别报告观察时间与运行事实。[现有 adapter](../../packages/workflow-temporal-adapter/src/temporal-workflow-engine.ts)、[Temporal Event History](https://docs.temporal.io/encyclopedia/event-history)

## 7. 从现有 POC 到生产能力，优先补哪些缺口

下面是基于当前源码的设计审查，不是经过现场故障复现的缺陷报告。

1. **跨 Session 固定 Deployment。** 当前 generic Agent ID 绑定不够；新 Run 固定定义 revision、Agent version/skill versions、环境/权限和资源选择。已有 Eval snapshot 与实际 Trial 配置一致性需按发布前设计补齐。
2. **启动及控制面双写恢复。** adapter 先创建 SQL projection，再调用 Temporal，再完成幂等记录；应验收每个间隙的崩溃恢复，尤其“Temporal 已启动但客户端超时”。不能只把 SQL 标 failed 就断言外部流程未开始。describe(refresh) 当前主要刷新 Run ID，不能当完整状态对账。[adapter](../../packages/workflow-temporal-adapter/src/temporal-workflow-engine.ts)
3. **恢复的是完整结果，而不只是 SSE cursor。** Activity heartbeat 记录 lastObservedSeq，输出/事件在 Activity 内存累积；需验证重试后能从 Session log 重建已观察的证据和多轮执行位置，不能把“能重连”当“证据必然完整”。[Activities](../../apps/workflow-temporal-worker/src/activities/oma-session-activities.ts)、[client](../../apps/workflow-temporal-worker/src/oma/oma-client.ts)
4. **取消协议。** 当前 route 已遍历关联 Session 发 interrupt；adapter 在取消请求被接受后立即投影 cancelled。这是已有机制，但仍需处理取消与晚到 Session 创建、Activity 完成的竞争，区分 cancellation requested 与 execution stopped，才能对“停止”作准确承诺。[route](../../apps/main-node/src/routes/workflow-runs.ts)
5. **审批契约统一。** 请求履行已有超时；delivery 与 evaluation review 当前 condition 没有同等期限。需按业务配置截止时间、版本绑定、拒绝/过期/撤销行为；不是所有流程都强制增加审批。
6. **部署和长历史治理。** Worker.create 当前没有 Worker Deployment Versioning 配置；在 worker/adapter 路径未见 ScheduleClient、Continue-As-New 或 replay test 实现。应按实际长流程补上，不把“可恢复”当成“任意升级都安全”。[Worker](../../apps/workflow-temporal-worker/src/worker.ts)
7. **隔离和容量。** 当前 Worker 以部署级 API key 和 Environment 配置访问 OMA；tenantId 是数据，不能自动成为身份切换。为每个部署验证 tenant/应用身份边界、并发额度、模型预算和审计关联。

测试应分两套：Agent 业务效果 Eval，以及流程可靠性验收。Temporal SDK 提供 mock Activities、time-skipping 和 replay testing；它们能验证审批超时与部署兼容，不能替代 Agent 效果评估。[TypeScript testing](https://docs.temporal.io/develop/typescript/best-practices/testing-suite)

建议验收清单：相同定时 occurrence 双触发；外部发送成功后断网；Session 完成后杀 Activity Worker；审批重复/过期与超时竞争；取消与 Session 创建竞争；Temporal 成功/SQL 提交失败；旧 Worker history 在新版本回放；长流程换代；来源缺失不推进 cursor；预算用尽能停止且有可解释结果。

## 8. 触发迁移：先贯通，再更换定时器

**第一阶段：保留现有 scheduler，让复杂任务目标走 WorkflowEngine.start。** 这样不用同时更换定时管理与执行机制。一次运行带统一 trigger 信息和业务去重键；普通“定时一次对话”仍可走现有 Session 路径。

**第二阶段：确有需求时，把业务 schedule 托管给 Temporal Schedule。** 显式定义 overlap、catchup、暂停、补跑及手动触发语义；不要双引擎同时触发同一任务。停机补跑前必须考虑数据时效性与通知积压。

这一步需要桥接设计：当前 adapter.start 先创建 OMA Run，再传给 Workflow。Temporal Schedule 直启现有 Workflow 会绕过 OMA Run 创建。可由平台受管 bootstrap Workflow/Activity 幂等注册 OMA Run，再运行和关联业务流程；需要让身份、occurrence、授权、审计和投影完整进入这条路径。bootstrap 自身完成不等于业务完成，也要定义 overlap 覆盖的实际生命周期。

Schedule occurrence key 只能解决同一个定时事件的重复。若定时、人工和 webhook 同时修改同一实体，还需共享业务 key、CAS/串行协调或 Entity Workflow；Schedule overlap 不能充当全局业务锁。[Schedule](https://docs.temporal.io/schedule)

## 9. Temporal 生态如何帮助 OMA 成熟

配套研究逐项核验了状态及来源；此处按 OMA 收益排序，具体部署仍需匹配 Server/SDK 兼容条件。

| 优先级 | 能力/生态 | 对 OMA 的价值 | 采用边界 |
|---|---|---|---|
| P0 | TypeScript testing、time-skipping、history replay | 将恢复、超时、升级兼容纳入发布门槛 | 独立于 Agent quality Eval |
| P0 | Worker Versioning + 部署治理 | 长运行与新代码并存，减少升级破坏 | 不会自动固定 Agent 配置版本 |
| P0 | metrics、OpenTelemetry、Prometheus/Grafana、Temporal UI | 发现排队、重试风暴、Worker 不可用与投影漂移 | Console 仍提供业务视图；运营 UI 权限隔离 |
| P0 | Payload Codec / 加密与外置大对象 | 减少 prompt、PII、附件进入 history 的风险 | 大对象放 OMA store；索引字段单独做数据最小化 |
| P1 | Schedules、Signals/Updates、Child/Entity Workflow | 将定时 Agent 扩展为业务过程 | 实现统一业务契约与去重后采用 |
| P1 | Worker tuning、Task Queue 隔离、fairness/priority | 防止 Eval 大批次挤占业务任务 | Priority/Fairness 已 GA，仍须匹配 Server/SDK；不能替代租户 quota 和 token budget |
| P2 | OpenAI Agents / Pydantic AI / Vercel AI SDK 等集成 | 学习细粒度 durable agent loop；外部 Agent runtime 接入选项 | OMA 已有 Harness，先试点，不直接重写 |
| P2 | Nexus | 多团队/Namespace 的 durable 服务组合 | 需要明确跨边界服务契约时再引入；不替代 MCP |
| 按部署选择 | Self-hosted 运维、Helm、Cloud | 完善容量、备份、升级、灾备；Cloud 可减少 Server 运维 | on-prem 为当前基线，不假设迁移 Cloud |

特别核验到：OpenAI Agents SDK 的 Python 集成已有 GA 公告；TypeScript 对应页面仍标 Pre-release；Vercel AI SDK 集成标 Public Preview。不能把“有官方集成”统一理解成同等成熟。采用任一种都不会自动补齐 OMA 的 Vault、Sandbox、MCP policy 和评估契约。来源与细节见[生态报告](temporal-ecosystem-for-oma-2026-10-15.md)。

Worker Versioning、Kubernetes Worker Controller、Task Queue Priority/Fairness 均已有 GA 发布记录。OMA 当前以 systemd 部署独立 Worker，近期先采用版本部署纪律和测试；只有采用 Kubernetes 后，才需要引入 Worker Controller，不能为了使用运维组件反过来强制迁移部署平台。[Versioning GA](https://temporal.io/changelog/worker-versioning-continue-as-new-worker-controller)、[Controller GA](https://temporal.io/changelog/temporal-worker-controller-ga)、[Fairness](https://docs.temporal.io/develop/task-queue-priority-fairness)

**最有价值的生态投入近期很可能是测试、版本化、可观测性与安全运维，而不是增加新的 Agent 框架。** 这是对 OMA 当前基础的取舍建议，而非对外部框架能力的否定。

## 10. 推荐实施顺序与决策点

1. **沿已有主线完成“测试草稿”。** Package 保存当前理解与不确定项；冻结 Candidate，复用 Temporal Eval，展示通过/失败/未验证的业务证据。先证明冻结对象就是执行对象。
2. **把现有 Temporal 路径做成生产基础。** 优先恢复证据、启动对账、取消闭环、Worker 升级与隔离。可以与第一步按依赖推进，不必先停下产品交付做大重构。
3. **一个只读业务自动化模板。** Atlas → 调查/摘要 → Slack；以固定数据窗口、cursor、变化检测、交付回执检验实际价值。用户看到“启用每日简报”，后台接统一 Run。
4. **一个受控写入模板。** Atlas 异常 → 调查建议 → 按授权执行/审批 → 幂等写入 → 核验 → 结束/升级，验证 UNKNOWN 与补偿路径。
5. **再扩展为可配置 Automation。** 从少数受管模板及 versioned specification 开始，由 Builder 帮助选择与填写；是否需要 Temporal Schedule、Entity Workflow 或多 provider，由实际案例决定。暂不开放任意生成 Workflow 代码的发布执行面。

每个阶段都以实际业务结果与故障验收通过为出口，不以“新增一个 Temporal API”作为完成标准。无需先把全部平台任务迁移，也不需要先建设通用工作流设计器。

建议的长期定位表述：**OMA 帮助企业构建、验证并运营 Agent 驱动的业务自动化；Temporal 为其中的长运行、多步骤过程提供持久化执行基础。**
