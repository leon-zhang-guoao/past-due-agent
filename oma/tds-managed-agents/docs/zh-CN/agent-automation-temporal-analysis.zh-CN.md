# OMA Agent Automation：Claude Daily Brief 对照与 Temporal 路线分析

研究日期：2026-10-10。对象：OMA on-premise `apps/main-node`，当前工作区代码，包括已有未提交修改。本文是研究与设计建议，不是已部署能力验收，也不修改现有架构决策。

## 1. 判断

**OMA 具备做出同类自动简报的基础条件；目前的差距主要在自动化的配置闭环、业务状态和可靠交付，而不是缺少 GitHub。** Slack 与 Open Atlas 可以组成更贴近企业业务的来源组合。

**建议继续押注 Temporal，作为跨 Session 的业务流程执行层。** 当自动化涉及依赖失败、重试、人工审批、超时升级、多 Agent 协作和跨日跟踪时，这个模式能提供比本文参考模板更强的工程保证。对于每天一次、只读分析的简报，现有 scheduler 足以启动试点，没有必要先迁移整个平台。

这里的“更强”指可恢复、可治理、可验证的流程，不意味着摘要质量更好，也不能据此断言 Claude Managed Agents 的内部调度不可靠。文章没有公开其整个运行平台的实现。

## 2. 文章值得学习什么

