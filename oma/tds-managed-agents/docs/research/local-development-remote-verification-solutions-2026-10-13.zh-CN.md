# 本地开发、远程验证、反馈修复闭环：现有方案对照

日期：2026-10-13。本次为官方文档/公开仓库调研，没有安装或运行这些产品，未验证许可证外的商业条款、账户可用性或具体 Win11 版本兼容。产品文档持续变化，采用前固定 release 并做 PoC。

## 判断范围

用户需求为 Developer 保留本机 Cursor/Copilot → 部署内网 Linux 测试环境 → 独立执行 QC/业务意图验证 → 结果回到本机 coding 环境 → 修复再部署 → 人工 final review/production release。

必须区分四种闭环：

1. CI/PR 失败反馈到 PR 的云端 coding worker。
2. CI/PR 失败反馈到本机受协调器管理的同一个 worker session。
3. 任意远程 staging 验证结果回到 Developer 当前 IDE 对话。
4. 业务意图、测试环境、版本证据和人工 production review 完整串联。

已有项目明显覆盖前两种，一些桌面产品/本地 hooks 提供第三种的实现基础；本次未验证有一个工具开箱覆盖任意 Cursor/Copilot GUI chat、内网 staging、NiFi 与所有业务验收场景。第三/第四种的候选身份、测试计划、授权与结果协议仍需适配。

Cursor/Copilot/GitLab/OpenHands 的更详细证据见 [商业产品与 Agent runtime 调研](./local-development-remote-verification-upstream-notes-2026-10-13.zh-CN.md)。

## 最接近的开源参考：OrchestratorInc / agent-orchestrator

