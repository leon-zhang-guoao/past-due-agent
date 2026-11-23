# PRD: Sandbox Runtime Capabilities Visibility

## Problem Statement

Environment 的详情目前能够说明其 sandbox provider 和 image，但无法让管理员判断一个绑定该 Environment 的 Agent Deployment 实际能使用哪些资源、服务与权限。这个信息缺口在 All-in-One (AIO) sandbox 上尤为明显：一个 image 可能包含 Shell、文件操作、浏览器、Jupyter、VS Code Server 和 MCP 服务，但 image 的存在本身既不说明这些能力已成功启动，也不说明 Agent 的工具策略或网络策略允许使用它们。

管理员因而无法在创建或选择 Environment 时可靠地回答以下问题：该运行时有什么；当前 Agent Deployment 能用什么；哪些能力受 policy 限制；所见信息来自配置、上一次运行时检测，还是未知。排障也需要跨越 Environment、Worker 与 Sandbox 日志来重建这些事实。

## Solution

为每个 Environment 提供一个版本化、只读的 **Sandbox Runtime Capability Snapshot**。它由承担该 Environment 的 Environment Worker 在注册和能力变化时上报，由控制面持久化；Console 的 Environment 详情页仅查询这份快照，绝不在页面加载时创建或探测 live sandbox。

详情页新增 “Runtime capabilities” 区域，以三个来源明确区分信息：

- **Declared configuration**：Environment 已配置的 provider、image（及可用时的 digest）、workspace/home 路径、资源限制、网络策略与持久化配置。
- **Detected runtime**：Worker 对实际 image/runtime 所做的非破坏性探测，例如 OS、架构、语言运行时版本、浏览器和开发服务、已声明的 MCP server 与工具。
- **Effective availability**：每项关键能力的当前可用状态：`available`、`installed_but_restricted`、`not_available` 或 `unknown`；并说明限制来自工具策略、网络策略、文件系统策略或运行时状态。

摘要默认面向管理员快速决策；展开内容提供采集时间、snapshot 版本和 capability fingerprint，供审计与排障使用。所有敏感值、凭据值、内部 endpoint、完整环境变量和任意命令输出都不得成为快照内容。

## User Stories

1. 作为 Workspace Admin，我想在选择 Environment 前看到其 provider 和精确 image 标识，以便避免把 Agent Deployment 绑定到错误的运行时。
2. 作为 Workspace Admin，我想看到 image digest（如已知）与 tag 的区别，以便判断当前运行时是否可复现。
3. 作为 Workspace Admin，我想看到 sandbox 的 home 与 workspace 目录，以及它们是否持久化，以便理解 Agent 读写文件的边界。
4. 作为 Workspace Admin，我想看到 CPU、内存、存活/命令超时和端口暴露等资源限制，以便预判任务是否适合该 Environment。
5. 作为 Workspace Admin，我想看到网络是否可用以及适用的 allowlist/egress policy 摘要，以便判断 Agent 是否能访问所需服务。
6. 作为 Workspace Admin，我想看到 Shell、Files、Browser、Jupyter、VS Code Server 和 MCP 等高层能力的可用状态，以便选择适合任务的 Environment。
7. 作为 Workspace Admin，我想知道某个功能是未安装，还是已安装但被策略禁止，以便采取正确的修复动作。
8. 作为 Workspace Admin，我想看到关键语言运行时和工具的版本摘要，以便判断现有 image 是否满足项目依赖。
9. 作为 Workspace Admin，我想展开 MCP server 和可用工具的摘要，以便了解 AIO image 带来的可调用接口，而不必进入容器查看文档。
10. 作为 Workspace Admin，我想看到 capability snapshot 的采集时间、采集 Worker 与 fingerprint，以便判断信息是否过期或属于错误的运行时。
11. 作为 Workspace Admin，我想在没有运行时探测数据时看到明确的 `unknown` 状态和原因，以便不会把缺失数据误认为能力不可用。
12. 作为 Workspace Admin，我想在 Worker 离线或能力过期时看到 stale 标识，以便避免基于过期信息配置 Agent Deployment。
13. 作为 Workspace Admin，我想手动请求刷新 capability snapshot，以便在更新 image 或 Worker 后验证新配置。
14. 作为 Workspace Admin，我想看到刷新请求的状态和最后一次失败原因的安全摘要，以便诊断探测失败而不泄露敏感运行时信息。
15. 作为 Operator，我想查看已经授权给我的 Environment 的能力摘要，以便在不获得敏感配置编辑权限的情况下排障。
16. 作为 Member，我不应因查看 Agent 或 Session 而获得 Environment 的 image、策略或运行时拓扑细节，以便保持敏感资源的访问边界。
17. 作为安全管理员，我不想在 capability snapshot、API 响应或 Console 中看到 secret 值、token、完整环境变量或内部服务地址，以便信息可安全地用于日常运维。
18. 作为 Agent Deployment 作者，我想区分“Environment 内具备某能力”和“本 Deployment 被授予该工具”，以便不把运行时安装误解为授权。
19. 作为支持人员，我想让 Session 的执行上下文能关联到其 Environment capability fingerprint，以便复现一次执行使用的运行时条件。
20. 作为平台维护者，我想让详情页读取已持久化的快照，以便页面访问不会创建额外 sandbox、产生费用或改变运行时状态。

