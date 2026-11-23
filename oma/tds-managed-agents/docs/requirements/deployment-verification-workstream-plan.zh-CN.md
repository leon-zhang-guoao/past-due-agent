# 本地开发 → 远端 TEST 验证闭环：非 Operator 工作流实施计划

状态：2026-10-19 设计及计划评审版。本文只安排部署验证场景侧工作；通用 Operator MCP 的设计与开发由独立任务负责。首个项目为 REST API，桌面以 Win11 Cursor 为主，另有 OpenCode/Codex；代码托管为 Bitbucket Data Center 10.2.7，现有 Jenkins，Cursor 执行 TEST 部署脚本。用户确认服务器端 `oma-verification` 已部署并运行良好；项目级验收链路尚未实测。

## 目标、边界与共享契约

目标是让已授权的桌面 coding agent 在同一工作上下文中提交**真实已部署候选**、经通用 Operator MCP 启动验证、等待和读取可信结果；失败时拿到可供诊断的修复任务，产生新提交和新 TEST 部署，再验证；通过后停止自动迭代并交人工 double review。首版不要求 OMA 主动唤醒已关闭的 IDE，也不让测试通过自动部署 PROD。

场景身份、结果和停止规则以[部署验证 v1 契约](./deployment-verification-contract-v1.zh-CN.md)为准。Operator 是通用 Session 协作入口，不接收项目专用 `verify_deployment` MCP tool；场景逻辑位于 Verification Agent/Skill 和 OMA 场景服务。`eval_run_id` 保持 Agent 评测语义，部署验证使用独立 `verification_run_id`；Trajectory 只供受控事件证据引用。

项目 repo、TEST 部署脚本和验收项**无需在当前设计阶段提供**。OMA 先实现通用[Verification Profile 自服务配置](./verification-profile-self-service.zh-CN.md)；项目团队在首次触发前起草、校验、review 并发布真实 Profile。部署回执仍由每次实际部署产生。

两个任务并行时，当前任务只编辑本文件、部署验证契约和将来场景专有实现；独立 Operator 任务负责通用 MCP、Session 协作和通用结果读取。共享接口改动须先同步契约并复核，避免两边同时编辑同一模块。编码前各自检查工作区，保留其它已有未提交修改。

## 每项任务的顺序门禁

每项执行任务都经过：**设计产物 → 可执行实施计划 → review 记录与修订 → 开发/配置 → 验收证据**。Review 必须核对现有代码、权限与失败路径；不能只审文字格式。设计已通过 review 的独立部分可以实施；依赖别的任务接口的部分须等待该接口冻结，不因为其余部分可并行而越过门禁。涉及真实 VM、Bitbucket 状态写入或 Agent 发布时，先完成本地实现和可审阅配置，再按已有授权与运行约束执行。

## 工作包和依赖顺序

| 顺序 | 工作包与当前负责面 | 可与 Operator 并行的产物 | 开始执行的依赖 | 完成判据 |
|---|---|---|---|---|
| A | 通用 Operator MCP；独立 session | 该 session 自行设计、计划、review | 无 | Agent/Session 操作、按来源执行取结果、有界等待、鉴权及恢复可用；至少一个非验证 Agent 也能使用 |
| B | 本 session：部署回执与 Profile 自服务 | 通用 schema、draft/validate/review/publish、目标身份观察规则、首条 REST 检查类型 | 实现通用配置能力不需实际项目资料；首次真实触发前需项目方发布 Profile | 项目方可自服务发布获授权的固定 revision；部署脚本输出机器可读 receipt，目标观察与部署身份一致 |
| C | 本 session：Verification Agent/Skill 和结果投影设计 | 冻结 JSON、检查映射、证据引用、修复任务与 Skill 推荐策略；review 现有 OMA event/Skill 能力 | A 的 result/execution 关联接口冻结后才能接通 | Agent 通过固定 Skill 使用 `oma-verification`；服务端从工具事件校验结果并持久化，同一数据可供 Operator 授权读取 |
| D | 本 session：单次 Verification Run 场景实现 | 可先设计数据模型、状态机、幂等与重试规则 | A 的通用接口可用；B 的 Profile 发布/解析能力可用；C 的设计 review 通过 | 真失败→`needs_revision`、通过→`passed`；缺证据/错目标/工具故障不会变绿；断线、重复请求和新部署覆盖均可恢复 |
| E | 本 session：Cursor 桌面闭环 | 可先设计 Win11 配置、关联状态和 Hook 限制，审查 Cursor Hooks 当前版本 | A 与 D 可端到端读取；实际 Cursor/Operator MCP 可用 | 原 Cursor 对话完成一次失败→诊断修复→新部署→通过；预算耗尽/关闭时有人工接续说明；Hook 不被误当远端事件监听器 |
| F | 本 session：Jenkins/Bitbucket 与发布门禁 | 可先定义状态 key、身份和失败覆盖策略 | D/E 的部署身份与验收结果稳定；具备 Bitbucket/Jenkins 实际配置 | 指定 required build/status 只对当前候选生效；旧绿灯不能覆盖重部署；仍要求人工 review/发布审批 |
| G | 扩展：Jira、outbound webhook、大文件 evidence、UI/NiFi Profiles | 可研究通用适配模板 | 首条 REST 闭环稳定且出现明确需求 | 各自作为独立设计/计划/review/实施任务，不阻塞首条链路 |

