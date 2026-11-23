# 部署后验证与 Developer 接续：通用方案草案

日期：2026-10-13。本文为建议设计；新增入口、对象、配置字段与 UI 操作均未实现。本次未连接 VM、触发任务或发送外部通知。

最新边界与实现合约以 [Operator MCP 通用 Agent 协作详细设计](./operator-mcp-agent-collaboration-detailed-design.zh-CN.md) 为准：Operator 提供通用 Session 协作，部署验证为场景层；本文保留触发、测试、证据和 Developer handoff 的背景。

## 范围与默认选择

Developer 使用自己的 Cursor/Copilot 编码与提交，已有 CI/部署脚本部署测试环境；OMA 接收部署事件，执行 QC 与 intent verification，生成机器可读 verdict 和人可读修复说明。失败由 Developer 接续；通过进入人工 double review，正式部署由现有发布系统负责。

第一版可以用 Operator MCP 直接触发和拉取结果，不需要 desktop bridge，也不需要 OMA 自动写本机工作区。若要结果主动通知 Win11，则添加轻量常驻接收端或复用 Bridge 的出站连接。复用 OMA 现有 Temporal 编排作为首选；项目侧不感知 Temporal。最新 MCP 与通知取舍见第 7 节。

参考聊天“研究 OpenSandbox 企业级场景”（`01a130bb-fafd-7e10-87cd-2e6beb47e58e`）及当前 [镜像定义](../../deploy/opensandbox-images/README.md)。该聊天最新建议将浏览器镜像称为 `oma-verification-browser`；当前文件/镜像名仍为 `oma-verification`，未完成改名或本次 VM 构建验收。不能把镜像定义当作运行环境已验收。

## 1. 部署触发入口

### 来源

默认由部署流水线或部署脚本在 staging 部署完成后调用 OMA。Git push 只代表源代码变化，不能当成测试目标已经切换到该版本。人工/桌面执行部署也可以在同一脚本尾部上报；GitHub/GitLab/Jenkins 等专用 webhook adapter 可后续统一转换为相同的内部事件，不为每种 CI 重做 workflow。

部署失败可上报 failed 以形成记录，进入部署排障，不启动完整业务验收。部署成功表示可以开始 OMA readiness 检查，并不表示最终验收通过。

### 示例入口与事件（拟议 API）

`POST /v1/projects/{project_id}/deployment-events`

```json
{
  "schema_version": 1,
  "event_id": "ci-job-842-deployment-completed",
  "deployment_id": "staging-842",
  "environment_ref": "shop-staging",
  "status": "succeeded",
  "candidate": {
    "kind": "container",
    "repo_ref": "shop-repo",
    "commit_sha": "full-git-commit-sha",
    "artifact_ref": "shop-api@sha256:artifact-digest"
  },
  "change_ref": "pr-123",
  "intent_ref": "intent-17:revision-3",
  "deployment_generation": 842,
  "deployed_at": "2026-10-13T18:00:00Z"
}
```

身份和授权从调用凭证解析，不能信任 body 自称 tenant/developer。凭证限定项目、目标环境和事件提交权限；验证签名或使用受限服务身份。不得在事件里传明文 secret、任意 shell command 或任意待抓取 URL。环境地址、credential references、允许的 repo/test plan 在 OMA 注册配置中解析。

candidate 可表示容器 digest、发布包 checksum、NiFi flow/config 版本或 export hash。Git SHA 可关联源代码，但对配置型部署不能单独代表运行版本。

### 接收行为

1. 校验 schema、权限、项目/环境绑定和候选身份。
2. 先持久化事件、deployment 和启动请求；成功落库后返回 `202 Accepted`、event/deployment/verification identifiers。处理与启动失败可从状态接口读取，通知失败不会丢失验证结果。
3. 相同 event_id 的同内容重试返回同一结果；同 ID 不同内容返回冲突。事件去重与验证 run 去重分开：后者按 deployment + plan revision/digest 去重；显式重跑保留新的 attempt。
4. 冻结 intent revision、test plan revision、agent/skill versions、image digest 和目标 deployment identity，异步启动验证。
5. 先检查 readiness 和实际版本。共享 staging 用部署锁/lease 防止验证时覆盖；或使用每 deployment 独立 target。旧事件不能把更新版本的结果覆盖；目标变化时标记 superseded/inconclusive。

