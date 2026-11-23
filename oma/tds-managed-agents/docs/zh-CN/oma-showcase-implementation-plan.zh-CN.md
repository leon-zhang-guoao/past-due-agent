# OMA Showcase 详细实施规划

> 状态：评审修订版 v2
>
> 产品范围：OMA on-premise / `main-node`
>
> 交付范围：公开 Showcase、两个场景演示、Console 体验入口、核心概念图、Quickstart 和视频成片。

## 1. 目标与关键决策

### 1.1 目标用户与产品承诺

核心目标用户是已经做出 Agent，正在考虑如何把它接入业务系统并交给团队使用的工程师、架构师和平台负责人。Slack 中的业务用户是故事主角，负责部署和运营 Agent 的团队是产品购买与采用者。

首页主张是：

> **Run agents where your systems live.**
>
> Operate AI agents on your infrastructure with durable sessions, isolated execution, secure MCP access, and a complete event trail.

`Build Agents that keep running` 作为恢复能力章节的标题。首页不以功能清单作为叙事；Agent、Session、Environment、Vault、Memory、MCP、Harness 等术语只在用户已经看见真实问题与结果后出现。

### 1.2 站点与产品边界

直接扩展现有 Astro 公开站点 `apps/web`。其构建产物是静态资源，可部署在任意静态 Web Server、反向代理或企业门户：

```text
Public Showcase               公开首页、场景、视频、Quickstart
Public Showcase/showcases/... 两个场景页面
Public Showcase/quickstart/   5 分钟上手
OMA Console                   已登录用户的运行与管理界面
```

公开站点负责“理解、相信、选择试用”；Console 负责“配置、运行、观察和管理”。二者保持视觉一致，但不共享认证状态或秘密数据。

### 1.3 两个体验层

| 层 | 面向谁 | 要完成的事 | 是否依赖登录 |
| --- | --- | --- | --- |
| Showcase 演示层 | 首次访问者、决策者、开发者 | 90 秒内理解一个具体问题如何被 OMA 解决 | 否 |
| Console 试用层 | 准备动手的开发者/团队 | 创建或载入模板，查看真实 Session 和 Event Log | 是 |

公开演示使用版本化、可复现的事件轨迹；绝不通过浏览器直接访问 Slack、Open Atlas 或 Vault。真实连接只在用户自己的 Console Workspace 中，由其配置的 Vault 和权限执行。

## 2. 需要被用户记住的四件事

首页和两个 Showcase 都反复证明这四点，而不是罗列所有能力。

| 记忆点 | 用户问题 | OMA 证明方式 | 对应能力 |
| --- | --- | --- | --- |
| 1. Agent 真正在运行 | “它不只是一次模型回答吗？” | 实时显示一轮任务从输入到工具、事件、结果的轨迹 | Session、SSE、Environment、Tools |
| 2. 失败后仍可继续 | “服务重启后，任务处于什么状态？” | `main-node` 重启后整理未完成 turn，Session 恢复到一致、可继续的状态 | Event Log、orphan-turn recovery |
| 3. Agent 能安全连接业务系统 | “凭证会不会进入 Agent 或 Sandbox？” | 对照展示 Sandbox 可见信息与 Vault/代理处理边界 | Vault、MCP、网络策略 |
| 4. Agent 可以被运营 | “上线后如何升级、追溯和治理？” | 展示 Session 固定到 Agent 版本、可回看轨迹 | Agent Versioning、Session、Evaluation、Console |

### 2.1 技术事实与宣传边界

| 能力 | 可以公开证明的行为 | 不应扩大为 |
| --- | --- | --- |
| Session 持久化 | 已提交事件可重新读取 | 所有未提交的外部动作都能恢复 |
| `main-node` 崩溃恢复 | 启动时扫描未完成 turn，补齐中断事件并恢复为 idle | 自动重放被截断的模型调用 |
| 继续任务 | 用户在同一 Session 发送继续消息，Harness 根据历史继续 | 从任意指令位置精确续跑 |
| MCP 凭证代理 | Open Atlas MCP 凭证由代理读取和转发 | 每一种工具或命令都绝不接触凭证 |
| Workspace 备份 | 支持的 Sandbox 可按能力保存和恢复目录 | 所有 Sandbox 和文件都保证恢复 |

