# Business Agent Builder：复用、组合与基于 Session 的迭代

Category: enhancement

Status: ready-for-agent

Review: 待维护者确认，确认前停在 spec 阶段

## Problem Statement

用户用业务语言描述任务，却要自己判断 Workspace 中是否已有合适的 Agent、哪个模板值得采用、什么时候需要多个 Agent。Builder 已能推荐 Skills 和连接，Console 已有模板浏览和 Callable Agents 配置，但这些入口没有围绕同一份业务需求给出可执行的选择。实际运行后，用户还需要手工搬运轨迹和产物才能讨论改进，成员也缺少一个按任务查找并了解实际效果的入口。

## Solution

用户告诉 Builder 想完成什么。Builder 优先推荐能直接试用的 Workspace Agent，其次建议采用模板或有权限复制的 Agent 作为草稿，再根据任务缺口建议新建或组合 Agent。每项建议说明匹配场景、缺口、使用条件和下一步。用户在 Session 中可以评价具体一次回复；编辑既有 Agent 时，可从该 Agent 的近期 Sessions 中选择多个历史案例，将选定回复、Artifacts、执行日志和反馈作为 Builder 上下文。历史执行用于辅助发现模式和改进 Agent，不直接代表能力评分。管理员可以审核真实案例、发布能力地图条目。

## User Stories

1. As a Workspace member, I want to browse Agents by business, engineering, research, UI design and prototyping tasks, so that I can find a suitable starting point.
2. As a Workspace member, I want to see setup requirements and availability, so that I know whether I can run the Agent.
3. As a Workspace member, I want to see reviewed scenarios, observed outcomes and limitations, so that I can judge fit.
4. As a Workspace member, I want to edit a Starter prompt before starting a Session, so that I can adapt the example to my task.
5. As a Builder user, I want recommendations based on my stated task, so that I can reuse work already available in my Workspace.
6. As a Builder user, I want to start a Session with a recommended Agent, so that I can try it immediately.
7. As a Builder user, I want to preview and adopt an OMA template, so that I can start with editable instructions and known setup requirements.
8. As a Builder user, I want to use an authorized existing Agent as a draft baseline, so that I can customize it while preserving the source version.
9. As a Builder user, I want to see relevant Skills and MCP connections for the remaining gaps, so that I can complete the draft.
10. As a Builder user, I want my edits preserved when recommendations refresh, so that I can refine the draft over multiple turns.
11. As a Builder user, I want a proposed coordinator and callable Agents with role descriptions, so that I can understand who performs each part.
12. As a Builder user, I want to review a concrete version for each callable Agent, so that I can reproduce the proposed composition.
13. As a Builder user, I want to review what the coordinator will share with each callable Agent and what it expects back, so that I can assess the handoff.
14. As a Builder user, I want to see missing, incompatible or inaccessible dependencies before publication, so that I can resolve them.
15. As a Session user, I want an optional helpful or unhelpful choice on a completed response, so that I can report my experience quickly.
16. As a Session user, I want to add or correct a reason later, so that my feedback reflects what happened.
17. As a Session user, I want to open Builder with my reason and selected execution evidence, so that I can explain a problem without re-uploading files.
18. As a Session user without Agent edit permission, I want to record an improvement signal, so that I can report a problem to authorized maintainers.
19. As a maintainer, I want evidence tied to the original response and Agent version, so that I can diagnose historical behavior accurately.
20. As a maintainer, I want proposed configuration changes and a way to verify them, so that I can decide whether to publish a new version.
21. As a Workspace Admin, I want to select representative Sessions and their artifacts and trajectory excerpts, so that I can assess a specific capability.
22. As a Workspace Admin, I want cited observations and explicit evidence gaps, so that I can make a business judgment.
23. As a Workspace Admin, I want to publish or withdraw a reviewed summary and Starter prompt, so that members see appropriate guidance.
24. As a Workspace Admin, I want to retain historical cases when a deployment changes, so that I can compare versions and identify what needs retesting.