旧 `ComposioHQ/agent-orchestrator` 地址现在重定向到 `OrchestratorInc/agent-orchestrator`。当前项目已有桌面应用、local daemon、worktree、agent session、PR/CI/review 管理，不应沿用旧 Node/tmux-only/reactions YAML 教程当作当前接口。[当前 README](https://github.com/OrchestratorInc/agent-orchestrator)。

官方 CI recovery 明确描述：

- 为 PR claim 一个 owner session。
- 发现新失败 checks，发送 check names、run URLs 和 PR identity 到这个 owner 的 Chat 或 Terminal UI。
- 去重；失败列表不变时不每轮重复发送。
- 不把完整 CI logs 自动复制到桌面；agent 可读取 run links/仓库宿主 CLI。
- claim 只登记归属，不自动 checkout PR branch。

这是“远程检查→回到正确的本机 worker→继续修复”的具体成品机制，比纯 terminal multiplexer 更接近当前需求。[CI recovery](https://docs.orchestrator.inc/guides/ci-recovery/)。

Review feedback、未解决评论和符合条件的 merge conflicts 也会按 session 归属与 mode 投递；merge 是显式动作。Chat/TUI 切换对兼容的 Claude/Codex session 可保留 session/worktree。[反馈规则](https://docs.orchestrator.inc/guides/reactions/)。

Windows 桌面和 ConPTY Terminal UI 已在官方支持说明中列出，agent 的具体支持按 platform/harness matrix 查看。[Platforms](https://docs.orchestrator.inc/platforms/)。项目为 Apache-2.0。[仓库/License](https://github.com/OrchestratorInc/agent-orchestrator)。

### 与需求的差距

- 返回的是 Orchestrator 管理的 worker session，不自动 attach Developer 已经打开的 Cursor/Copilot GUI chat。
- 默认反馈聚焦 SCM checks/review，不是任意内网 staging 的业务验收服务。
- 软件部署 candidate identity、独立 QA、NiFi 数据输出、验收版本与最终 production gate 仍需项目/OMA 实现。
- 当前内置 feedback rules 不使用旧 `reactions:` YAML，也不支持按旧配置设置 retry budget。[当前 automation reference](https://docs.orchestrator.inc/configuration/lifecycle-automation/)。

### 对 OMA 的用途（设计推论）

可借鉴 PR→session ownership、反馈去重、conversation/worktree/execution 关联、事件补拉和人工接管。若用户接受其桌面协调器，可实验将 OMA verification verdict 发布为同 PR/head SHA 对应的 required check；让 Orchestrator 用已有机制回流到 worker。尚未验证直接支持 OMA 通知或任意 custom-check 类型，不能称为即插即用。

## 开源远端 Agent 工作流：GitHub Agentic Workflows（gh-aw）

`github/gh-aw` 用 Markdown + YAML frontmatter 定义 agentic workflow，再编译成 GitHub Actions workflow。README 明确常规构建、测试、lint、部署仍使用确定性 Actions；agentic workflow 做需要推理/解释的工作，补充而非替代 CI/CD。[仓库](https://github.com/github/gh-aw)。

官方示例 CI Doctor 在 CI 失败时读取日志、commit/PR 上下文，创建诊断 issue；重复失败更新已有 issue。还列出 PR Fix 等示例，但本次未成功读取 PR Fix 的具体实现，因此不据该示例名称断言其全部自动修复语义。[官网示例](https://github.github.com/gh-aw/)。

MIT 许可。[仓库 License](https://github.com/github/gh-aw/blob/main/LICENSE)。支持多种 AI engines；具体可用性以所部署版本为准。

它接近“远程检查→AI诊断→issue/PR→人复核”，不是向现有桌面 chat 主动投递的桥接服务。对 OMA 可参考触发与执行分层、受控输出、诊断 issue 去重、常规测试与 AI 判断职责分开。

## 商业产品的强相关方向

| 产品/能力 | 已有一手描述 | 需要明确的差距 |
|---|---|---|
| Cursor Projects + Automations | coordinator、cloud/local agents、PR/CI subscriptions、webhook triggers、self-hosted execution | 不等于所有事件自动回到原本的 local IDE session；平台 orchestration/model 路径依赖 Cursor |
| Cursor local hooks | stop/followup_message 可反馈到当前 conversation | 远端 OMA 状态获取、等待和版本核对需要 helper/配置；不是现成 staging verifier |
| GitHub Copilot app | local/cloud workspaces，PR/check/review 与 workspace session 协作 | app/CLI/IDE extension/cloud coding agent 是不同 surface；具体 Win11/account availability 要核实 |
| GitLab Duo Fix CI/CD Pipeline | 检查日志/MR/代码并提出代码建议或 MR | 主要在 GitLab runner/MR 工作流，非原 Cursor chat 的回流 |

依据与限制集中在 [upstream notes](./local-development-remote-verification-upstream-notes-2026-10-13.zh-CN.md)。

## Continue：可参考代码，但不作为当前优先采用候选

本次打开仓库 README，明确写明 repository 不再 actively maintained，read-only，发布 final 2.0.0。旧搜索结果仍描述 Continue Checks 和登录服务，部分 Checks docs 已 404，不应使用它们推定当前产品可用性。[当前仓库](https://github.com/continuedev/continue)。

仍可参考 CLI/IDE/MCP 的代码和 headless 执行设计，但不能仅凭旧营销材料推荐其托管检查服务。许可证为 Apache-2.0；维护模式是实际采用因素，而非假设风险。

## 对 OMA 的采用建议

先保留 Cursor/Copilot + Operator MCP + Developer 接续，独立 verification service 做候选/证据与业务判定。并行参考现成工具的两个机制：

- Agent Orchestrator：把“哪个反馈应回到哪个 session”做成显式 ownership，而不是仅凭 Developer 主机 IP/最后一个 chat。
- Cursor hooks/Projects：证明结果回到本地 agent 可以利用产品已有 extension points，不一定先开发独立 desktop runtime。

若仓库已有 GitHub/GitLab，OMA 还可用 Check/Commit Status/Jira 作为共用反馈载体。此为集成建议：结果须绑定 actual deployment 与正确 head SHA，passed 仍只进入人工 final review，不能把 PR merge 与 production deploy 等同。

### PoC 选择

1. 主线：现有 IDE 通过 Operator 提交部署，独立远程验证，再由 Developer 在同对话读取结果并修复。
2. 最有价值的开源验证：Orchestrator Win11 + 一个现有 CLI worker + 远端故意失败 check，确认反馈投递到原 owner session。
3. 最少本机新增组件的 Cursor 验证：在独立测试 conversation 配置 stop hook/helper，读取对应 OMA run 状态并产生一次 followup_message；限制循环，pending 不当 failed，失败才给修复任务，passed 停止。
4. 然后决定是否还需要 OMA Bridge 做跨 IDE、离线和通用通知。商业平台能力不能替代 OMA 内网测试、企业权限和可审计证据链。

以上为调研后提出的 PoC，并未执行。