故障演示固定为一条可以在 `main-node` 重复验证的路径：

```text
Agent turn 正在运行
→ 强制终止 main-node 进程
→ 重新启动 main-node
→ 启动恢复扫描识别未完成 turn
→ Event Log 补齐 interrupted/error 事件
→ Session 恢复为 idle
→ 用户在同一 Session 点击 Continue
→ Agent 根据已有历史完成任务
```

## 3. 首页设计

### 3.1 首屏：先进入故事，不先解释术语

**业务任务：**

```text
找出本周最可能延期的订单，解释原因，并在 Slack 给出处理建议。
```

右侧首先展示最终 Slack 简报和它引用的查询证据。主按钮只有一个：`体验这次任务 · 30 秒`。点击后，结果卡片展开成可操作的 Recorded Run：

```text
Slack request received
  ↓
Session created
  ↓
Open Atlas MCP: resolve entities
  ↓
Open Atlas MCP: execute query
  ↓
[Stop main-node]
  ↓
main-node restarted · interrupted turn reconciled
  ↓
[Continue this session]
  ↓
Slack reply delivered
```

次要入口：

- `在自己的 OMA 中运行`
- `观看 75 秒演示`

互动始终提供三个层次：`Outcome` 展示业务结果，`Run` 展示经过解释的运行步骤，`Evidence` 展示接近 Console 的原始事件。点击查询会高亮它支持的结论，点击结论会显示来源查询。

### 3.2 首屏下方的证明链

页面采用“问题 → 证据 → 试用”顺序：

1. **Most Agent demos stop at the happy path.** 对比一次性调用与持久化 Session。
2. **See the run, not just the answer.** 让用户切换 Conversation、Tools、Events 三个视图。
3. **Connect to work without handing over secrets.** 解释 Slack 与 Open Atlas 的安全边界。
4. **Run it on your infrastructure.** 展示 `main-node`、数据库、Sandbox、Vault、模型和业务系统的部署边界。
5. 两个场景 Showcase 卡片。
6. 5 分钟 Quickstart。
7. 视频库和深入资料入口。

### 3.3 信息密度与视觉原则

- 首屏只使用一个主故事；不要同时放架构图、产品卡片和代码块。
- Event Log 是品牌视觉资产：单调时间线、状态色、可展开的证据卡片，而非终端输出。
- 成功状态用克制的绿色；故障和恢复过程必须清晰，但不能以恐慌式红色营销。
- 每个术语首次出现时附一句人话，例如 `Session — one durable agent conversation`。
- 所有互动都提供静态、键盘可访问的回退内容；页面性能不能依赖大视频自动播放。

## 4. 场景 Showcase A：Slack Business Investigation

### 4.1 要回答的问题

> 当团队在 Slack 提出一个业务问题时，Agent 怎样安全地查询可信业务数据，并在中断后仍完成回复？

### 4.2 用户故事

运营人员在 Slack 提问：

```text
为什么 APAC 本周的订单转化率下降？请给出优先调查方向。
```

在公开演示中，用户依次看到：

```text
Slack message
→ OMA Session
→ Open Atlas MCP resolves the business model
→ Open Atlas MCP executes approved queries
→ Agent explains the result
→ Slack thread receives the answer
```

### 4.3 页面交互

左侧为 Slack 线程，右侧为 `Run evidence`。用户可以切换：

- `Conversation`：用户问题与最终 Slack 回复。
- `Work performed`：实体解析、EQL 查询、模型生成的摘要。
- `Security boundary`：Sandbox 没有 Token；Vault/认证代理完成受控访问。
- `Failure & recovery`：在 MCP 请求过程中注入一次可复现故障，展示恢复点和最终交付。

点击任何事件会高亮它影响的 Slack 消息或最终回答的一段，让用户知道“轨迹”与业务结果有关。

### 4.4 真实性分级

| 版本 | 交付内容 | 前提 |
| --- | --- | --- |
| V1：Recorded run | 从真实 `main-node` 运行导出、脱敏并压缩时间的事件轨迹 | OMA 直接调用 Open Atlas `/mcp` 的场景已跑通 |
| V2：Guided Console run | Quickstart 在用户环境创建示例 Session，并深链到 Console | 示例启动脚本与 Console 深链 |
| V3：Template import | Console 预览并导入 Agent、Environment、MCP 和绑定要求 | 用户验证表明配置步骤是主要阻塞点 |

