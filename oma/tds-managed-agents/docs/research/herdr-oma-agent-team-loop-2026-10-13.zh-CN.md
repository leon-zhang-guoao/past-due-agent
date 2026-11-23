# Herdr 与 OMA：远程 Linux VM 上的 AI 团队迭代闭环

日期：2026-10-13。范围：源码与官方文档调研、OMA 本地实现对照、接入建议；本次没有安装 Herdr、连接 VM 或执行部署。

Herdr 源码基线：`241b99cd397bb642eaabcfee1647bcecffb26be1`，Cargo 版本 `0.9.3`。OMA 基线：`bf0f94c5295c2bc243e419713ccc136f461da47d` 加当前工作区；工作区已有其他任务改动，本文不改变它们。上游细节见 [源码调研](./herdr-upstream-analysis-2026-10-13.md)。以下对实现的判断仅覆盖检查过的路径，不代表当前部署已经验证。

## 判断

**Herdr 是值得试用的远程 coding agent 团队运行层和运维观察入口；闭环的持久状态、部署门禁和验收事实应由 OMA 持有。**

它解决了终端生命周期、SSH 断线、多个 CLI agent 的组织与状态观察，也提供 CLI/socket 控制、agent 间提示和 worktree 管理。它不自带完整的 intent 版本、发布事务、确定性测试门禁和验收失败回流模型。[Herdr 官方介绍](https://github.com/herdrdev/herdr)、[自动化接口](https://herdr.dev/docs/agent-automation/)、[Socket API](https://herdr.dev/docs/socket-api/)。

对 OMA 的收益分三层：

1. **立即可用的工具**：在测试 VM 上同时观察 coding、诊断、测试、部署终端；SSH 断线后重连；使用 worktree 分开代码修改；人在异常时接管。
2. **OMA Agents 可用的能力**：通过受控的本地 adapter 或 MCP service 启动 CLI worker、提交任务、查询状态、收集结果。Herdr 本身提供 socket API，不应直接称为 OMA 已接入的 MCP server。
3. **可借鉴的平台设计**：主动生命周期上报、恢复命令、工作区身份、状态序号、可重连的快照；把执行状态与需要人工处理的 attention 分开。

不建议让 OMA 的核心 Session 状态依赖终端屏幕，也不建议用 Herdr 替换 Sandbox/Environment 隔离能力。

## Herdr 实际提供什么

| 能力 | 对本需求的用处 | 边界 |
|---|---|---|
| Rust 后台 server、PTY、headless 控制 | 长任务不依赖 SSH 前台连接 | VM 重启后原进程消失；恢复会话不等于恢复执行事务 |
| named sessions、SSH remote、多机视图 | 按项目/运行组织 VM 工作，便于接管 | named session 不是租户或安全隔离边界 |
| CLI/socket、spawn/prompt/wait | 主管 agent 可以协调 CLI workers | wait 判定不是某个具体 task/turn 的验收结果 |
| Git worktree | 多个 coding worker 分开修改 | 不隔离数据库、端口、Docker 或主机权限；合并仍需 owner |
| working/blocked/idle | 判断是否忙、是否需要协助 | 某些 agent 使用屏幕检测；idle/done 不等于成功 |
| plugin 和 custom agent reports | 可制作 OMA adapter 与观察工具 | plugin 按当前用户执行代码，不能作为 sandbox |
| native session resume | 恢复支持的 agent 会话 | 要检查精确版本、agent 原生恢复和副作用 reconciliation |

依据：[远程访问](https://herdr.dev/docs/persistence-remote/)、[集成说明](https://herdr.dev/docs/integrations/)、[恢复语义](https://herdr.dev/docs/session-state/)、[自定义 agent 上报](https://herdr.dev/docs/add-herdr-support/)、[固定源码树](https://github.com/herdrdev/herdr/tree/241b99cd397bb642eaabcfee1647bcecffb26be1)。

两个特别容易误判的点：

- `agent prompt --wait` 不跟踪单个 turn。如果目标 agent 正在执行旧任务，新 prompt 的 wait 可能被旧 turn 的结束满足。应由 OMA adapter 串行投递，绑定 `task_id/attempt`，再检查对应结果和证据。
- 官网恢复说明仍描述 client attach 提供终端上下文；master 和 `v0.9.3` release 源码（`7b116c05bfda646af39d2524c54e70c751f57ee8`）均已有 headless pending-agent resume 路径及测试。因此 v0.9.3 的自动恢复不强制客户端 attach，但这只恢复符合条件的 agent 会话，不恢复旧进程或保证任务完成。PoC 应固定 binary/commit，并实际测试 reboot 后无人 attach 的恢复。证据与源码定位见 [上游分析](./herdr-upstream-analysis-2026-10-13.md)。

## OMA 已有基础与实际缺口

| OMA 当前实现 | 能复用什么 | 与完整闭环的差距 |
|---|---|---|
| Temporal agent delivery workflow | 持久阶段编排、并行 activities、session 关联 | 当前是 planner→research/risk→approval→executor→reviewer；没有 coding/build/deploy/E2E/revise 的显式循环 |
| request fulfillment workflow | 验证请求、计划、批准、执行、验证 | 主要检查 agent JSON verdict；仍需独立机器测试和版本证据 |
| evaluation plan workflow | 冻结 plan revision/digest、case/trial、sandbox command 断言 | 可做验收子流程，但不自动提供部署与修复回流；空断言不能证明行为正确 |
| CLI bridge daemon + ACP runtime | 远程 runtime 控制、session/turn 事件、Linux systemd 服务 | ACP child 使用 stdin/stdout pipes；不是 Herdr interactive PTY 的即插即用替代 |
| Remote sandbox worker / OpenSandbox | 工程与验证环境的执行基础 | Herdr 不替代隔离；external worker 的 session outputs 当前标为 unsupported，报告回收需打通 |
| outcome supervisor | 单 session 的 verifier→needs_revision→重跑，有最大轮次 | 检查到 CF SessionDO 接入；不能直接推定 Node/ACP/Herdr 路径有相同行为，也不是跨阶段发布流程 |

源码依据：

- [agent-delivery-workflow-v1.ts](../../apps/workflow-temporal-worker/src/workflows/agent-delivery-workflow-v1.ts)、[request-fulfillment-workflow-v1.ts](../../apps/workflow-temporal-worker/src/workflows/request-fulfillment-workflow-v1.ts)。
- [evaluation-plan-workflow-v1.ts](../../apps/workflow-temporal-worker/src/workflows/evaluation-plan-workflow-v1.ts)、[evaluation-assertions.ts](../../apps/workflow-temporal-worker/src/workflows/evaluation-assertions.ts)。
- [oma-session-activities.ts](../../apps/workflow-temporal-worker/src/activities/oma-session-activities.ts)：当前 workflow type 绑定一个 agentId，不意味着 planner/executor/reviewer 已是分别绑定、权限独立的 agents。
- [session-manager.ts](../../packages/cli/src/bridge/lib/session-manager.ts)、[service-templates.ts](../../packages/cli/src/bridge/lib/service-templates.ts)、[NodeSpawner](../../packages/acp-runtime/src/spawners/node.ts)、[ACP runtime](../../packages/acp-runtime/src/runtime.ts)：runtime 注释明确尚未实现通用 crash restart policy。
- [runtime-adapter.ts](../../apps/sandbox-worker/src/runtime-adapter.ts)、[capabilities.ts](../../apps/sandbox-worker/src/capabilities.ts)、[local-subprocess.ts](../../packages/sandbox/src/adapters/local-subprocess.ts)：local subprocess 明确没有进程隔离。
- [outcome-supervisor.ts](../../apps/agent/src/runtime/outcome-supervisor.ts)、[session-do.ts](../../apps/agent/src/runtime/session-do.ts)。

## 推荐架构

以下是建议设计，**不是现成功能**。

```mermaid
flowchart TD
    I[Intent revision + acceptance criteria] --> W[OMA / Temporal iteration workflow]
    W --> P[Planner agent]
    P --> C[Coding agent: branch / worktree]
    C --> B[Build + unit / integration gates]
    B --> D[Deployment activity: immutable artifact]
    D --> T[Independent QA agent + deterministic tests]
    T --> V[Intent verifier]
    V -->|满足冻结验收条件| A[Accepted + evidence]
    V -->|实现缺陷| C
    V -->|目标缺口或矛盾| N[Proposed intent revision]
    N -->|授权规则内采纳新版本| I
    W -. optional runtime adapter .-> H[Herdr CLI workers on Linux VM]
    H -. observation / human takeover .-> O[SSH terminal]
```

OMA/Temporal 持有流程事实；agents 决定计划、实施和诊断；build/deploy/test activities 执行已定义的动作并返回证据。Herdr 在 CLI worker 路径下负责终端，不充当整体 workflow 的事实库。

### VM 布局

单 VM 的第一版可以划分三个执行范围：

- runner：OMA worker/bridge、可选 Herdr server、每 task 独立 worktree、构建缓存。
- 被测应用：每 run 独立 Compose project 或等效部署单元、端口、数据卷、测试数据库、合成数据。
- verification：工程 API 检查环境，以及 UI 必要时使用的浏览器验证环境。QA 接受准确的 deployment identity，针对本轮版本执行测试。

若被测对象就是 OMA，控制流程和保存证据的 OMA/Temporal 必须与待升级的 OMA 实例分开。可以起步于同 VM 的独立实例/volume，后续再拆 VM；否则 agent 把被测控制面部署坏后，负责修复的协调器也一起失效。

VM 服务由 systemd/容器运行时管理，而非放在需要 SSH 存活的 shell 里。Herdr 不应成为唯一的任务登记或报告保存位置。部署账号和 coding/QA 账号按角色划分；共享一个有 Docker host 权限的用户不等于角色已隔离。

### 两条接入路径

**路径 A：优先推荐，OMA 原生闭环，Herdr 可选。** 复用 OMA bridge/ACP 或现有 sandbox worker 执行，Herdr 用于交互式诊断 worker、日志、运维接管。这条路径直接使用结构化 session/turn 数据；不需要为了后台运行而额外引入 Herdr。

**路径 B：验证 Herdr 的价值，OMA 编排 + Herdr CLI team。** 在 VM 增加一个受控 adapter，面向 OMA 暴露 worker 启动、任务投递、状态查询、结果回收和取消。API 名称与合约需自行定义；不是已有 OMA/Herdr 功能。使用 Herdr socket 创建 interactive panes，外部 agent 通过任务协议完成工作。adapter 持久保存 OMA session ↔ worker ↔ pane ↔ task 的关联，并在重连后核对实际状态。

不要把 `herdr spawn codex` 当作 ACP child spawn 的无改动替代；PTY 的交互文本无法直接成为 ACP JSON-RPC。也不要让 ACP 和 Herdr 同时拥有同一 child 的输入。若只把 bridge daemon 放入一个 Herdr pane，看到的是 daemon 的输出，不是自动获得每个 ACP child 的交互界面。

对原生 OMA agent，可通过独立 observer 将 OMA 生命周期投影为 Herdr 的 report-agent 状态。一个 pane 承载多个并发 session 时不能无损映射；应明确它显示 worker 汇总还是单 session。

## 闭环必须补的合约

1. **Intent**：`intent_id/revision`、目标、验收条件、允许修改范围、预算、停止规则。失败不得通过自动删弱断言变成通过。
2. **Iteration/task**：`run_id/iteration/task_id/attempt`、角色对应的 agent version、skill versions、执行环境 identity、输入输出关联。一个 worker 同时只接一个有明确身份的 task，或者有真正的队列协议。
3. **代码与构建**：base SHA、candidate SHA、lockfile、build artifact digest；coding worker 完成提交，integration owner 控制合并与同一环境的部署锁。
4. **部署**：预期/实际 artifact digest、deployment id、health observation、幂等键、失败后的 rollback/reconcile。Temporal 重试会重放 Activity 调用，外部动作必须做到可查询和幂等，不能仅凭自然语言“已部署”。
5. **验证**：测试命令、退出码、测试数量、失败与 flaky、JUnit/JSON/trace/screenshots、被测 endpoint 和部署身份、证据 hash。先机器断言，再由 agent 对照业务意图解释结果。
6. **反馈分类**：代码缺陷→fix；环境故障→infra repair；测试故障→修测试并重跑；意图不完整→提出新 revision。保留旧 revision 的失败证据。
7. **结束语义**：accepted / failed / blocked / budget_exhausted / cancelled；限制轮次、总耗时、模型成本和重复失败次数。runner/VM 重启必须核对 Git、部署与报告，而不是无条件再执行一次部署。

任务结果即使采用 JSON 文件或 HTTP callback，也需要 adapter 校验 schema、身份与关联，并由 runner 独立读取提交、退出码和报告。agent 自报 `passed` 只是一项声明。

“完全由 agents 主导”可以通过预先授予测试环境内的操作范围实现，不必每轮人工点确认。现有 workflow 的 approval gate 应按环境策略设计调整，不能简单照搬成每轮必需人工批准。改变目标/放宽验收、突破预算或扩大执行范围要遵循初始授权；授权不覆盖时以 blocked 结束。

## 建议 PoC 与采用标准

第一版固定一个 repo、一个 remote Linux VM、一个测试应用、一个 intent，用 Planner、Coder、QA 三个角色；部署先采用确定性 activity，不必增加一个可以任意改环境的 DevOps agent。Herdr 和现有 ACP 路径尽量使用同样的目标与验收条件，以便比较实际收益。

验收至少覆盖：

| 场景 | 合格结果 |
|---|---|
| 正常 feature/bugfix | 生成 commit→构建→部署对应 artifact→独立验收→accepted，证据可从 OMA 取回 |
| 注入功能缺陷 | QA 失败→回流 Coder→新 commit→重新部署测试，验收条件保持原 revision |
| SSH 断开 | worker 继续执行，重连能核对 task 与结果 |
| runner / VM 重启 | 无人 attach 可恢复或明确失败；已部署动作不重复，旧 attempt 不误报成功 |
| build 成功但 deploy/health 失败 | 保留原运行版本或完成受控回滚，状态不显示 accepted |
| 旧 turn 结束、新 task 尚未执行 | 不因 idle/wait 返回而把新 task 判为完成 |
| 多 worker 修改冲突 | 分开的 worktree、显式集成和重跑；共享环境部署串行 |
| intent 矛盾或预算耗尽 | 给出证据和停止状态，不通过修改 rubric 无限循环 |

记录有效闭环完成率、人工接管次数、误判成功次数、恢复耗时、每轮成本与证据覆盖率。首先要求误判成功为零，再评估 Herdr 是否明显降低接管成本。

**采用决策：** 如果主要收益是交互式 CLI 团队和远程观察，采用 Herdr 作为可选 execution backend/ops console。若工作主要经 ACP/API 无人值守执行，优先补 OMA workflow 和证据链，Herdr 可延后。Apache-2.0 允许按许可证要求使用和集成；0.x 阶段应固定版本并维护 adapter contract tests，不把最新 master 当稳定协议承诺。[许可证](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/LICENSE)。