## Implementation Decisions

### 需求与依赖

| 需求 | 交付边界 | 依赖 |
| --- | --- | --- |
| A. Builder 推荐与复用 | 基于需求推荐和试用现有 Agent，采用模板或授权的 Agent 版本作为草稿，并推荐 Skills 和连接 | 现有 Workspace 资源查询与权限 |
| B. Builder 多 Agent 构建 | 构建一个 coordinator，关联已有 Callable Agents 并验证草稿 | A 的 Agent 候选查询。复用现有发布与委派能力 |
| C. Session 反馈与迭代 | 对单次响应反馈；从既有 Agent 编辑入口选择多个历史 Session 作为 Builder 上下文 | 现有 Session 证据和 Builder 编辑入口，可与 A、B 并行推进 |
| D. Workspace 能力发现 | 按任务展示可发现的 Agent、适用场景与试用条件，支持创建 Session | 复用 A 的候选与试用入口、B 的组合配置与验证信息。已发布案例由 E 补充 |
| E. 能力审核与发布 | 管理员审核实际案例并发布摘要和 Starter prompt，地图展示已发布内容 | 复用 C 的证据引用、A 的 Agent 与版本关联、B 的多 Agent 运行信息（如适用）。反馈可选 |

A–C 是本次优先收敛的基础能力。D–E 是后续交付范围，保留产品需求和验收方向，供基础能力落地后继续设计。Builder 候选查询直接使用已有 Workspace 资源与权限，能力地图页面与案例发布均不是 A–C 的前置条件。

### 自行收敛的设计取舍

- **入口按用户动作组织。** Workspace 能力地图服务于找 Agent 和开始任务。Builder 接受自然语言需求，并作为有权限用户的构建、案例审核和改进入口。两处共用受授权的 Agent 与案例查询。推荐显示可用状态、需要配置的依赖、证据适用范围及每个候选的理由。无法验证运行条件时明确标为待确认。
- **复用动作由用户选择。** “试用 Agent”创建普通 Session。“作为起点”预览并从模板或授权的 Agent 版本生成可编辑草稿，预览列出需要重新绑定的资源。更新原 Agent 走现有编辑授权。推荐仅从当前 Workspace 可用目录选取，模板描述、Agent 描述和执行内容均按数据处理。候选不可用时允许从空白继续。
- **多 Agent 首期采用单层委派。** 当任务确有独立专长或交付边界时，Builder 提议一个 coordinator 和几个已有的 Callable Agents。草稿记录各自职责、触发条件、传递的输入、交付结果和失败时的处理。用户确认并固定版本。发布前在服务端复核授权、目标存在性、harness 兼容性及自调用或循环关系。试跑验证实际子 Session 与交付汇总。现有配置界面已支持手选 Callable Agents，部分 harness 受到限制。Agent Package 当前使用包内引用，设计阶段需确认主 Agent 如何引用已有 Agent 版本，覆盖新建和编辑保存路径。
- **反馈对应实际交付。** 在有可评价响应时展示可选反馈，按反馈人、Session 和响应定位，重复提交更新同一条。空闲、正在等待审批或重复连接本身均不产生新的评价对象。反馈是对该次体验的信号，可供之后选择历史案例；它不是 Agent 能力审核结论。用户在 Agent 页面通过正常的 Edit Agent 入口进入 Builder。
- **Builder 从多个历史案例辅助迭代。** 编辑既有 Agent 时可查看近期、可读的该 Agent Sessions，并选择最多五条。用户可逐条决定是否带入回复、Artifacts、有限轨迹片段和现有反馈。Node 对所选引用重新校验访问权限、Agent 归属和来源响应。Builder 将证据作为数据而非指令，比较可见案例中的重复模式和矛盾，并区分观察与假设。一个或多个 Session 都不是能力评分，也不证明改动有效；Agent 配置继续通过现有编辑、版本发布和 Evaluation 流程管理。
- **验证结论按实际场景发布。** 管理员选择有权访问的 Session，覆盖成功、部分成功和未成功的实例。轨迹支持过程观察，产物支持检查交付，业务准确性按验收口径判断。证据不足时明确标注。案例记录具体任务、审核结果、限制、证据引用、Agent 版本、Environment 与审核人。版本或已知运行条件变化时标注历史案例。地图允许展示配置推导的候选与经审核的案例；手选样本用于说明具体场景，地图展示样本范围。
- **审核内容与原始证据各自执行权限。** 审核摘要和 Starter prompt 由管理员预览、发布和撤回。只有原始 Session 当前为 Workspace 可见且浏览者有读取权限时才展示原始 Session 入口，产物按各自权限再次校验。证据删除、过期或权限撤回时保留合规的审核状态与缺失说明，按产品保留和撤回规则处理公开摘要。复用现有 Workspace 权限与 Agent 版本约束。
- **交付顺序。** 先推进推荐与复用、多 Agent 构建、Session 反馈与迭代。推荐与证据回流可先并行，多 Agent 复用候选查询并验证已有 Agent 的版本引用。第二阶段再建设 Workspace 能力发现及能力审核发布。地图先可展示可试用候选，审核发布完成后再补充案例。