页面明确标注 `Recorded run`、`Guided simulation` 或 `Run on your OMA`，不得暗示浏览器正在访问真实 Slack、Open Atlas 或用户环境。

### 4.5 成功标准

访客应能在不读文档的情况下回答：Slack 是入口、Open Atlas 是业务数据/MCP 层、OMA 保存并运行这次 Agent Session，凭证未进入 Sandbox。

## 5. 场景 Showcase B：Operate and Upgrade the Agent

### 5.1 要回答的问题

> 当 Agent 进入团队日常使用后，平台人员怎样处理中断、查看证据并安全发布下一版本？

### 5.2 用户故事

第二个 Showcase 复用第一个场景的 Agent 和业务数据，把主角切换为平台运营人员：

```text
查看一个正在运行的 Session
→ main-node 进程意外中断
→ 重启后 Session 恢复为可继续状态
→ 用户继续并完成任务
→ 发布 Agent v2
→ 旧 Session 保留 v1 快照
→ 新 Session 使用 v2
```

### 5.3 页面交互

- `Recover`：完成中断、重启、查看恢复事件和继续任务。
- `Compare versions`：并排查看 Agent v1/v2 的模型、system、tools 和 MCP 配置差异。
- `Open two sessions`：验证既有 Session 与新 Session 使用不同版本快照。
- `Inspect ownership`：展开 `main-node`、数据库、Sandbox、Vault、模型和业务系统的位置。

### 5.4 必须体现的边界

体验后，用户应能说出：OMA 保存运行历史、整理中断状态、固定 Session 配置，并提供团队可以操作的 Console。

## 6. Console 与 Showcase 的产品契约

### 6.1 入口设计

公开页面的 `Try in Console` 进入一个新 Console 路由，例如：

```text
/templates/slack-business-investigation
/templates/agent-operations
```

该路由显示：模板包含什么、会创建哪些资源、需要用户提供哪些连接。用户确认后才执行导入。

```text
Template preview
  ├── Agent configuration
  ├── Environment
  ├── Open Atlas MCP connection
  ├── Required Vault bindings
  └── Optional Slack publication
             ↓ confirm
Created resources + starter Session
             ↓
Session Detail / Event Log
```

### 6.2 模板安全规则

- 模板本身不含 Slack token、Open Atlas token、真实数据或真实 Workspace ID。
- Vault 仅列出“需要什么凭证”，由用户在 Console 的既有凭证流程中绑定。
- Slack 发布是显式、最后一步操作，不能因为导入模板自动对外发消息。
- Open Atlas 地址、可调用工具和网络允许列表必须由 Workspace 管理员确认。
- 模板导入产生独立的、可命名和可删除的资源；不得修改用户已有 Agent。

### 6.3 需要新增的工程能力

模板能力放在用户验证之后。首发优先使用示例启动脚本创建资源并输出 Console Session URL；确认配置步骤确实阻碍试用后，再实现：

1. `showcase template manifest`：静态、版本化的模板定义及说明。
2. Console 的模板预览与导入向导。
3. 导入 API：服务端根据白名单 Manifest 创建 Agent/Environment，并返回资源 ID。
4. 导入后创建一条 starter Session；Session Detail 已有 Timeline/Event 视图，优先复用。
5. 从 Showcase 带入安全的 `return_to` 参数，登录完成后回到对应模板；不得相信任意跳转地址。

## 7. 交互式 Event Log Demo

### 7.1 目标

让用户用 30 秒理解：答案只是最后一项；OMA 保存的是一次可操作、可追溯的运行。

### 7.2 V1 实现

在 `apps/web` 中构建纯前端 Replay Player，但事件必须从真实 `main-node` 运行导出：

- 事件数据由导出工具脱敏后生成 JSON Fixture。
- 支持播放、暂停、逐步前进、重播、按类别筛选。
- 预置三条分支：正常完成、MCP 短暂失败并恢复、用户追问后继续。
- 每步显示人类解释，并保留真实事件类型、顺序和关键 payload 结构。
- 不发起 API 请求；所有网络、Token 和数据展示均是安全的演示数据。