网络故障时部署脚本可用同 event_id 重试。更可靠的 producer 应保留未送达事件/利用 CI 重试；不能忽略 HTTP 失败后认为 OMA 已接收。

## 2. 验证 workflow 与 Temporal

### 通用阶段

`接收 → 目标身份/readiness → 数据准备 → QC tests → intent verification → 证据归档 → verdict → Developer 接续或人工复核 → 清理`

QC 执行版本化套件和明确断言；intent verification 回答本次业务目标是否满足，允许 agent 按计划操作浏览器/API 并解释证据。cleanup 必须在失败/取消路径也执行，但证据先提升到平台存储，不能随 sandbox 一起删除。

机器 gate 计算必需测试是否通过、证据是否完整、目标是否匹配。AI 给出诊断/业务解释和建议，不覆盖失败的 mandatory checks。缺失验收项、套件未运行、没有报告或输出不合法均不是 passed。

建议 verdict：`passed`、`needs_revision`、`infra_failed`、`inconclusive`；运行状态另外表达 queued/running/cancelled/superseded。passed 表示可以进入人工复核，不自动变成 production approved。

### 是否必须 Temporal

业务协议不依赖 Temporal。单次简单验证可以由持久数据库队列、有 lease 的 worker 和明确状态机实现，但需要自己实现重试、恢复、取消、超时和重复执行处理；API 请求内同步执行或未 await 的内存任务不能作为可靠生产方案。

对当前 OMA 推荐复用 Temporal：已有 WorkflowEngine abstraction、SQL projection、OMA session activities 和 evaluation-plan workflow。现有 in-memory adapter 明确是 test-only，不是可替代的生产 executor。

第一版只编排一次 deployment verification；Developer 接续在修复任务里持久化，下一次 deployment 创建新 run 并关联旧任务，不必让一个 Temporal workflow 等开发者几天，也不必设计无限自动循环。

源码：[WorkflowEngine 合约](../../packages/workflow-engine/src/contracts.ts)、[test-only adapter](../../packages/workflow-engine/src/in-memory-engine.ts)、[evaluation-plan workflow](../../apps/workflow-temporal-worker/src/workflows/evaluation-plan-workflow-v1.ts)、[workflow route](../../apps/main-node/src/routes/workflow-runs.ts)。已有 eval 属于 agent evaluation，部署验证应有明确 domain/input，复用其执行机制但不把部署 payload 直接塞入现有 agent-delivery 的 goal。

Temporal 的重试不保证外部副作用 exactly once；数据准备、task creation、结果发布和清理必须拥有幂等键与 reconciliation。

## 3. 结构化修复任务

它是有身份、归属、证据与状态的缺陷/修复工作项，而不是一段聊天总结，也不一定新增独立 issue 系统。可使用已有 GitHub/GitLab/Jira issue 为载体，OMA 保留关联与校验；第一版仅保存在 OMA 并提供下载也可以。

建议字段：

| 字段 | 用处 |
|---|---|
| task id、source verification run | 确定任务来源，防重复 |
| project、owner、change/branch、base candidate identity | 确定谁修、修哪个版本；提交作者不自动等于 owner |
| failure category、test case、acceptance criterion | 区分代码、环境、测试、意图问题 |
| reproduction、expected、actual | 给 coding agent 可执行上下文 |
| evidence refs | 日志、JUnit/JSON、trace、截图和数据对账报告 |
| diagnosis + confidence | 标明根因是已证实还是 AI 假设 |
| acceptance for fix | 原失败项及必须重跑的相关回归；不能自行削弱原标准 |
| status、candidate links | open/claimed/in_progress/fix_submitted/verified/obsolete，关联后续提交与 run |

