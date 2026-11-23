# 本地开发 → 远端验证 → 原开发环境修复：上游方案核对

核对日期：2026-10-13。只使用官方文档、官方仓库；未安装或实际运行这些产品。商业产品结论是当天滚动文档描述，不保证旧客户端/组织 rollout 已提供全部功能。

## 判断标准

需求拆成四个独立条件：开发者在本地 agent/IDE 修改；将明确版本部署到远端 staging 并验收；失败返回原工作区或原 conversation 修复；开发者最终 review。CI job、cloud coding worker 和“IDE 可以查看云会话”分别只能证明部分条件。下文“同本地环境”优先区分同 repository、同 worktree、同 session，避免把它们混用。

## 最强现成匹配：GitHub Copilot app + Agent Merge

官方文档明确提供 PR 上的 Fix review comment、Fix failing checks，并说明 Agent Merge 向 **workspace 的 Copilot session** 发送任务，读取 PR、修复 blocker、在 GitHub 允许时合并；后台运行能跨 app 重启。比“另开 cloud worker 做一个 PR”更接近同开发会话持续处理远端失败。[Managing issues and pull requests](https://docs.github.com/en/copilot/how-tos/github-copilot-app/managing-issues-and-pull-requests)

官方 app 仓库说明本地 session 有独立 Git worktree，也可另选 cloud session，因此这不是仅云端产品；但也不能把任意 VS Code/Cursor 的现有聊天自动视为这个 workspace session。[github/app README](https://github.com/github/app/blob/main/README.md)

边界：已核实的是 PR/CI/review lifecycle，**没有核实通用 staging 部署编排、业务验收或将失败送回任意 IDE 的既有 chat**。若 staging deployment、E2E/API 验收被编码为必需 checks，则可以纳入此循环，这是集成推论。Agent Merge 会自动合并，和“最后由人 review 再决定 merge”不完全相同；可先使用 Fix failing checks，或让 protected branch 要求人工批准且 agent 不可绕过。官方 application card 将 app 的 diff、CI、review 和 history 作为人工检查入口。[Application card](https://docs.github.com/en/copilot/responsible-use/agents)

## 最贴近原 Cursor conversation 的组合：local Agent + MCP + stop hook

Cursor 官方 hook 有 `stop`，可返回 `followup_message`，自动提交为当前 conversation 下一条 user message；支持循环次数配置，默认每脚本 5 次。因此 remote verifier 的失败摘要可以驱动 **原 local conversation** 继续，而无需启动 cloud coder。[Hooks / stop](https://prod.cursor.com/docs/hooks#stop)

Cursor MCP 可以给本地 agent 外部工具；这提供部署、启动验证、读取失败和 artifacts 的入口，实际 staging 服务要自己提供。[Cursor MCP](https://prod.cursor.com/docs/mcp)

建议组合（架构推论，不是官方 turnkey 模板）：本地 agent 使用 OMA Operator MCP 的通用 Session/message 操作向验证 Agent 提交已部署 SHA/config version，再通过通用 result/output 操作读取验证结果，agent 当轮继续修复。不增加 `deploy_and_verify` 专用 Operator 工具。若 agent 提前 stop，hook/helper 根据当前 session/attempt 的已完成验证结果返回 followup；helper 可以经 OMA API/SDK 查询，无须在 hook 内直接控制 MCP client。长时任务应使用有界查询或本地 event bridge，不能假定一个短超时 hook 能永远阻塞等待；检查 hook 失败/超时后是否会 fail-open。远端异步完成后若原 IDE 已关闭，则需要结果持久化与 session resume 机制，stop hook 本身不是通用推送服务。

这是当前最直接满足“本地 coding 仍由原 Cursor 会话负责”的扩展路线；无需让 OMA 控制 Cursor UI，也无需把整个 coding 搬到 Linux VM。

## Cursor Projects / Automations / Self-Hosted Machines：团队编排匹配，但不等于原会话回流

Projects 已实现持久 coordinator、并行 delegation、共享上下文、订阅 PR/CI/定时等信号；需要本机测试时 coordinator 会启动 local agent。它本身在云端，不保证反馈交给最初那一个本地 worktree/chat。[Projects](https://cursor.com/docs/agent/projects)

Automations 支持 GitHub CI completed、workflow run completed、PR review、webhook；能加 MCP、memory 和 computer-use。它创建 cloud agents，不能因为从本地 `/automate` 创建就称为本地原会话继续。[Automations](https://prod.cursor.com/docs/cloud-agent/automations)

Self-Hosted Machines 把工具执行移到自己机器，Cursor 仍拥有 orchestration、planning、inference；不是完全自托管 agent loop。[Self-Hosted Machines](https://prod.cursor.com/docs/cloud-agent/self-hosted)

Team Pools 可以选 staging fleet、通过 pool 标签路由、作为 automation worker，每个 session claim 一个 worker。适合 Linux VM 的独立验证/修复 agent，**但是在被 claim 的机器上运行 cloud-agent session**，不是“只把测试搬远端，失败自动送回已有 local IDE conversation”。[Team Pools](https://prod.cursor.com/docs/cloud-agent/self-hosted/pool)

对 OMA 的启发是 coordinator/event subscription/shared evidence，采购路线是 Projects + self-hosted verifier；若严格保留原本地 chat，需要再配 MCP/hooks/adapter。

## GitLab Duo：CI 修复闭环成熟，但该修复流程在平台侧

GitLab 目前 Fix CI/CD Pipeline Flow 已 GA，读取 pipeline log、MR change、repository/script context；MR 内给 inline suggestions，超出 diff 或无 MR 时另开 MR，某些情况只给解释。官方明确这个 flow **仅在 GitLab UI 提供**，不是原 IDE conversation 自动恢复。[Fix CI/CD Pipeline Flow](https://docs.gitlab.com/ci/pipelines/fix_pipeline/)

执行文档明确 IDE flow 在本地，UI flow 由 CI runner 执行；因此“同时有 IDE 和 remote runner”不代表它们组成原聊天的自动反馈环。[Configure flow execution](https://docs.gitlab.com/user/duo_agent_platform/flows/execution/)

若已有 GitLab，可把 staging 部署和验收写到 pipeline，再让 Duo 分析失败并由人 review/apply suggestions；如果需要原 IDE 自动修复，则还要用 GitLab API/MCP、IDE extension 或自己的事件桥接。需检查具体版本、Duo Credits、runner 配置和组织权限，而非只安装 runner 就获得全部功能。

## Copilot IDE / CLI + GitHub 官方 MCP：通用实现积木

VS Code 的本地 Copilot agent 支持 MCP tools；GitHub 官方 MCP server 有 workflow dispatch、run/jobs/artifacts 查询和 failed job logs。这让同本地 agent 在一轮任务中触发远端检查、读取结果、改本地文件，技术上无需 cloud coding worker。[VS Code MCP](https://code.visualstudio.com/docs/agent-customization/mcp-servers)、[GitHub MCP Actions toolset](https://github.com/github/github-mcp-server#actions)

边界：这些是工具能力，不是自动守护原 local chat 的完整产品。长时 CI 完成事件是否能自动唤醒同 session、IDE 关闭后恢复，以及 staging SHA 关联，要由 adapter/SDK 实现。

GitHub cloud agent 虽可从 IDE 发起、显示在 unified sessions 中，仍是另一个 cloud execution/PR workflow；不能把“在同 IDE 显示”称作“原本地 workspace 被同 agent 继续修改”。[Cloud agent in IDE](https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/use-copilot-agents/use-cloud-agent-in-your-ide)

## OpenHands / SWE-agent：更适合远端 worker 底座

OpenHands SDK 把 Conversation/agent/workspace 与 Agent Server 分开，远端服务提供 REST/WebSocket；LocalWorkspace、DockerWorkspace、RemoteAPIWorkspace 可以复用同样 agent 代码。但 remote agent server 是 OpenHands 自己的会话/执行环境，并没有由此提供对任意 Cursor/Copilot 原 IDE conversation 的恢复。[Official architecture](https://github.com/OpenHands/docs/blob/main/sdk/arch/overview.mdx)

OpenHands 可作为 OMA staging 修复/验证 worker，由 OMA 返回 evidence 到开发者本地 agent；实际回流协议仍需要自己连接。OpenHands GitHub Action 的官方搜索文档描述 issue/PR label/comment 触发与反馈，属于 PR worker 模式，不能算同 local chat。

SWE-agent 官方仓库当前推荐转向 mini-SWE-agent，主定位是 issue/task 自动修复和研究实验。其问题求解 agent 可借用，但对同 IDE continuation、staging deploy 或人工最后 review 没有在本次来源中找到完整匹配，不应列为首选集成方案。[SWE-agent upstream](https://github.com/SWE-agent/SWE-agent)

## 对 OMA 的路线判断

### 可用性与 Windows 11 注意事项

GitHub Copilot app 当前官方文档称所有 Copilot plans 可用，官方功能说明包含 Windows 本地 computer-use；本次未核实 Windows 11 最低 build、企业安装策略或 ARM64 覆盖，不能由“Windows 支持”推断每个 Win11 环境零配置可用。[Copilot app overview](https://docs.github.com/en/copilot/concepts/copilot-surfaces/github-copilot-app)

Cursor Projects 付费计划可用，Enterprise 要求 Cursor 3.21.9+，Legacy Privacy Mode 不可用。Self-hosted worker 文档已给 Windows PowerShell 安装路径，Linux/macOS/WSL 也有路径；这支持 Windows coding client + Linux verifier 的组合，但 pool service-account auth、管理员允许 self-hosting、版本和 workers 的权限仍要配置。[Projects availability](https://cursor.com/docs/agent/projects)、[My Machines](https://cursor.com/docs/cloud-agent/self-hosted/my-machines)

Windows local adapter 应用 PowerShell/Node/Python 等跨平台入口；不要把 Linux Bash hook、SSH key path、POSIX 文件锁脚本直接当 Win11 可运行。GitLab IDE 本地 flow 与 UI runner flow 的区别在 Windows 同样存在，不能把 runner 可用当成 IDE chat 可远程唤醒的证明。上述是实施边界建议。

若目标是“保留开发者现有 Cursor/Copilot coding workflow，仅把远端验收变成可靠反馈”，建议先用 **通用 OMA Operator MCP + 验证场景 Agent + 必要的 local session adapter**。验证能力归场景配置，Operator 的公开工具保持通用。

跨产品共同需要的 OMA 契约：输入 immutable SHA 或 patch snapshot；输出 `verification_id / attempt_id / source_version / deployed_version / acceptance_status / findings / artifact_urls`；回流按原 `client/session/worktree` 路由；过时版本结果不能覆盖新修改；预算/次数有限，最终人工 review。以上是根据已核实边界提出的设计建议。

现成体验优先评估 GitHub Copilot app Agent Merge/Fix failing checks；本地 Cursor 精准适配优先 MCP + stop hooks；跨机器团队编排优先考察 Cursor Projects/Pools；已有 GitLab 则 Duo pipeline suggestions 能减轻失败分析。三者都需要额外明确定义 staging 业务验收，而 CI 绿灯不能替代 intent 验收。