制作顺序固定为：合成数据 → 跑通正常路径 → 跑通进程中断路径 → 导出 Event Log → 脱敏 → 添加解释 → 生成网页回放与视频。完整 Fixture 不应先于真实运行手写。

### 7.3 V2 实现

由后端提供只读、匿名、已脱敏的 Demo Session Feed。仅在完成访问控制、脱敏策略、速率限制和运行成本评审后开启。V2 不是首发阻塞项。

## 8. 5 分钟 Quickstart

### 8.1 承诺

“5 分钟”从 `main-node`、Console、数据库 Schema 和一个模型配置已经准备好之后开始计时。安装、镜像下载和模型凭证属于 Prerequisites。

用户在五分钟内完成：创建一个带本地示例工具的 Agent、运行工具任务、在 Console 找到支持最终答案的工具结果。

不在这五分钟内要求 Slack、Open Atlas、Vault 或生产部署；那些是完成核心闭环后的可选下一步。

### 8.2 页面结构

```text
00:00  Apply the example Agent configuration
01:00  Create a tool-enabled Session
02:00  Send the example business question
03:00  Stream Agent and tool events
04:00  Open the same Session in Console
05:00  Find the tool result supporting the answer
```

Open Atlas 和 Slack 作为下一步扩展，避免首次体验被外部连接配置阻塞。Quickstart 必须在全新 `main-node` 环境中进行三次计时试跑；中位数超过五分钟时应修改时间承诺。

## 9. 核心概念图

概念图应为可访问的 SVG/HTML，而非图片中的小字。只包含首次理解所需关系：

```text
                       Your infrastructure

Slack / Console ──→ OMA main-node ──→ Session + Event Log ──→ Database
                           │
                           ├──→ Agent version + Harness
                           ├──→ Environment ──→ Sandbox
                           ├──→ Vault proxy ──→ Open Atlas MCP
                           └──→ Model provider / local model
```

每个节点 hover/focus 显示一句解释，并链接到对应场景里的真实片段；不能链接到纯 SDK Reference 作为第一去向。

## 10. 视频制作包

### 10.1 视频原则

每条视频只解决一个张力问题。先出现故障、风险或运营难题，再展示 OMA 的运行证据。视频不从产品 Logo、架构概览或字段解释开始。

### 10.2 第一批三条视频

| 视频 | 时长 | Hook | 关键画面 | CTA |
| --- | --- | --- | --- | --- |
| `The process stopped. The session did not disappear.` | 75 秒 | “main-node 被终止后，这次运行处于什么状态？” | 实际终止、重启、恢复事件、继续同一 Session | 体验 30 秒恢复故事 |
| `From Slack question to data-backed answer` | 90 秒 | “一次 Slack 提问如何变成有证据的调查？” | Slack、Open Atlas MCP、证据关联、最终回复 | 运行这个场景 |
| `Operate the next Agent version safely` | 60 秒 | “更新 Agent 会不会改变已有 Session？” | v1/v2 diff、两个 Session 配置快照 | 在 Console 查看版本 |
| `Your MCP credential stays outside the Agent` | 60 秒 | “Agent 如何访问 Open Atlas？” | Agent 请求、OMA MCP 代理、上游响应 | 查看访问边界 |

### 10.3 每条视频的交付文件

```text
scripts/video/<slug>/script.zh-CN.md
scripts/video/<slug>/script.en.md
scripts/video/<slug>/storyboard.md
scripts/video/<slug>/captions.zh-CN.srt
scripts/video/<slug>/captions.en.srt
scripts/video/<slug>/capture-checklist.md
scripts/video/<slug>/assets.md
scripts/video/<slug>/final-1080p.mp4
scripts/video/<slug>/final-short.mp4
```

在能够录制前，先评审脚本和分镜。录制使用演示 Tenant 与虚构、脱敏数据；不得录到真实密钥、人员信息、客户数据、内部 URL 或通知。

### 10.4 75 秒首支视频分镜