## Implementation Decisions

- 引入 Environment-owned 的、版本化的 Sandbox Runtime Capability Snapshot 领域记录。快照是控制面可读取的事实记录，不是 Environment 配置的替代品，也不是单次 Session 的 sandbox inventory。
- Snapshot 使用一个高层稳定 schema，包含 provider/runtime identity、image identity、路径与持久化、资源与网络限制、能力清单、主要工具版本、MCP 摘要、状态、采集 metadata 和 capability fingerprint。schema 应允许 provider-specific 扩展，但 Console 的默认视图只依赖通用字段。
- 运行时能力按来源和状态建模。每个展示项必须说明 `declared`、`detected` 或 `effective` 来源，并使用 `available`、`installed_but_restricted`、`not_available`、`unknown` 四态之一。禁止由 image 名称或单一 provider 名称推断有效可用性。
- Environment Worker 扩展其现有 capability registration/heartbeat 合约以携带 snapshot 或其增量。控制面对传入数据做 schema 验证、租户隔离、版本控制和 freshness 计算；相同 fingerprint 不创建无意义的新版本。
- 探测由 Worker 在其受控运行时完成，采用可配置、低成本、只读且有超时的 probe。probe 不得拉取额外依赖、修改 workspace、启动公开服务、读取用户文件、访问凭据或绕过 network policy。
- “Refresh capabilities” 是一个受控的异步 Environment work 请求，由持有相应 Environment 的 Worker 执行。它不是 Console 到 sandbox 的直连 RPC；应复用现有 work 状态与 Worker 可用性报告。
- Console 在 Environment 详情页增加 Runtime capabilities 摘要卡和可展开详情：运行时身份、可用服务、权限/限制、版本信息和 provenance。无快照、过期与 probe 失败必须有可理解的空状态。
- Agent Deployment 和 Session 详情可引用已选 Environment 的 capability fingerprint 与 snapshot 版本，用于观察和复现；它们不复制或拥有 snapshot。
- 信息披露遵循 Workspace RBAC：Environment 属于敏感资源，读取详情、刷新和查看故障信息须走集中式授权判断。API 根据调用者权限返回经脱敏的字段，而不是依赖 Console 隐藏字段。
- Snapshot 严禁存储 secret、token、原始环境变量值、完整命令输出、用户工作区文件、host path、未受保护的内部 URL 或可用于绕过隔离的连接信息。服务仅报告类型、名称、版本/状态和经审核的公开元数据。
- 初版聚焦 on-premise Node host。Cloudflare runtime parity、每个 provider 的完整软件包清单，以及通用 SBOM 管理不作为交付要求。

## Testing Decisions

- 所有测试验证外部可见行为，而非 Worker 的内部 probe 命令、存储实现或 Console 组件状态。
- 在 Worker/control-plane 边界测试：合法 snapshot 被接受并版本化；无效 schema 被拒绝；相同 fingerprint 的重复心跳不产生新版本；snapshot 的 freshness 随时间和 Worker 状态正确变化。
- 在 Environment API 边界测试：有权限的 Admin/Operator 获得与权限相符的脱敏摘要；无权限主体不能读取敏感 Environment capability 数据；返回值从不包含 secret、环境变量值或内部 endpoint。
- 在异步刷新边界测试：请求会排入正确 Environment Worker；Worker 离线、超时或 probe 失败会返回可观察状态而不创建 sandbox 或改变 workspace；成功刷新会更新 snapshot 和采集时间。
- 在 Console 端到端或组件层测试：页面在 available、installed-but-restricted、not-available、unknown、stale 与失败状态下均清楚表达状态与来源；详情展开不会泄露被 API 遮蔽的信息。
- 在 Agent Deployment/Session 观察性测试：执行上下文关联正确的 Environment、snapshot 版本及 fingerprint，使历史 Session 能解释所使用的 runtime 条件。
- 复用现有 Environment Worker capability、Environment detail、Environment work 和授权测试的 fixture/模式，新增 AIO、OpenSandbox、OpenShell 等代表性 profile 覆盖 provider 差异。

## Out of Scope

- 在 Console 页面加载时启动、连接或扫描 live sandbox。
- 展示完整包管理器清单、完整容器文件系统、任意 shell 命令输出或 Software Bill of Materials。
- 自动修改 Environment、image、工具策略、网络策略、资源限制或 Agent Deployment 配置。
- 向 Agent 自动授予 image 中存在的 Shell、Browser、MCP 或其他工具能力。
- 支持用户自定义 probe 脚本或在 probe 中安装软件。
- Cloudflare runtime 实现与 Node host 的同步改造。
- 用该快照取代正式安全审计、镜像漏洞扫描或供应链合规系统。

## Further Notes

- AIO image 的价值应作为“可发现的运行时能力”呈现，而不是作为一组隐式、默认授予 Agent 的权限。尤其是 Browser、MCP 和 VS Code 等服务应同时说明运行时检测结果与有效策略。
- image tag 是可读的部署标识；digest 是可复现的内容标识。页面在 digest 不可得时必须明确说明，而非伪造精确度。
- 这一设计延续 Environment Worker 已有的 capability 信息流，并将其提升为可版本化、可解释的产品契约；它避免给 Console 引入高成本且副作用不透明的 live inspection。
