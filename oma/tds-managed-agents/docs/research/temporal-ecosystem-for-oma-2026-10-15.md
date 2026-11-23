# Temporal 生态对 OMA 的价值与采用边界

研究日期：2026-10-15。仅采用 Temporal、Pydantic 官方文档、官方发布记录与项目；本次联网核验。本文补充 [已有基础研究](./temporal-agent-automation-foundations-2026-10-10.md)，重点是生态、成熟度与平台运维，不重复其仓库实现分析。下文“建议”均为面向 OMA 的设计推论，不能视为 OMA 已实现或 Temporal 对业务效果的保证。

## 核心判断

Temporal 最有价值的生态并非再提供一套 Agent Builder，而是把 OMA 的自动化提升为可部署、可排障、可隔离、可恢复的产品能力。优先采用 Worker Versioning、可靠性测试、监控、多租户资源治理；Agent 框架集成作为可选 Harness 研究。已有 OMA Session/Harness 能力不需要为采用 Temporal 重写。

官方 Durable AI 定位包含长期 Agent、处理流水线与审批等待；Cookbook 是模式和示例集合，证明可行性，不能直接作为完整生产平台。[Durable AI](https://docs.temporal.io/ai)、[AI Cookbook](https://docs.temporal.io/ai/cookbook)

## 1. Agent 框架生态：存在，但成熟度与架构代价不同

| 生态项 | 核验结果与状态 | 对 OMA 的意义与采用建议 |
|---|---|---|
| OpenAI Agents SDK / Python | 官方宣布基础集成于 2026-03-23 GA；当前文档使用独立包 `temporalio-openai-agents`。Agent loop 在 Workflow，模型请求在 Activity；提供 Activity-backed tools、nested agents 与 MCP proxy。[GA 公告](https://temporal.io/blog/announcing-openai-agents-sdk-integration)、[集成文档](https://docs.temporal.io/develop/python/integrations/openai-agents) | 可用于独立 Python durable-agent Harness/服务的验证；它不是把现有 OMA Session 包成 Activity 的同一设计，需要重新映射事件、取消、资源、审批与版本契约。 |
| OpenAI Agents SDK / TypeScript | 官方文档真实存在，明确 **Pre-release**；使用 `@temporalio/openai-agents` 及 `/workflow` 导入路径。[文档](https://docs.temporal.io/develop/typescript/integrations/openai-agents) | 可做实验，不能把 Python GA 推导为 TS 也 GA，或据此承诺替换现有 Harness。 |
| Vercel AI SDK / TypeScript | `@temporalio/ai-sdk`，明确 **Public Preview**；模型调用包装为 Activity，工具中的 I/O 仍需 Activity/Child Workflow，提供 MCP client。[文档](https://docs.temporal.io/develop/typescript/integrations/ai-sdk) | 与 TS 技术栈相近，适合小型对照实验：Session 级恢复与每次 model/tool 级恢复的成本、延迟、history 增长、开发复杂度。 |
| Pydantic AI / Python | 上游正式文档提供 Temporal 集成，当前推荐 `TemporalDurability` capability；旧 `TemporalAgent` 已 deprecated，计划 v3 删除。文档未在本次核验处给出独立 Temporal 集成的 GA 标签。[上游文档](https://pydantic.dev/docs/ai/capabilities/durable_execution/temporal/) | 适合结构化 Agent 输出与 Python 业务流程实验；应按确切版本试验，避免照抄旧 wrapper API。不要将“正式文档存在”表述为独立集成 GA 保证。 |
| 其他框架、模型网关与 Agent 观测 | 官方目录列出 Google ADK、LangGraph、Strands、Mastra、OpenRouter、Braintrust、Langfuse、LangSmith、Laminar 等；目录包含插件、第三方集成及 sample pattern，并非统一维护级别。[总目录](https://docs.temporal.io/integrations)、[Python 目录说明](https://docs.temporal.io/develop/python/integrations) | 先按 OMA 现有模型、观测后端选型；不应因被列入目录就增加运行时依赖。每项分别核验版本、维护者、许可证与兼容矩阵。 |

两个边界尤为重要。第一，官方 Python MCP 文档明确：durability 不延伸到独立运行的 MCP Server；代理只是把操作变成 Activity。MCP factory 参数会进入 history，秘密应在 Worker 侧解析。第二，基础集成 GA 不代表全部子功能 GA：其 OpenTelemetry 接入当前另标 **Public Preview**。[Python 集成边界](https://docs.temporal.io/develop/python/integrations/openai-agents)

流式输出也不能自动替代 OMA 的持久 Session event log。Vercel 集成的 Workflow 内流在 Activity 完成后重建，实时 delta 通过外部订阅；示例明确 Workflow 完成时内存 stream log 被丢弃。Pydantic 上游还说明 Activity retry 会产生重复 model events，订阅与 Workflow 生命周期相关。[Vercel 流式语义](https://docs.temporal.io/develop/typescript/integrations/ai-sdk)、[Pydantic 流式限制](https://pydantic.dev/docs/ai/capabilities/durable_execution/temporal/)

## 2. 自动化与平台成熟：优先采用的能力

### 触发、消息与长期等待

Schedule 支持 overlap、补跑窗口、暂停、人工 trigger/backfill；Signal 提供异步业务消息，Update 可返回接受/拒绝与处理结果。这些是构建审批、外部回调、人工纠偏的基本积木，不包含 OMA 的用户鉴权与业务授权。[Schedule](https://docs.temporal.io/schedule)、[Message passing](https://docs.temporal.io/develop/typescript/workflows/message-passing)

建议 OMA 的 cron、webhook、用户手动入口都归一到 versioned Automation Definition / Run，再调用受管 Workflow。审批的身份、参数摘要、授权范围、有效期留在 OMA；Temporal 接收验证后的命令。Schedule 迁移不能绕过 OMA Run 注册、tenant、幂等与审计，相关仓库边界见基础研究。

### 安全部署与测试

Worker Versioning 于 **2026-03-30 GA**；支持按 Worker Deployment Version 路由、渐进放量与回退。Pinned Workflow 固定版本，Auto-Upgrade 仍要求手动维护 replay safety。Kubernetes Worker Controller 于 **2026-05-04 GA**，可管理新旧 Worker 版本、路由与退役。[Worker Versioning 发布](https://temporal.io/changelog/worker-versioning-continue-as-new-worker-controller)、[版本行为](https://docs.temporal.io/worker-versioning)、[Controller 发布](https://temporal.io/changelog/temporal-worker-controller-ga)

建议先为现有 Eval 和业务 Workflow 引入版本部署与退役策略，再扩大 automation。至少冻结四个独立维度：Automation Definition revision、Agent version、具体 skill versions、Worker Deployment Version。代码版本固定不代表模型、Prompt、MCP 工具或外部政策固定；长期 Pinned 还意味着旧 Worker 需要继续可用。

官方 TS 测试支持时间跳跃及 history replay，并建议在 CI 重放具有代表性的运行 history。[Testing](https://docs.temporal.io/develop/typescript/best-practices/testing-suite)

建议把审批超时、重试、取消传播、Continue-As-New、部署兼容与业务输出评估分开验收。Replay 检验历史兼容，不能验证新的 LLM 输出质量，更不能替代外部副作用的重复执行实验。Eval 可以同时衡量 Agent 质量和 automation 故障恢复，但这是两组指标。

### 观测与排障

Temporal SDK 提供 metrics/tracing/logging，Cloud 有 OpenMetrics 与多种外部后端集成。[TS Observability](https://docs.temporal.io/develop/typescript/platform/observability)、[观测集成目录](https://docs.temporal.io/integrations)

建议用同一组 `tenantId / automationRunId / workflowId / sessionId / operationId` 贯穿 OMA、Temporal、模型与外部操作追踪；dashboard 同时展示排队时间、Schedule-to-Start、Activity retry、Worker backlog、审批等待时长、Agent token/cost 与业务验收。Temporal UI 面向运维，OMA Console 面向业务用户。

Visibility 是**最终一致的搜索索引**，Count 为近似值；不能用“List 查不到”判断某业务操作未发生。当前 Cloud 对 Visibility read 的可用性目标为 99.5% SLO，且不纳入 SLA；具体 Execution 应使用直接 Describe 等读取。[Visibility](https://docs.temporal.io/visibility)

建议保留 OMA 的租户权限、业务状态投影与审计事实，Visibility 用于运维筛选和交叉定位；不把它替换成业务事务数据库或实时配额判断来源。

## 3. 多租户、成本与资源治理

Task Queue Priority & Fairness 于 **2026-05-05 GA**。可以给实时交互与批量 Eval 分优先级，并按 tenant fairness key 分配任务；fairness 只在单个 Task Queue partition 生效，不感知已派发到 Worker 的执行，也不保证版本迁移之间公平。[发布记录](https://temporal.io/changelog/product-area/server)、[机制与限制](https://docs.temporal.io/develop/task-queue-priority-fairness)

建议首先按交互、Eval、后台流水线分 Task Queue / Worker 池；对共享池补 tenant fairness。它解决调度竞争，不能代替租户鉴权、模型 token 预算、外部 API quota 或同一业务实体的锁。Worker dispatch 次数公平也不等于 LLM 成本公平。

当前 Cloud 限额包含：单次 payload 最大 2 MB；history 上限 51,200 events 或 50 MB，10,240 events / 10 MB 告警；单次 Execution 最多接收 10,000 Signals，最多 10 个 in-flight Updates / 2,000 total Updates。Namespace 默认 APS floor 为 500，可随容量模式变化。数值应在上线前重新核验，不能用每秒 Run 数等同 APS。[Cloud limits](https://docs.temporal.io/evaluate/cloud/limits)

建议大附件、完整对话、研究证据放 OMA artifact store，Temporal 传引用与 digest；长期 entity/automation 用 Continue-As-New，批量 Eval 有界 fan-out，预算按模型、工具与租户单独核算。当前 Cloud Namespace 默认数量为 10 且可增额，不能先假定能为无限租户创建独立 Namespace。[Cloud limits](https://docs.temporal.io/evaluate/cloud/limits)

隔离策略建议：环境和信任域优先划 Namespace；一般 SaaS tenant 继续由 OMA 控制面强制授权并结合共享池公平性；强隔离客户按需要分 Namespace / Worker / 网络与凭据。Task Queue 命名、Workflow ID 前缀、Search Attributes 本身都不构成业务权限机制。

## 4. Cloud、自托管与安全边界

Temporal Cloud 托管的是协调服务；标准部署仍由客户运行 Workflow/Activity Worker。自托管需自行负责数据库、Visibility、监控、升级、加密和高可用。[Production deployment](https://docs.temporal.io/production-deployment)、[Self-hosted guide](https://docs.temporal.io/self-hosted-guide)

对 OMA on-premise，推荐继续保留部署配置与业务 API 的适配边界：同一 Workflow contract 支持客户自托管或 Cloud，而 Console / SDK 不暴露 Temporal 内部细节。部署选型应按客户数据驻留、运维能力、连通性和成本决定，不强迫产品概念全盘依赖 Cloud 专属功能。

自托管的 Service `authorizer` 默认空值会允许所有请求，Web UI 登录配置也不等同于 Service 授权；“装好开源服务”不能直接视为企业安全部署。[Service authorization](https://docs.temporal.io/references/service-configuration)、[Web UI authentication](https://docs.temporal.io/references/web-ui-environment-variables)

Payload Codec 可在客户控制的 Client/Worker 侧加密载荷，Codec Server 为 UI/CLI 受控解码，Temporal Service 保存的 payload 仍为密文。[Codecs and Encryption](https://docs.temporal.io/production-deployment/data-encryption)

建议任何 Vault secret 都留在 OMA 受控凭据路径或 Worker 的安全解析路径，不进入 Workflow input、Signal、Activity argument、Search Attribute、错误详情和普通日志。Codec 是数据保护补充，不能替代 OMA Vault 与外部调用授权；调试工具与 Codec Server 也须纳入访问治理。

## 5. 跨团队生态与未来扩展

Nexus 基础能力已于 **2025-03-03 GA**，可在隔离 Namespaces 间暴露 typed durable Operations；每个团队可独立实现服务，调用方无需知道内部 Task Queue。请求交付仍为 at-least-once；取消、终止和补偿需按业务语义设计。[GA 记录](https://temporal.io/changelog/replay-2025-product-announcements)、[Nexus](https://docs.temporal.io/nexus)、[Operations 边界](https://docs.temporal.io/nexus/operations)

建议当 Eval、研究、数据处理成为独立团队或独立部署的受管服务时，评估 Nexus；单一 OMA 控制面内部的几个 Workflow 不必提前引入。Nexus 面向 Temporal 应用边界，MCP 面向工具协议，两者各有用途；跨企业访问还需独立的身份、合同、网络和业务授权。

仍需隔离看待的新能力：Cloud Projects 为 Pre-release；External Storage 在 2026-05-14 进入 Public Preview；Lambda Serverless Workers 在 2026-08-03 进入 Public Preview，Cloud Run 在 2026-10-05 进入 Public Preview；Bedrock AgentCore Workers 为 Pre-release。不能把这些都归入稳定的基础部署承诺。[官方 Changelog](https://temporal.io/changelog)

建议：External Storage 可研究 claim-check，但 OMA 当前可先用自己的 artifact references；Serverless Workers 留待部署成本研究，不能替代 OMA 的 sandbox lifecycle。官方 Code Exchange、Cookbook、Learn Temporal 与最佳实践知识库适合沉淀团队的 Workflow 标准和故障演练，不作为支持或 SLA 保证。[Best practices](https://docs.temporal.io/best-practices)、[Cookbook](https://docs.temporal.io/ai/cookbook)

## 6. 推荐顺序

1. **现在：** 为现有 Temporal Workflow 建立 Worker Versioning、replay CI、故障恢复验收、关联观测和受限任务池；补齐 Run 版本冻结、取消传播与副作用幂等协议。
2. **随后：** 一个跨 Session、含审批和外部回调的 automation vertical slice；在同一 Run 契约上整合 schedule/manual/event 入口，测量恢复、成本与操作者体验。
3. **有业务压力后：** fairness / tenant quota、Namespace 隔离分层、Nexus 跨团队服务契约。
4. **实验轨道：** Python OpenAI Agents / Pydantic、TS Vercel 与 TS OpenAI integrations，比较细粒度 durable agent 与现有 Session Activity 的实际收益；预览功能独立开关与版本锁定。

采用 Temporal 的收益应表述为“已记录步骤可恢复、可重试、可等待、可观察”；不能表述为“Agent 必然完成业务”“MCP exactly-once”“自动拥有企业治理”或“部署后不用维护”。这些仍依赖 OMA 的运行契约、授权、数据模型、动作协议与运营能力。