| 时间 | 画面 | 旁白意图 |
| --- | --- | --- |
| 0–05s | Console 中任务运行到一半，终端强制结束 `main-node` | 立即出现真实冲突 |
| 05–13s | Slack 显示正在等待的业务问题 | 中断影响的是一项真实工作 |
| 13–25s | 重启 `main-node`，显示恢复扫描 | 平台识别未完成 turn |
| 25–38s | Event Log 出现中断事件，Session 回到 idle | 恢复到一致、可解释的状态 |
| 38–50s | 用户点击 Continue | 明确展示需要的操作 |
| 50–64s | Agent 完成查询并回复 Slack | 同一 Session 完成结果 |
| 64–75s | 展开证据并出现 CTA | 邀请用户体验同一故事 |

## 11. UI 与品牌体验

### 11.1 视觉目标

Showcase 应呈现为一个成熟的企业 Agent 运行门户：大尺度、安静、清晰、有控制感。用户第一眼需要感受到三个特征：系统正在运行、关键状态一目了然、每个动作都有证据。

视觉关键词：

```text
Authoritative · Operational · Calm · Precise · Open
```

避免使用通用 AI 网站常见的霓虹渐变、漂浮光球、机器人插画和大量同质功能卡片。页面的主要视觉资产来自 OMA 自身：Session、Event Log、Agent Version、Environment、Vault 边界和真实业务结果。

### 11.2 总体艺术方向

采用“企业编辑设计 + 运行控制台”的组合：

- 页面外层使用温暖的浅色背景和充足留白，传达开放、稳定和长期可读性。
- Hero 与运行证据区域使用深石墨色操作画布，让实时状态成为视觉中心。
- 保留现有珊瑚色作为品牌签名，只用于主要 CTA、当前事件、焦点状态和关键路径，不大面积铺色。
- 标题使用现有 `Source Serif 4` 建立权威和编辑感；正文使用 `DM Sans`；事件、ID 和指标使用 `JetBrains Mono`。
- 大标题、短文案和宽阔构图负责“大气”；细腻边框、对齐、状态语义和数据密度负责“企业级”。

建议色彩层级：

| 角色 | 建议色感 | 用途 |
| --- | --- | --- |
| Canvas | warm ivory / deep graphite | 页面背景、Hero 运行画布 |
| Surface | soft stone / raised graphite | 卡片、事件详情、Console frame |
| Brand | current coral | 主 CTA、活动节点、品牌识别 |
| Success | muted emerald | 完成、恢复成功 |
| Warning | restrained amber | 等待、需要继续 |
| Failure | muted red | 真实错误，不用于装饰 |

### 11.3 Hero 构图

桌面端使用约 5:7 的非对称双栏，整体宽度提升到约 1280–1360px：

```text
┌──────────────────────────────────────────────────────────────┐
│ OMA        Showcases   Architecture   Quickstart      Console│
├───────────────────────┬──────────────────────────────────────┤
│                       │                                      │
│ Run agents where      │   OMA CONTROL SURFACE                │
│ your systems live.    │                                      │
│                       │   Slack request      Running          │
│ 2 行价值说明           │          ↓                           │
│                       │   Open Atlas MCP     3 queries        │
│ [体验这次任务]         │          ↓                           │
│ 在自己的 OMA 中运行    │   Evidence           18 records      │
│                       │          ↓                           │
│                       │   Slack response     Delivered        │
└───────────────────────┴──────────────────────────────────────┘
```

右侧的 Control Surface 不是 Console 截图，也不是抽象动画。它是对真实 Console 状态的品牌化提炼：Slack 任务、OMA Run、Open Atlas Evidence 三层同时可见，并使用与 Console 一致的事件名称、状态色和时间顺序。

移动端先展示一句定位、业务结果和主 CTA，再按 Outcome → Run → Evidence 顺序纵向展开。不能把桌面三栏简单压缩成难以阅读的小卡片。

### 11.4 页面节奏

整页使用“宽画面与窄解释交替”的节奏：

1. 全宽 Hero：品牌与业务结果。
2. 大型互动舞台：30 秒运行故事。
3. 窄栏解释：为何恢复、凭证和版本管理重要。
4. 全宽 Showcase：接近产品的操作场景。
5. 架构剖面：部署边界与所有权。
6. Quickstart：清晰、克制的操作入口。
7. 视频与最终 CTA。

每一屏只表达一个主张。通过字号、空间和画面尺度建立层级，而不是依赖更多边框、阴影和徽章。