JSON 是事实载体，Markdown 是供 Developer/coding agent 阅读的渲染，两者由同一任务生成。证据链接按权限读取，桌面不需要完整生产凭据或敏感数据。

Developer 声明修好或关联一个新 commit，只能变为 fix_submitted；匹配的新部署完成独立验证后才能 verified。同一 PR 不足以证明所有旧缺陷都已修复。infra_failed 不自动转为代码任务。

## 4. Developer 接续：第一版无需 Bridge

在 OMA 验证结果页提供：负责人/状态、复现与证据、复制修复 Prompt、下载 Markdown/JSON、领取任务、关联新提交/部署。

具体步骤：

1. Developer 在 OMA 查看“我的待修复任务”，领取任务。
2. 点击“复制给 Coding Agent”，或将 Markdown 下载到本机任意位置；不假设服务端知道本机 repo 路径。
3. 在已有 Cursor/Copilot chat 中粘贴或引用文件，检查当前 checkout，继续修复。
4. 原方式 commit/push/部署，携带 repair_task_ids 或在 OMA 关联新 candidate。
5. 下一次 deployment 触发 OMA 验证；通过后验证关闭对应缺陷，否则继续更新证据。

修复 Prompt 示例：

> 修复任务 RT-104，项目 shop，失败候选 commit abc…，验收项 AC-3。管理员完成退款后，订单状态应为 refunded；实际仍为 paid。复现步骤与 API/UI 证据见附件。先核对 checkout 与未提交修改，确认版本差异，再复现和修复。保留原验收要求，补充相应回归。完成后报告改动、测试和新 commit。

通知为可选 connector 能力：配置后可发送 PR check/评论或工作项通知；本次不发送。MVP 可以只提供 OMA task inbox 与可复制 Prompt，不先安装 IDE 插件。

后续希望少一次复制，可提供项目 MCP 工具让当前 IDE agent 按需领取任务、读取证据、关联提交。这是 pull/read 能力，不意味着 MCP server 能主动唤醒 IDE。桌面插件负责通知/展示；Bridge 适用于后台启动本机 CLI、离线任务接续等下一阶段需求。

## 5. 通用平台与项目适配

通用的是 deployment event、run 状态、sandbox 分配、测试执行步骤、报告归档、verdict、修复任务、人工复核。项目仍需声明业务目标、测试脚本、输入数据、真实连接与清理方式。AI 可帮助生成初始测试，发布 gate 用的测试计划需要版本化与复核，不能用“自主探索后没发现问题”替代完整覆盖。

推荐一个项目 Verification Profile：

```yaml
# 拟议配置；environment_ref / plan_ref 为 OMA 注册资源，不是现有解析格式。
project: shop
target_ref: shop-staging
plan_ref: shop-release-checks:revision-4
steps:
  - id: api-regression
    environment_ref: qa-node
    command: npm run test:api
    required: true
    reports: [reports/api.junit.xml]
  - id: browser-acceptance
    environment_ref: qa-browser
    command: npx playwright test
    required: true
    reports: [reports/ui.junit.xml, playwright-report, test-results]
intent_ref: checkout-refund:revision-3
handoff: developer
```

命令来自已发布、授权的 profile/test revision，而不是 webhook 任意输入。sandbox 中 materialize 锁定的测试代码/依赖；测试 repo 可以与应用 repo 分开。基础镜像不保证已包含所有项目 dependencies。

| 项目/检查 | 执行环境选择 | 需要项目定义什么 |
|---|---|---|
| Webapp UI | 当前 `oma-verification`，建议命名 `oma-verification-browser`；带 Node/Python/Shell，适合浏览器+脚本 | 登录态、业务路径、稳定断言、数据准备、截图/trace |
| Services/API | Node 或 Python；需 JVM/Clojure 时选 Clojure | contract、鉴权、错误码、DB/MQ 后置条件 |
| NiFi flow | Node/Python/Clojure 的 HTTP/文件检查即可，通常无须浏览器 | flow/config version、process group、样例输入、输出校验、超时/异常/队列条件、隔离与清理 |
| 文件/对账/批处理 | Python 的 pandas/openpyxl 等；已有 JVM 脚本可用 Clojure | schema、金额/数量规则、容差、完整性、重复和异常数据 |
| Rust CLI/库、需编译的测试 | Rust 工程环境 | cargo tests、输入输出契约、锁文件/toolchain |
| 跨语言测试 | 实际需要时用 multilang，或拆为数个单语言 step | 服务依赖、fixture、统一 correlation id |