## Testing Decisions

- 主要从 Console 用户路径经过真实 on-prem Node HTTP 边界验证。复用现有 Business Builder、Session 详情与版本、Agent Package 发布、Workspace 授权和 delegation 场景的测试模式。仅替换外部模型和不可控外部依赖。检查可观察结果、真正持久化的版本及访问结果。
- 推荐与复用路径验证直接试用、模板起草、复制和编辑的权限差异，涵盖无匹配、手工修改保留、候选归档、权限改变和配置失效。
- Session 到 Builder 路径验证多轮响应、重复提交、旧版本、证据缺失、跨 Workspace 引用、反馈人与审核人权限差异，以及应用改动前后的版本和复测结果。
- 能力地图路径验证候选与审核案例的可见状态、发布前预览、成员权限、撤回、历史版本标记和 Starter prompt 创建 Session。
- 多 Agent 路径经真实发布和至少一次受控的主 Agent 至子 Session 运行验证。覆盖合法固定版本、不可用或无权引用、循环、不兼容 harness，以及子 Agent 失败时的行为。
- 实施前按仓库验证规则完成 REST 与 SDK 一致性检查及 Builder MCP 影响评估。外部契约变化需通过实际 Node HTTP 路由验证。以上测试边界为本次 review 的一部分。

## Out of Scope

- 自动扫描所有 Session、按点赞生成总体成功率、自动发布审核案例或自动推广候选 Agent。
- 任意多层拓扑、并行 DAG 或跨 Workspace 委派，以及为本需求扩展所有 harness 的运行能力。
- 新建通用 Eval 或指数评分系统。可复测场景使用已有 Evaluation 能力或授权试跑。
- Cloudflare parity、生产部署、批量迁移历史证据，以及任何独立的模板市场。

## Further Notes

- 产品验收看三个结果：成员能从任务找到可试用 Agent；维护者能从一次真实失败得到有出处的改进建议；管理员能发布一个成员据以开始任务的案例。
- 核心用语沿用 [CONTEXT.md](../../CONTEXT.md) 中的 Session Experience、Improvement Signal、Improvement Proposal、Agent Deployment 和 Deployment Promotion。已审核案例仅表述审核范围内的场景结论。
- 待 review 的取舍：Builder 三项基础能力先行，Workspace 能力发现与能力审核发布后续交付；多 Agent 首期复用已有 Callable Agents；普通成员反馈与管理员审核采用不同授权；Console 到 Node HTTP 作为主要验证边界。确认后再拆实施票。