### 11.5 组件语言

- **OMA Control Surface**：网站的标志性组件，可在 Hero、Showcase 和视频中重复使用。
- **Outcome Card**：先展示业务结果，并标记 Evidence 数量和完成状态。
- **Run Rail**：垂直运行路径，支持 running、waiting、interrupted、recovered、completed。
- **Evidence Drawer**：按需展开 MCP 输入摘要、结果摘要、耗时和关联结论。
- **Version Split**：左右比较 Agent v1/v2，并显示哪个 Session 使用哪个快照。
- **Ownership Map**：展示部署在用户基础设施中的组件和外部连接边界。

这些组件共享同一套状态语义与事件 Fixture。网站可以提高视觉表现力，但不能创造 Console 中不存在的状态或操作。

### 11.6 动效原则

动效负责解释状态变化，不负责制造热闹：

- 事件沿 Run Rail 逐步推进，当前节点有一次短暂强调，不无限脉冲。
- 中断时停止当前路径；重启后出现恢复扫描，再显式进入 waiting/idle。
- Outcome 与 Evidence 的双向高亮使用 150–250ms 过渡。
- 页面进入动画只做轻微透明度和位移变化。
- 禁用自动播放长视频、视差滚动、持续背景粒子和无法暂停的循环动画。
- 完整支持 `prefers-reduced-motion`，键盘操作与鼠标行为一致。

### 11.7 与 Console 的一致性

Showcase 与 Console 共享 Logo、字体、品牌色、事件名称、状态含义和基础间距。Showcase 使用更大的画面、更少的控件和更强的叙事；进入 Console 后，用户仍能认出同一 Session、同一 Event Log 和同一状态。

优先提取一份共享的展示 token，而不是直接让两个应用互相引用组件。这样可保持品牌一致，同时避免公开站点依赖 Console 的完整前端包。

### 11.8 设计交付与验收

开发前先完成：

- 首页桌面与移动端高保真稿；
- 30 秒互动的全部状态画面；
- 两个 Showcase 的关键页面；
- OMA Control Surface、Run Rail、Evidence Drawer、Version Split 组件规格；
- 明暗背景、状态色、排版、间距和动效 token；
- 第一支视频的视觉帧，确保网站与视频使用同一语言。

视觉验收标准：

- 在隐藏正文后，仅凭构图和状态仍能看出这是 Agent 运行与管理平台。
- 1440px、1280px、768px 和 390px 宽度均有专门检查，不出现缩小版桌面控制台。
- 首屏只有一个主视觉和一个主 CTA。
- 颜色对比满足 WCAG AA，所有互动支持键盘和减少动态效果。
- 运行轨迹、恢复状态和版本关系与真实 `main-node` 行为一致。
- 首屏媒体不阻塞主要内容；视频与复杂 Replay 按需加载。
- 五名目标用户的无引导测试中，大多数人能用一句话复述 OMA 的用途，并认为产品适合正式环境部署。

## 12. 工程实施拆分

### Phase 1：能力验证与演示基线

- 固定一套 `main-node`、数据库、Sandbox provider、Harness 和模型组合。
- 配置 OMA Agent 直接调用 Open Atlas `/mcp`，只开放演示需要的工具。
- 跑通 Slack 入站消息、Session 创建/继续、Open Atlas 查询和 Slack 回复。
- 编写正常路径和进程中断路径的可重复演示脚本。
- 导出并审查两条真实 Event Log。

验收：每条路径连续运行三次结果一致；恢复行为与公开文案一致；素材不含真实凭证或业务数据。

### Phase 2：最小吸引力测试

- 制作一个可点击的首页 Hero 原型。
- 制作一个 30 秒恢复互动。
- 制作第一支 75 秒视频初版。
- 完成一页 Quickstart 草稿。

邀请约五名目标用户进行无引导测试：看十秒后复述产品作用，体验一分钟后指出 OMA 承担的工作，并自行寻找试用入口。

验收：大多数参与者能说出“运行在自己的基础设施、Session 可检查、进程重启后可继续”，并能找到试用入口。若产品被理解成普通聊天应用，先修改故事和证据呈现。

### Phase 3：公开 Showcase MVP

