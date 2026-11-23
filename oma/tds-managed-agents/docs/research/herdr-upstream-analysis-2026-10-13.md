# Herdr 对 OMA 远程 Linux AI 团队迭代环境的适用性

研究日期：2026-10-13。只做 upstream 文档与源码核对，未安装、运行或部署 Herdr，未修改 OMA 实现。

## 版本与结论

固定研究 master：[`241b99cd397bb642eaabcfee1647bcecffb26be1`](https://github.com/herdrdev/herdr/tree/241b99cd397bb642eaabcfee1647bcecffb26be1)，提交时间 2026-10-13 04:25:38 +0300。另核对已发布 [`v0.9.3`](https://github.com/herdrdev/herdr/releases/tag/v0.9.3)，对应 commit [`7b116c05bfda646af39d2524c54e70c751f57ee8`](https://github.com/herdrdev/herdr/tree/7b116c05bfda646af39d2524c54e70c751f57ee8)。master 的 Cargo.toml 同样写 0.9.3，但这不代表它与发布二进制完全相同。Apache-2.0 许可，适合做可选集成及商业平台实验；接口、恢复及权限语义仍应固定 release 测试。[Cargo.toml](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/Cargo.toml)、[LICENSE](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/LICENSE)

**Herdr 适合充当 remote Linux VM 上“AI 编码 CLI 团队的常驻终端运行层与人工接管界面”，不能单独交付 intent → coding → deploy → verify → new intent 的可靠闭环。** OMA 应继续拥有意图、角色、任务、验收、审批、部署记录和迭代账本；Herdr 作为可替换执行/观察后端。此结论是根据下面已实现的边界作出的架构判断，不是 upstream 的承诺。

## 已实现且可利用的能力

| 能力 | 已核实行为 | 对 OMA 的用途 |
| --- | --- | --- |
| Linux headless 常驻服务 | `herdr server` 是真实的无 TUI 服务入口，配置初始终端宽高；启动 JSON API、PTY、插件和调度循环 | 使用 systemd 等 supervision 管理 VM 内 CLI、build、test、日志 pane |
| SSH 远程控制 | `--remote` 提供完整 TUI attach；`--machine` 可转发 CLI 自动化，不要求打开窗口 | 人工观察或接管，远端脚本控制；非交互缺少兼容 binary 时失败，不应期待自动安装 |
| workspaces/panes/worktrees | 提供创建、拆分、输入、读取、布局以及 Git worktree 生命周期 | coder/reviewer/tester 分开终端，worktree 分离代码修改 |
| agent 识别与控制 | 对多种编码 CLI 识别进程/屏幕；可启动、命名、prompt、wait、read、send-keys | OMA 调用现有 Claude/Codex 等 CLI，而不重写其工具系统 |
| 自报状态/恢复 | 自定义 agent 可报告 working/idle/blocked、resume argv、release | OMA 的交互式 CLI wrapper 可以提供可靠状态，减少屏幕识别 |
| API/插件 | 本地 newline-delimited JSON socket；事件订阅、schema 导出；插件可调用完整 CLI | OMA bridge 订阅状态、上报 UI、提供受控 API；插件用于实验工作流 |

能力依据：[headless bootstrap](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/src/server/headless/bootstrap.rs)、[CLI reference source](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/docs/preview/website/src/content/docs/cli-reference.mdx)、[remote attach implementation](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/src/remote/attach.rs)、[worktree API](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/src/app/api/worktrees.rs)、[custom support guide](https://herdr.dev/docs/add-herdr-support/)、[socket reference](https://herdr.dev/docs/socket-api/)。

支持 CLI 包括 Claude Code、Codex、Cursor、OpenCode、Pi、Gemini、Copilot、Droid 等；支持程度并不相同。OMP/MastraCode 等需要 integration 来提供状态，Gemini/Cline 文档标注较少测试；有些 agent 只有状态能力而无原生会话恢复。agent CLI 的安装、认证、模型权限和各自运行策略由 VM 运维与 agent 本身负责。[agents 支持矩阵](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/docs/preview/website/src/content/docs/agents.mdx)

## 自动闭环最关键的限制

### idle/done 不是验收结果

`done` 主要表示完成后的 idle 尚未被查看；`completion_seq` 标识 idle transition，并不标识业务任务。`agent prompt --wait` **不跟踪单个 turn**：向已经 working 的 agent 发 prompt，旧 turn 的结束可能满足 wait。prompt 超时或 stalled 也不能证明没发送成功，直接重试可能重复执行。[automation 源文档](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/docs/preview/website/src/content/docs/agent-automation.mdx)、[wait implementation](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/src/api/wait.rs)

**建议协议**：每次工作分配独立 `task_id/attempt_id/commit_sha`，只向已确认 idle 的 worker 发任务；worker 写原子结构化 result，注明这些字段和证据路径。控制器同时核对任务 result、实际 Git SHA、测试 exit code、部署 artifact/build ID、目标 URL 和独立验证结果。Herdr 状态只用于进度与卡住检测。

### UI 状态识别有退化，终端输出不完整

已知 agent 的屏幕不匹配任何规则时，可能退化成 idle；新版本权限/问题 UI 因此不保证被标成 blocked。容器、VM wrapper 或内层 tmux 也会遮蔽真实 agent 进程。读取 agent 历史有 alternate-screen、idle 和 mouse-scroll 条件；`wait-output` 可命中之前已存在的文本。[detection behavior](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/docs/preview/website/src/content/docs/agents.mdx)、[pane reads/automation](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/docs/preview/website/src/content/docs/agent-automation.mdx)

建议优先用 agent 自报状态或 OMA 结构化控制协议；保存测试报告、服务日志和截图等文件 artifact，避免把 pane scrollback 当完整审计日志。

### 订阅和协调不是 durable execution

事件历史不持久化、不重放订阅前历史；落后会返回 `events_lost` 并断连。snapshot 与 events 没有共同 sequence boundary，恢复的是当前状态，无法补齐全部旧事件。live handoff 也可打断进行中的等待、订阅和 pane 消息。[subscription semantics](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/docs/preview/website/src/content/docs/socket-api.mdx)、[handoff boundary](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/docs/preview/website/src/content/docs/session-state.mdx)

因此 OMA 需要 durable task/state journal、幂等任务派发、失联 reconciling、lease/timeout 和失败重试；不能仅靠事件驱动后马上丢掉任务状态。

## Headless 与恢复：已核实的版本细节

SSH 客户端断开时 daemon 与 pane 进程继续运行。VM/daemon 重启时，旧进程没有存活：恢复布局和 cwd，普通 build/test/server 进程不自动等价续跑；原生 agent resume 重新打开其会话，不证明旧任务会自动继续执行。[session restore](https://herdr.dev/docs/session-state/)

官网文字描述“client attach 提供 size/theme 后恢复 agent”，但 **v0.9.3 发布源码已经实现无需 foreground client 的 fallback**：等待主题最多约 750ms 后，通过 headless scheduled tasks 开始 pending resumes；还有专门测试覆盖。因此不能定性为“冷启动必须先人工 attach”。参考：[v0.9.3 agent_resume.rs](https://github.com/herdrdev/herdr/blob/7b116c05bfda646af39d2524c54e70c751f57ee8/src/app/agent_resume.rs#L24)、[750ms 常量](https://github.com/herdrdev/herdr/blob/7b116c05bfda646af39d2524c54e70c751f57ee8/src/app/mod.rs#L41)、[headless test](https://github.com/herdrdev/herdr/blob/7b116c05bfda646af39d2524c54e70c751f57ee8/src/server/headless/tests/mod.rs#L5754)。这只是源码/测试核实，尚未做真实 Linux VM reboot 验证。

必须分别验证 daemon supervision、agent resume、业务任务恢复、服务重新部署四件事。即便 conversation resume 成功，OMA 仍应从 durable journal 比对任务 result 和部署状态后决定继续或重试。

## 安全与协议边界

Unix API socket 文件权限是 0600，访问控制主要基于同一 OS 用户；源码没有显示为每个 pane/agent 提供独立 API 权限或 OMA tenant 身份。将 socket 暴露给 agent 意味着允许其控制同用户 Herdr 的其它 pane。[server socket permissions](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/src/api/server.rs#L29)

插件以当前用户运行、继承 environment、能调用完整 CLI，官方明确不 sandbox；目录分离不是执行隔离。Git worktree 同样只隔离 checkout，不隔离网络、进程、secret 或部署权限。[plugin trust and security](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/docs/preview/website/src/content/docs/plugins.mdx)

所以 VM 上建议用 OS 用户/容器控制代码执行权限，部署入口提供最小权限和互斥锁，OMA proxy 持有认证与审计。不要把整个 socket 直接当多租户 OMA MCP 授权边界。upstream 主控制面为 CLI/socket，不是现成 OMA REST 或标准 MCP server；可由 bridge 另行包装 MCP/REST，但其鉴权和语义需自己实现。[socket transport and methods](https://github.com/herdrdev/herdr/blob/241b99cd397bb642eaabcfee1647bcecffb26be1/docs/preview/website/src/content/docs/socket-api.mdx)

OMA 的 ACP/stdio child 与 Herdr PTY pane 是不同控制模型。已有 ACP runtime 不应简单换成 `herdr agent start` 后继续认为 stdin/stdout 仍是同一结构化协议。可选模式是：A）OMA 保持现有 ACP/stdio worker，仅把日志/build/test pane 展示给 Herdr；B）专门创建 Herdr interactive CLI 后端，由 OMA adapter 管理 task/attempt/artifact；C）给 OMA interactive wrapper 添加 state/resume reporting。选择前先验证输入输出协议和谁拥有生命周期，避免双重启动/恢复。

## 可执行的 PoC 验收建议

1. 固定 v0.9.3、CLI agent 版本与 detection manifest；VM 上 supervision 启动 `herdr server`，在没有 TUI 的状态创建 workspace/pane。
2. 选择一个小 intent，coder 修改独立 worktree，reviewer/tester 独立验证相同 SHA；所有阶段写含 task ID 的结果和证据。
3. deployer 调用受控 staging deploy，记录部署 SHA/build ID；verifier 独立执行 API/browser acceptance，不以“tests passed”终端字符串定成功。
4. evaluator 根据明确验收和证据生成下一 intent；限定迭代次数/预算/超时，失败能归因到阶段和 attempt。
5. 注入 SSH 断连、daemon kill、VM reboot、worker blocked、事件溢出、重复 prompt、错误 checkout 与部署失败；要求无错误“完成”判断、无重复部署、可重建当前状态。

这些是 OMA 的实验设计，Herdr 本身没有提供上述业务闭环/部署验收协议。Herdr 的价值应以减少远程运行管理和人工接管成本衡量；若 OMA 现有 bridge 与 daemon 已满足这些需求，则可保持 Herdr 为可选观察层。