文章的案例是按计划读取来源、判断变化、向 Slack 发送简报。核心设计是为每个来源保存读取位置，区分读取失败和无变化，发送前刷新事实，确认送达后才记录进度，并分开用户偏好与 Agent 状态。其价值在于把无人值守运行的失败模式写成了明确规则。[原文](https://claude.dev/blog/building-effective-agent-automations/)

参考代码还采用小幅重叠读取、稳定条目 ID、报告历史和发送前检查，避免重复与遗漏；不确定是否送达时保留状态。用户偏好只读，Agent 可以提出修改建议。[Agent 实现](https://github.com/anthropics/claude-quickstarts/blob/main/managed-agents/daily-brief/agents/daily-brief/agent.md)

值得注意的是，上述多项保障由 system prompt 指挥 Agent 执行。模板适合快速开始，但“要求模型遵守某个提交顺序”与“服务端强制某个提交顺序”有不同的可靠性边界。这是 OMA 可以改进的方向，而不是对参考实现平台内部机制的推断。

配置层也值得学习：Agent、Environment、Memory、Vault、schedule 和每次运行预算一起成为可部署配置；预算触达会暂停运行。[部署配置](https://github.com/anthropics/claude-quickstarts/blob/main/managed-agents/daily-brief/agents/daily-brief/deployment.md)

## 3. OMA 当前条件：能做，但不能把基础设施等同于完整产品

| 能力 | 当前仓库证据 | 对这个案例的判断 |
|---|---|---|
| Agent 创建与复用 | [Builder MCP README](../../apps/builder-mcp/README.md)、[工具注册](../../apps/builder-mcp/src/index.ts) | 能建 Skill、Agent Package、验证及发布正式 Agent；**不含 scheduling、runtime operations 或部署绑定** |
| 定时运行 | [Schedule Service](../../packages/agent-schedules/src/service.ts)、[数据契约](../../packages/agent-schedules/src/types.ts)、[Node launcher](../../apps/main-node/src/lib/node-agent-schedule-launcher.ts) | 支持 cron、时区、指定 Agent version、Environment、Vault、File/Memory；手动和定时均创建普通 Session |
| Slack 交互与输出 | [Node wiring](../../apps/main-node/src/index.ts)、[Slack config](../../packages/slack/src/config.ts)、[通知 worker](../../apps/main-node/src/lib/node-schedule-notifications.ts) | 有 Socket Mode、线程回复、schedule completion 的 Slack webhook 输出；**App 接入不自动等于定时 Agent 已获得历史读取工具或 token** |
| Open Atlas MCP | [Node MCP binding](../../apps/main-node/src/lib/node-mcp-binding.ts)、[已有适配设计](open-atlas-oma-managed-agent-adapter.zh-CN.md) | 可经 MCP 查询；现有设计明确 `execute_eql` 与 provenance。是否有可用增量字段、完整分页、变更事件，需要核查实际上游，不能由 MCP 接入本身推出 |
| 偏好与记忆 | [Schedule resources](../../packages/agent-schedules/src/types.ts)、[Remote memory mount](../../apps/main-node/src/lib/remote-sandbox-provider.ts)、[Sandbox orchestrator](../../packages/sandbox/src/orchestrator.ts) | 可以分两个 Store，绑定只读偏好与读写状态；挂载路径按 provider/环境变量发现。部分 provider 使用 chmod/同步而非不可绕过只读卷，隔离强度需实测 |
| 工具与身份限制 | [MCP binding](../../apps/main-node/src/lib/node-mcp-binding.ts)、[Resource Access](../../apps/main-node/src/lib/resource-access.ts)、[Vault forwarding](../../packages/vault-forward/src/index.ts) | 有工具允许/拒绝名单、资源绑定权限和凭证转发；需要针对无人值守用途配置最小身份与实际 execution-plane 网络限制 |
| 跨 Session durable orchestration | [Temporal adapter](../../packages/workflow-temporal-adapter/src/temporal-workflow-engine.ts)、[Worker workflows](../../apps/workflow-temporal-worker/src/workflows/index.ts) | 已有 eval 以外的研究、交付、请求履约、子 workflow 与审批模式；需正确部署 Temporal/Worker 并绑定 Agent |
| 每次自动化预算 | [Schedule type](../../packages/agent-schedules/src/types.ts)、[Workflow activity policy](../../apps/workflow-temporal-worker/src/workflows/oma-workflow-support.ts) | 未在所查 schedule 契约中发现类似 `max_list_cost` 的金额硬上限。超时、重试次数与 token 统计不能替代跨 Session 的总成本约束 |

关于 GitHub：仓库已有 `packages/github` 及 integrations CRUD wiring，因此“代码完全没有 GitHub”并不准确；但 credentials lookup 仍有返回空列表的路径，且没有检查实际 App 安装及部署。不能因此宣称当前 on-prem GitHub 已完整可用。这个案例不必等待它。

### 当前可靠性边界

1. **Scheduler 是启动器。** Node scheduler 使用 croner；AgentScheduleService 用 SQL lease 抢占到期计划。创建 Session 后即更新 `last_run_at` 和 `next_run_at`，没有等待业务完成。lease 不是覆盖整个 Session 的运行锁，所查实现未见整个 run 的 overlap 策略；Session 创建成功到 schedule 更新之间存在故障窗口，不能承诺一次 occurrence 恰好启动一次。恢复时按当前时间计算下次，不是逐个补跑所有错过的日期。[实现](../../packages/agent-schedules/src/service.ts)
2. **Session idle 不等于业务成功。** 当前 schedule notification 查询把 `session.status_idle` 映射为 success，没有进一步判断 `stop_reason`。等待工具确认、预算暂停或业务回答不合格，都应与“简报已验证、已送达”分开。[查询](../../apps/main-node/src/lib/notification-settings-store.ts)
3. **通知记录不等于可靠 outbox。** 当前 worker 用唯一记录 claim delivery，失败写 failed，然后标记 run notified；所查路径没有 failed 重投或 sending lease 恢复。外部发送成功、写 sent 前崩溃，以及 claim 后进程退出，都需要 reconciliation。[Worker](../../apps/main-node/src/lib/node-schedule-notifications.ts)、[存储](../../apps/main-node/src/lib/notification-settings-store.ts)
4. **完成通知与简报业务提交是两条边界。** Agent 最终回答由平台通知发送，并不意味着 Agent 可以先推进自己的 bookmark。要么把简报发布和进度提交纳入一个受控流程，要么明确试点暂时只生成待审草稿。Agent 自行发布后再开启包含全文的完成通知，也会造成两次输出。

以上是静态代码分析发现，不是已在生产观察到的事故；本次未部署、未发送 Slack 消息、未测试真实连接。

## 4. Slack + Open Atlas 应该做什么案例

建议首个案例是 **“业务风险简报”**：从指定 Slack 频道提取待决策事项，从 Open Atlas 查询企业定义的业务对象、指标与关系，识别需要负责人今天处理的变化，附来源证据，送到固定频道。

例如客户投诉关联未履约订单、关键项目依赖阻塞、风险指标持续超阈值。这里的实体和指标都是候选业务契约，需要由实际 Atlas schema 确认；不假定上游已经提供这些对象。

Graph 相对 GitHub 的潜力是跨对象关联和根因分析，但它不能天然替代事件源：

- 有稳定增量契约时，用 `(source, entity_id, revision)` 去重；游标采用上游保证的排序/分页语义，例如复合 `(updated_at, id)`，而不是简单取本次最大时间戳。
- 只有快照查询时，对**有边界且可完整读取**的对象集保存版本化快照，做字段差异和阈值判断。结果不完整时不能把缺失实体解释为删除，也不能假装知道期间的所有事件。
- 候选对象发送前重新查询，保留 `observed_at`、数据新鲜度和上游 source link。若业务要求强一致判断，进一步要求上游版本、快照或写入 CAS；一次 re-check 不能消除所有竞态。
- 把 `meta.unreached`、`empty_because` 等覆盖信息转成程序可判断的 incomplete/unavailable 状态，不让模型把查询空结果一律解释为业务平静。[Atlas provenance 设计](open-atlas-oma-managed-agent-adapter.zh-CN.md)

这能够展示 OMA 的企业价值：按业务关系找到重要变化，而不是仅把多个文本源重新汇总。

## 5. Temporal 应该放在哪一层

建议继续沿用 [CONTEXT.md](../../CONTEXT.md) 的边界：

- OMA control plane：身份、授权、配置与版本、Run 投影、审计、预算及产品界面。
- Temporal：步骤顺序、durable timer、审批等待、Activity retry、child workflow 和恢复。
- OMA Session：模型判断、工具执行、Sandbox、Vault、对话与工具事件。

**Agent 负责选择、解释和撰写；程序负责决定何时允许发送、何时推进状态。** LLM/MCP/Slack I/O 都放在 Activities 或其调用的 OMA Session 中，Workflow 只编排记录下来的结果。Temporal replay 重建控制流，并不会重新创造过去的模型推理。[Temporal 官方 Workflow 要求](https://docs.temporal.io/workflow-definition)、[Activity 执行语义](https://docs.temporal.io/activity-execution)

推荐的初始流程：

```mermaid
flowchart TD
  T[Schedule / Event / Manual] --> R[OMA 建立 Run 与稳定业务 key]
  R --> W[Temporal Automation Workflow]
  W --> P[读取并固定本次偏好与配置版本]
  P --> S[并行采集来源与覆盖状态]
  S --> A[OMA Agent Session 分析并输出结构化候选]
  A --> V[刷新事实并校验证据与输出限制]
  V --> G{需要业务审批?}
  G -->|是| H[等待审批或超时]
  G -->|否| O[持久化待发送内容]
  H -->|批准| O
  H -->|拒绝或过期| X[记录终止原因]
  O --> D[受控 Slack delivery Activity]
  D --> C{有确认回执?}
  C -->|是| K[事务提交报告历史与来源进度]
  C -->|不明确| Q[标记 delivery_unknown 并核对]
  K --> F[发布业务完成投影]
```

### 可以比参考模板更强的地方

| 场景 | OMA + Temporal 的建议 |
|---|---|
| Worker 或进程重启 | 从 history 恢复控制流；已完成 Activity 结果可复用，不必重新做整次分析 |
| 单个来源异常 | 各来源独立 timeout/retry，保留该来源进度；依据 coverage policy 生成部分简报或暂停 |
| 等待负责人审批 | durable condition + timer；审批经 OMA API 鉴权进入 Signal/Update，并绑定提案版本和有效期 |
| 同一计划重叠触发 | 配置 overlap/catchup 策略，并对实际共享 ledger/state 的手动运行、其他计划和事件触发实行统一串行化或 CAS |
| 多 Agent 阶段 | fan-out/fan-in；长业务阶段可用 child workflows；保留每个 Session 的独立轨迹 |
| 跨日业务闭环 | 每个客户风险/请求建立长生命周期 workflow，接收进展事件，等待、提醒、升级、关闭；日报只汇总其状态 |
| 可审计变更 | 固定本次配置和 Agent Deployment；新版本只影响未来 run，长 workflow 采用明确的升级策略 |

Temporal 官方支持 schedules 的 overlap/catchup 及 workflow messaging；具体政策必须由产品选择，不能依赖默认值。[Schedules](https://docs.temporal.io/schedule)、[Messaging](https://docs.temporal.io/develop/typescript/workflows/message-passing)

## 6. Temporal 不会自动解决的关键问题

### 外部副作用不能靠 retry 变成 exactly-once

Slack 已收消息，但网络断开，Activity 没得到回执：retry 可能再发一次。唯一 Run key 或 Activity key 只去重自己系统内的请求，不证明 Slack 只执行一次。

推荐服务端 delivery record：`prepared → sending → confirmed / unknown / failed`。先持久化最终内容和摘要 hash；稳定 key 包含 workspace、automation、logical occurrence、destination 与有意重发的 revision。确认时保存 channel/message ts。响应不明确时核对目的频道里的业务标识；未能可靠核对时保持 unknown，不能把盲重发称为 exactly-once。metadata 只用于关联，不自动构成 Slack 幂等契约。[Slack chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage/)

Slack webhook 一般不会在直接响应中返回 message ts；需要其他方式取得消息标识。它适合固定频道低成本试点，但严格可核对交付更适合受控 Web API publisher。[Slack incoming webhooks](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/)

确认回执后，用本地事务幂等提交 ledger、各来源 checkpoint 和 receipt。外部 Slack 与 OMA SQL 不共享事务；outbox + reconciliation 解决可恢复性，无法凭空获得分布式原子提交。[Temporal Activities](https://docs.temporal.io/activity-definition)

### Memory、业务状态、History 应有不同职责

建议将 checkpoint、ledger、delivery record 放在 OMA 结构化 SQL 存储中；偏好由用户治理，语义经验留 Memory Store；执行控制留 Temporal History。三者各有职责，不能复制三份互相竞争的业务状态。History 保存小型结构化结果、版本、hash 与 artifact reference，避免放大篇原始来源或 secrets。

### 预算和安全要在服务边界执行

一个 Run 多次 Session、Activity retry 和模型修复会产生累计成本。建议预算覆盖整个 Run，模型请求前预留费用、结束后结算，重试也计费；长期 waiting 不应烧模型预算。超过预算定义为明确业务状态，不能误判为完成或静默成功。

OMA 默认 Slack bot scope 包含 `chat:write.public`，用户 scope 也可能覆盖私有频道和 canvas 写入；不能直接复用这些广泛默认值作为简报的最小身份。[配置](../../packages/slack/src/config.ts) 只读分析 Session 不持有发送工具，由 control-plane publisher 固定目的地，能降低来源文本操纵发送目标的风险。Atlas 查询和变化判断同样需要工具名单及上游只读身份；仅靠 prompt 写“不要 mutation”不够。

## 7. 如何从当前实现演进

### 第一阶段：用现有能力验证价值

保留现有 scheduler，建立 Slack + Atlas 简报 Agent，绑定偏好与状态 Store、固定身份和来源范围。先 dry run，观察证据正确性、漏报/重复、耗时和实际模型成本。真实投递选择唯一出口，明确当前进度与发送尚未形成原子业务闭环。

若用现有 schedule notification 试点，优先覆盖业务终态判断、failed delivery 重投、sending 恢复和未知回执处理；不能因为有 delivery table 就直接当成可靠 outbox。

### 第二阶段：增加一个受控的 Temporal automation 模板

首先做 `business-brief-v1`：稳定 occurrence key、来源 adapter contract、结构化候选、typed coverage、刷新验证、delivery outbox、checkpoint commit、累计预算、业务 Run 状态。

**不要把全部 OMA Agent Loop 搬进 Workflow。** 复用现有 `runAgentStep` 与 Session API，但为这个 workflow 扩展所需的 Agent version、Vault/resource 等 binding 契约。当前 Activity 的 stable session key 和 message event ID 是很好的起点；它们不覆盖 Agent 内部任意外部写操作。[Activities](../../apps/workflow-temporal-worker/src/activities/oma-session-activities.ts)

调度迁移有两条可选路径，初期选一条：

1. 现有 OMA schedule trigger 通过稳定 key 启动 Temporal Run；无需立刻换 schedule 存储，但 occurrence 幂等和 overlap 仍需补齐。
2. Temporal Schedule 启动受控 workflow，再经 OMA API 注册逻辑 Run 和业务投影；不能绕过 OMA 权限、绑定与 Run 记录。当前 Temporal adapter 期待先在 OMA 建 Run，再启动 execution，需要显式设计 bootstrap bridge。[Adapter](../../packages/workflow-temporal-adapter/src/temporal-workflow-engine.ts)

迁移启用时停用旧触发器，避免两边同时跑。短期普通 schedule 与 durable automation 可以并存；长期由 OMA 统一产品表面，Temporal 负责需要的 execution policy。

### 第三阶段：从简报进入真正的业务自动化

最值得投入的下一步是“发现风险 → 收集证据 → 提出动作 → 人批准 → 执行 → 验证 → 持续跟踪”。可选场景包括客户升级处理、项目阻塞解除、数据质量修复、合规证据收集。事件驱动处理与周期简报分开：事件推进某个业务对象 workflow，简报周期汇总，不每早从零推理所有未结事项。

这比单纯新增更多连接器更能形成 OMA 的产品差异。

## 8. 对 Builder 与产品的启示

建议形成 **可版本化的 automation 配置**：Agent Package + 实际 Agent Deployment binding + workflow template/version + trigger + source contract + destination policy + state scope + budget + acceptance criteria。

Builder MCP 适合产生、验证 portable 定义；Environment、Vault、用户身份、destination 与 scheduler 激活留在 OMA operational configuration。后续可以增加受权限约束的部署 API/MCP，但不把 Builder MCP 默认开放给运行中的监控 Agent，也不让模型随意创建生产定时任务。

V1 优先使用 code-defined workflow 模板与 schema 参数化。自由文本可以生成待验证配置；直接允许 Agent 编写并热加载任意 Temporal Workflow 会引入 determinism、代码安全及版本兼容问题。

产品界面应直接展示：本次来源覆盖、结果新鲜度、待批准动作、发送是否确认、为何没有输出、下一步何时执行、实际成本。`Session` 页面解释模型过程，`Workflow Run` 页面解释业务进展，不以“模型停止了”充当“业务完成了”。

### 8.1 结合“设计 OMA 闭环 Builder Agent”的最新规划

补充来源：本地 chat **“设计 OMA 闭环 Builder Agent”**（`01a114c8-df42-7591-b49e-3a73489f1517`），已读取其用户需求与最终分析。该 chat 的最新结论修正了最初独立 Blueprint 的建议：**保留 Agent Package Draft 作为主载体，在 Package revision 内容纳 Blueprint 与 Agent Implementation；Eval、审阅和 Publication 作为关联证据。** 本文采用这一方向，但它仍是规划，不是已经落地的完整闭环。

先明确两个不同入口：内置 Builder Agent 是 Business Agent Builder 页面里的 Ask OMA 对话与构建助手；Builder MCP 是外部 Coding Agent 使用的创作入口。二者可以共享 Package 和构建契约，但当前 MCP 的工具清单不能代表内置 Builder 的全部能力或规划。[Package 类型](../../packages/agent-packages/src/types.ts)、[Business Builder UI](../../apps/console/src/pages/agents/AgentFormDialog.tsx)

据此，第 8 节的“automation 配置”不要求新增独立顶层 Blueprint。建议把它作为 Package revision 的可选、便携部分：

```text
Agent Package / Revision N
  ├─ Blueprint：业务目标、约束、异常、验收要求
  ├─ Agent Implementation：模型、指令、Skills、MCP、调用关系
  └─ Automation Specification（可选，建议新增）
       ├─ workflow 模板及版本、触发要求
       ├─ 来源与增量契约、目的地能力要求
       ├─ 审批、预算、恢复及并发策略
       └─ 故障场景与可验证终态

外部关联
  ├─ Candidate Agent Deployment + 实际测试绑定
  ├─ Capability Suite / Evaluation Run / Assurance Report
  ├─ Publication：正式 Agent 安装记录
  └─ Operational activation：真实来源、目的地、Vault、环境与触发器
```

Package 仍不承载 secrets 或真实 Vault/credential ID。来源身份和频道可用逻辑 slot 表达，部署时绑定真实资源；实测身份、权限和目的地的变化必须判断是否需要重新验收。Automation Specification 是未来 schema 扩展，当前 Package 类型并没有这些字段，不能仅往现有请求加字段就宣称支持。

**Temporal 可以服务两个独立闭环。**

| 闭环 | Builder / Agent 的工作 | Temporal 与 OMA 的工作 |
|---|---|---|
| 构建闭环 | 澄清需求、修订 Package、提出测试与改进方案 | 冻结候选版本、运行 Eval、等待反馈、记录修订与证据、限制迭代预算、处理发布审批 |
| 业务运行闭环 | 调查业务变化、提出处理动作、解释结果 | 定时/事件触发、重试、业务审批、受控外部动作、验证结果、提醒升级与结束 |

这两个闭环可复用身份、artifact、Run 投影和审批机制；不应该把同一个开发流程实例一直当作未来所有生产运行的容器。生产反馈产生 Improvement Signal/Proposal，再开启针对新 Package revision 的构建与评估流程。它不能静默修改当前生产 Agent。[现有术语与治理边界](../../CONTEXT.md)

用户原来的需求是“构建 → 测试验证 → 评估 → 改进 → 再测试 → 最终上线”。当前代码中 Package 的测试入口仍要求先存在该 revision 的 Publication，发布也读取当前 draft；因此下一阶段应优先补齐**未正式发布候选的测试能力、revision/digest 精确锁定、评估证据关联和受治理 promotion**，而不是只新增 schedule 工具。[Package routes](../../apps/main-node/src/routes/agent-packages.ts)

Publication 与 automation 激活也应分开：创建正式 Agent 不代表已获准按计划使用生产身份、读取业务数据并向真实频道发送。发布批准和运行激活批准各自绑定具体配置；当既有授权已覆盖该动作时，无需制造重复确认步骤。

对于 automation，验收需要覆盖两个层次：一是 Agent 是否找对风险、使用正确证据、抵抗来源注入；二是流程在重启、重复触发、回执丢失、审批超时、预算不足时是否正确恢复。通过模型行为 Eval 不能替代整个业务流程的可靠性验收。

建议调整落地优先级：**Package revision 承载业务与验收要求 → 发布前候选评估及证据锁定 → 一个受控 Temporal automation 模板 → Builder 引导部署和激活。** 这样内置 Builder 的闭环规划和 agent automation 成为同一产品路线上的连续能力。

## 9. 验收条件与最终建议

进入真实无人值守运行前，用故障注入验证：

1. 一个来源认证失败时，明确 coverage gap，且其 checkpoint 不推进。
2. 来源分页中断、相同 timestamp、迟到/乱序更新时，不凭部分结果推进过远。
3. Slack 发送后响应丢失时，进入 unknown 与核对路径，不盲重发。
4. 发送确认后本地提交失败时，可重试 commit，不能重发内容。
5. Worker 在采集、Agent 执行、发送、提交各阶段重启时恢复；证据和业务状态一致。
6. 定时、手动和事件同时触发时，对共享 state 不丢更新，不重复发布同一 edition。
7. 审批拒绝/过期、来源数据更新、配置版本改变时，不执行旧动作。
8. 预算触达及恶意来源文本时，不继续花费或越过 destination/tool 约束。

**推荐路线：现在做 Slack + Atlas 简报验证价值；用一个 Temporal 模板建立确定性的状态和交付边界；再扩展成事件驱动、需要审批、能跟踪业务结果的自动化。** 对 Temporal 的押注是合理的，但核心投资应放在业务契约、幂等副作用、身份治理和可验证终态上，而不只是更换 cron engine。

Temporal 官方资料与更详细的现有 workflow 边界，见配套研究：[Temporal foundations](../research/temporal-agent-automation-foundations-2026-10-10.md)。