NiFi REST API 可控制 processors、观察 queues、查询 provenance，但具体测试需匹配目标 NiFi 版本。控制台 UI 仅在要验收控制台交互时使用浏览器；provenance/queues 只能在被授权且保留证据可用的情况下作为辅助，不保证每种部署都具有完整数据。对于异步 flow，写入本 run 的 correlation id，使用有上限的轮询，并用业务输出判定通过，不能仅看 flow 为 running 或队列暂时为空。[官方 API（本次读取为 1.28.0）](https://nifi.apache.org/docs/nifi-docs/rest-api/index.html)。

NiFi 被测服务可以在 VM 上长驻，OMA sandbox 是测试客户端，不要求把整个 NiFi 放进每个 sandbox。UI/services 同理。需要验证程序库/CLI 的任务才把被测代码 materialize 到执行 sandbox 里运行。

同一 runtime image 可以绑定多个逻辑 Environment，用于 QC、用户 verification 等目的；权限、数据、网络/DNS profile、credential binding 与证据要求分别配置。镜像安装工具不等于 effective permission/readiness。浏览器版不应默认加载所有工程语言；multilang 不应作为所有验证的默认。

## 6. 当前实现边界与交付顺序

现有镜像定义、remote sandbox worker、Temporal session activities 可以复用；部署后验证对象、事件入口、修复工作项和 handoff UI 是建议新增。当前 external worker 的 session outputs 标为 unsupported，报告/trace 需在清理前可靠回收并登记到平台文件存储，不能依赖 sandbox 内路径就认为 OMA Files 可下载。[worker capabilities](../../apps/sandbox-worker/src/capabilities.ts)。

工程镜像不能代替实际 DNS/内网连通、服务凭证、资源限制和会话隔离验收。浏览器镜像的改名、脚本基线一致性与 VM build/Session smoke 仍属于环境任务，不在本设计文档中宣称已完成。

建议先交付一个 API-only 项目和一个浏览器项目，共用以下四部分：部署事件入口、单次 verification workflow、报告/证据回收、Developer 修复任务 UI。NiFi 随后接入：优先用版本化测试脚本/profile，不改平台核心；出现可复用的 flow version/readiness/fixture/report 需求再提炼一个通用 adapter。

最小验收：重复事件不重复创建 run；测试故意失败被保留；缺失报告不通过；环境换版本不误报；worker 重启可恢复；修复提交不直接关闭任务；新验证通过后进入人工复核；证据在 sandbox 清理后仍可访问。

## 7. Operator MCP 入口与 Win11 接续（讨论补充）

### MCP 作为首选 Developer 入口

Cursor/Copilot 直接调用 OMA Operator MCP 可作为第一阶段更容易接入的入口。与 CI 入口共用平台的 deployment registration / verification launch service；不是建立另一套验证状态。MCP 是协议入口，持久对象与执行仍由 OMA 服务负责，客户端无需另外调用 REST 或 Temporal。

Operator 使用通用 `list_agents/get_agent/create_session/send_message/get_session_result/list_session_outputs` 等工具。验证请求、结果解释和修复 candidate 关联是提交给验证协调 Agent 的场景任务；修复 Markdown/JSON 是普通 outputs。此前建议的验证专用公共工具已撤回。Agent 内部可有验证 capability，但它不进入 Operator 公共工具集。

部署后自动调用可写入项目 Rules/Skill，但模型指令并不提供必然执行的保证。MVP 允许 Developer 明确要求 agent 调用；未来需要确保每次部署都触发时，保留 CI/script deterministic hook。同一次部署通过 MCP 与 CI 两个入口上报也必须去重。

Builder MCP 负责 skill/package 构建，Operator MCP 负责授权的执行/观察入口。当前 [Builder README](../../apps/builder-mcp/README.md) 明确 evaluation/scheduling/runtime/Operations 不在已有范围；不能把以上 tools 宣称为现成。Builder 的 remote MCP transport / service adapter 可复用，但 Operator 需要开发者可归属的身份、项目范围与独立操作授权；共享 Builder key 不自动提供这些。

### Jira 的第一版取舍

若现有 Jira MCP 已具备授权的 create/update/read，直接让 OMA 验证流程创建或更新 Jira issue，记录 run/deployment/commit 与证据引用，可省去新任务系统。OMA 的验证 run 仍是验证事实，Jira 是缺陷和开发进度载体；用户手动关闭 Jira issue 不代表 OMA 验证通过。

更快的 PoC 可以先将 repair payload 存在验证结果中，通过通用 Session result/output 操作返回，无需先建设完整 task CRUD/Inbox。多开发者协作时再补 owner/领取与独立任务对象或 Jira。

### Linux → Win11 webhook 可行，但监听端不是现有 IDE chat

当 Linux VM 与 Win11 的指定监听端口实际可达时，Windows 本地 Node/PowerShell/小型应用可接收 OMA POST。监听端需要常驻，绑定可达内网接口，配置最小 Windows Firewall 入站范围、认证/签名、event 去重与本地保存；休眠/离线时服务端保留任务并重试。HTTP ACK 只表示通知已收到，不表示 Developer 或 coding agent 已完成任务。

回调只携带 event/run/task IDs 和结果摘要；接收端用自己的认证拉取详细证据，不接受远程传来的任意 shell command。回调地址预先注册，不由每个 MCP 调用任意指定。用户接续模式下，通知动作是打开结果页/复制 Prompt/经本机映射打开项目；不在登录前的 SYSTEM session 里启动 IDE。

Cursor/Copilot agent 一次性起的监听脚本可以做 PoC，但不能视为可靠桌面服务。要继续正在使用的 IDE chat，需要 IDE 支持的扩展/API 或 Developer 操作；HTTP webhook 不自动提供该能力。若回调启动 `agent acp` / `copilot --acp`，那是一个另行管理的 CLI session，需要生命周期/权限处理，不等于原 IDE 对话。

### 推荐的通知路线

| 模式 | 额外组件 | 适用选择 |
|---|---|---|
| Operator MCP 拉结果/任务 | 无本机常驻服务 | MVP 最简单；需 Developer/当前 agent 主动调用 |
| OMA webhook → Win11 小型 listener | 本机常驻 listener、端口与送达重试 | 已有稳定内网地址、希望快速试验主动通知 |
| Win11 主动连接 OMA（WS/SSE/long poll） | 常驻客户端，可复用 Bridge | 长期推荐；避免本机入站端口，支持离线后补拉 |

现有 [Bridge daemon](../../packages/cli/src/bridge/commands/daemon.ts) 有 reverse WebSocket、on-prem HTTP polling 和 reconnect；[Windows Task Scheduler 支持](../../packages/cli/src/bridge/lib/windows-task.ts) 已有。但 verification-result 通知、游标补拉和 task handoff 不是现成功能，需要扩展。SSE/WS 同样不替代持久任务：断线后按 cursor/任务状态补拉。

MCP notifications 或可选 sampling 不应被当成通用 IDE 唤醒接口；sampling 要求客户端声明并支持能力，模型调用也不等于接续当前 coding task。[MCP sampling 规范](https://modelcontextprotocol.io/specification/2025-06-18/client/sampling)。

建议实施顺序：先 Operator MCP start/get + Developer 主动接续；再 Jira 与主动通知；最终需要后台本机编码时，再启用 Bridge CLI execution。若本轮 PoC 核心就是主动回流，可直接做 webhook listener，但将其定位为通知接收端。