**并行判断：** B 的通用 Profile 能力设计/实现、C 的 Skill/结果设计、D 的数据模型设计、E 的桌面规则设计，可以与 A 同步。D 的通用结果集成、E 的真实自动闭环和 F 的权威构建状态写入，按表中依赖执行。项目值由维护者首次触发前配置；示例 `orders-api` 不是必须预先提供的真实项目。

## 场景侧设计细则

**B：配置与部署事实。** 项目维护者在 setup 面发布不可变 Profile revision，选择已授权的仓库、目标、Environment、测试定义与凭据引用；变更后发布新 revision。在每次部署时，receipt 由 TEST 部署脚本在目标切换并观察后输出；至少包括 repo/commit、部署 ID、制品 digest、配置 revision、目标和观察值。OMA 只接受获授权的目标/Profile，按每次部署生成新 ID。同 SHA 的新部署也会使旧候选的结论失效。Jenkins 现有 build 继续做确定性代码检查；首版不用它取代 Cursor 执行的部署脚本。

**C/D：验证事实。** 已发布 Agent/Skill 固定测试定义与输出 schema，sandbox 跑验收脚本。场景服务按 Session 事件、工具退出码、冻结 Profile 和目标身份校验 Agent JSON，写入一次 run 的状态、逐项 check、证据引用、验收结论和修复任务。`status` 是执行进度，`verdict` 是验收结论；Trajectory 的 Session 成功、Eval Run 的分数都不直接决定部署是否通过。首版结果内联；无法容纳必需证据时 `inconclusive`，不假称已有文件报告。Temporal 若用于单次 run，只处理内部可靠编排；项目和 Operator 不需要其 ID/API。

**修复交接。** 只在 `needs_revision` 生成 coding-agent 可消费的任务，记录冻结检查引用、最小红灯信号、预期/实际、稳定且脱敏的证据引用、允许修改范围及重新验收条件。`kind=bug` 优先推荐 `diagnosing-bugs`；其它任务按适用性推荐已配置工程 Skill。桌面 Agent 先确认本机 Skill 可用，按其规则诊断，不把 Verification Agent 猜测的根因当事实。`infra_failed` 和 `inconclusive` 不自动派代码修复。

**E：桌面执行。** Cursor 当前轮次通过 Operator 的有界等待读取指定 message/execution；`stop` Hook 只在提前停止时做有限 follow-up，不依赖 outbound webhook。OpenCode/Codex 第一阶段同样通过 Operator 读取结果并由 Developer 接续，之后再适配各自自动化入口。每轮新 commit 和新 TEST 部署产生新 receipt/run；达到预算、权限变化、候选变化、环境故障或不确定结果即停止自动循环。

## 设计与计划 review 记录（本轮）

1. **身份混用风险：已修订。** `eval_run_id`、Session、Trajectory、workflow 和 deployment verification 各有边界；详细见 v1 契约。
2. **Agent 自述被当验收事实：已修订。** `passed` 需要冻结目标和逐项工具证据；服务端建立可信投影，原文仅审计。
3. **并行代码冲突：已设边界。** Operator 任务拥有通用接口与结果读取，当前任务拥有场景契约/实现；共享接口必须在集成前交叉 review。
4. **已有环境与旧文档不一致：已标注。** 用户确认当前服务器端 `oma-verification` 可运行；较早文档中的“尚未部署”只代表当时状态，不作为本轮前置任务。真实项目 API 链路仍须验收。
5. **桌面 Skill 不保证安装：已修订。** Verification Agent 推荐 Skill 名和理由；Cursor/OpenCode/Codex 本地检查并执行适用 Skill。无 Skill 时仍保留具体事实、重现入口和验收条件。
6. **外部系统提前绑定：已延后。** Jira、webhook、文件报告及 Bitbucket 权威状态回写均不挡首个 REST 闭环；后续按实际需求和权限独立 review。
7. **项目资料前置过早：已修订。** 当前无需索取真实 repo、脚本和验收项；先交付自服务 Profile 能力，项目维护者首次触发前配置、校验、review、发布。真实端到端验收仍需要实际项目值。

下一轮交叉 review 的输入是 Operator 任务最终的 message/execution/result/wait 契约，以及自服务 Profile/receipt 的版本与权限接口。真实项目资料由项目方在首次运行前配置；在没有已发布 Profile 和真实验收证据前，不宣称项目闭环已实现。