在 `apps/web` 中交付：

```text
apps/web/src/pages/index.astro
apps/web/src/pages/showcases/slack-business-investigation.astro
apps/web/src/pages/showcases/agent-operations.astro
apps/web/src/pages/quickstart.astro
apps/web/src/pages/videos/index.astro
apps/web/src/components/showcase/RunReplay.*
apps/web/src/components/showcase/OutcomeEvidence.*
apps/web/src/components/showcase/ConceptMap.*
apps/web/src/content/showcases/*
apps/web/public/media/showcase/*
```

同时完成移动端布局、键盘操作、减少动态效果设置、静态回退、独立分享图和基础转化事件。

验收：静态构建通过；无 JavaScript 时仍能理解两个故事；Replay 来自真实事件；每个 CTA 都有可用落点。

### Phase 4：首次试用闭环

- 提供 `main-node` Quickstart 示例 Agent 和本地示例工具。
- 一条命令运行示例并输出 Console Session URL。
- 提供 Open Atlas MCP 扩展步骤。
- 提供 Slack 发布扩展步骤。
- 从 Showcase 深链到 Quickstart、SessionDetail 和相关配置页。

验收：未参与开发的新用户能完成工具任务并找到运行证据；记录实际完成时间和阻塞点。

### Phase 5：视频发布

交付四条成片、移动端短版、字幕、封面和对应落地页。视频与页面使用同一批真实采集事件和合成业务数据。

验收：每条视频脱离网站也能独立理解；CTA 进入同一故事；产品行为改变后可以按录制脚本重新制作。

### Phase 6：模板产品

仅在用户验证显示配置步骤阻碍试用时投入：版本化 Template Manifest、Console 模板预览、幂等导入 API、Vault/MCP 绑定向导、starter Session、清理与审计。

## 13. 度量与决策门槛

```text
首页访问
→ 30 秒互动开始
→ 恢复流程完成
→ Quickstart 开始
→ 示例 Agent 成功运行
→ Console Session 打开
→ 用户展开一个工具结果
→ 用户开始连接 Open Atlas 或 Slack
```

重点观察：用户是否理解 OMA 运行在自己的基础设施；是否准确理解“恢复为可继续状态”；Outcome 与 Evidence 的关联是否提高信任；视频是否提高 Quickstart 启动率；用户最常在哪个配置步骤退出。

如果用户复述为“一个聊天 Agent 平台”，应回到 Phase 2 修改首页任务和证据，而不是增加更多功能卡片。

## 14. 风险与控制

| 风险 | 控制 |
| --- | --- |
| 把恢复为 idle 描述成自动完成 | 页面和视频显示 Restart、Recovered、Continue 三个独立动作 |
| Open Atlas 查询产生不可信结论 | 使用可验证的合成数据；结论映射到查询证据；表达不确定性 |
| 两个场景重复 | 复用背景，分别以业务用户和平台运营人员为主角 |
| Demo 与产品行为漂移 | 从真实事件生成 Replay；校验 Fixture schema；版本化录制脚本 |
| Quickstart 被外部连接阻塞 | 首次运行使用本地示例工具，Open Atlas 与 Slack 放在扩展步骤 |
| 安全文案过度承诺 | 只描述已验证的 MCP 代理路径并标明系统边界 |
| 模板工程投入过早 | 先验证 Quickstart 使用摩擦，再决定是否建设通用导入能力 |
| 首屏交互过重 | JSON 回放按需加载，视频按需加载，提供静态结果与证据摘要 |

## 15. 首发范围

1. 一个真实跑通的 Slack → OMA `main-node` → Open Atlas MCP → Slack 任务。
2. 一个真实跑通的 `main-node` 进程中断、重启、恢复为 idle、继续 Session 的任务。
3. 首页 30 秒互动。
4. `Slack Business Investigation` 和 `Operate and Upgrade the Agent` 两个 Showcase。
5. 一个经过计时验证的 Quickstart。
6. 一张 on-premise 核心概念图。
7. 第一支 75 秒成片及移动端短版。
8. 从每个公开故事进入 Console 或 Quickstart 的有效入口。

先完成能力验证、最小互动和第一支视频，再扩展完整站点。这能在投入大量页面开发前验证目标用户是否产生试用意愿。
